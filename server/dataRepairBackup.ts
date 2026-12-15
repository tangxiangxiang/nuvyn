import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DATA_REPAIR_MAX_BACKUP_BYTES } from '../shared/dataIntegrity.js'
import { authenticateArchive, encryptArchive } from './migration/envelope.js'
import { requireMigration } from './migration/errors.js'
import { requireCapacity } from './migration/inventory.js'
import { acquireOnlineWorkspace, type MigrationWorkspace } from './migration/onlineWorkspace.js'

/** A scoped backup is never returned until its encrypted contents independently
 * open and match exactly. The working copy is removed on every exit path. */
export async function createVerifiedRepairBackup(options: { workspace: MigrationWorkspace; source: { vault: string; data: string };
  signal: AbortSignal; password: Buffer; bytes: Buffer; validate: () => Promise<void> }) {
  const { workspace, source, signal, password, bytes } = options
  let lease: Awaited<ReturnType<typeof acquireOnlineWorkspace>> | undefined
  try {
    requireMigration(bytes.length <= DATA_REPAIR_MAX_BACKUP_BYTES, 'data-repair-backup-too-large')
    lease = await acquireOnlineWorkspace(workspace, source, 'repair')
    await lease.clean()
    await requireCapacity(lease.root, 3 * DATA_REPAIR_MAX_BACKUP_BYTES)
    await mkdir(lease.job, { mode: 0o700 })
    const encrypted = path.join(lease.job, 'repair.enc')
    const verified = path.join(lease.job, 'repair.verified')
    await encryptArchive(Readable.from([bytes]), encrypted, password, signal)
    await authenticateArchive(encrypted, verified, password, signal)
    const opened = await readFile(verified)
    try { requireMigration(opened.equals(bytes), 'data-repair-backup-verification-failed') }
    finally { opened.fill(0) }
    const result = await readFile(encrypted)
    await options.validate()
    return result
  } finally {
    bytes.fill(0)
    try { await lease?.clean() } finally { await lease?.release() }
  }
}
