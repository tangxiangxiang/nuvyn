import { createHash } from 'node:crypto'
import { serialize } from 'node:v8'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { DB_NAME, storageTables } from './database.js'
import { requireMigration } from './errors.js'
import { canonicalDir, separateRoots } from './inventory.js'
import { withVerifiedCandidate } from './package.js'
import { enrollStoragePairing, inspectStoragePairing } from './pairing.js'
import { captureLegacyEnrollmentEvidence, type SnapshotSource } from './snapshot.js'

const quote = (id: string) => '"' + id.replaceAll('"', '""') + '"'

/** Both SQLite snapshots have already passed the exact schema and integrity
 * checks. Compare typed rows, not pages. Only ignore the timestamp written
 * by the exporter itself when revoking copied auth sessions. */
function databaseEvidence(root: string, signal: AbortSignal): string {
  const db = new Database(path.join(root, 'data', DB_NAME), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    const digest = createHash('sha256')
    const tables = [...Object.values(storageTables).flat(), 'sqlite_sequence']
    for (const table of tables) {
      const name = quote(table)
      const columns = db.prepare('SELECT * FROM ' + name).columns().map(column => column.name)
        .filter(column => table !== 'auth_sessions' || column !== 'revoked_at').map(quote).join(',')
      digest.update(serialize([table, columns]))
      for (const row of db.prepare(`SELECT ${columns} FROM ${name} ORDER BY ${columns}`).safeIntegers().raw().iterate()) {
        signal.throwIfAborted()
        const bytes = serialize(row)
        const length = Buffer.alloc(4)
        length.writeUInt32BE(bytes.length)
        digest.update(length).update(bytes)
      }
    }
    return digest.digest('hex')
  } finally { db.close() }
}

/** Conservative opt-in enrollment for a stopped legacy instance. The Owner
 * must independently know the backup is a matched, same-point pair. We then
 * compare all snapshot files and directories, not just Note path counts.
 * Even benign differences require other evidence, not a fuzzy fallback. */
export async function enrollFromKnownBackup(options: {
  source: SnapshotSource; workspace: string; input: string; password: Buffer; signal: AbortSignal
}) {
  const { workspace, input, password, signal } = options
  requireMigration(options.source.offlineConfirmed, 'offline-confirmation-required')
  const vault = await canonicalDir(options.source.vault)
  const data = await canonicalDir(options.source.data)
  const staging = await canonicalDir(workspace)
  separateRoots(vault, data)
  separateRoots(vault, staging)
  separateRoots(data, staging)
  return withVerifiedCandidate(input, staging, password, signal, async (backupRoot, backup) => {
    requireMigration(backup.version === 1, 'storage-pairing-evidence-required')
    const ownership = await acquireInstanceWriterOwnership(vault, data, { refuseExisting: true })
    try {
      const work = await mkdtemp(path.join(staging, 'nuvyn-enroll-'))
      try {
        await chmod(work, 0o700)
        const db = new Database(path.join(data, DB_NAME), { readonly: true, fileMustExist: true })
        try {
          requireMigration((await inspectStoragePairing(db, vault)).state === 'unpaired', 'storage-pairing-not-unpaired')
          const { root: currentRoot, manifest: current } = await captureLegacyEnrollmentEvidence({ ...options.source, vault, data }, db, work, signal)
          const excludeDatabase = (entry: { name: string }) => entry.name !== 'data/' + DB_NAME
          requireMigration(!current.completeness && !current.pairing && backup.historyVaultId === current.historyVaultId
            && JSON.stringify(backup.entries.filter(excludeDatabase)) === JSON.stringify(current.entries.filter(excludeDatabase))
            && databaseEvidence(backupRoot, signal) === databaseEvidence(currentRoot, signal), 'storage-pairing-backup-differs')
        } finally { db.close() }
        signal.throwIfAborted()
        const writer = new Database(path.join(data, DB_NAME), { fileMustExist: true })
        try { return await enrollStoragePairing(writer, vault, data, 'verified-backup') }
        finally { writer.close() }
      } finally { await rm(work, { recursive: true, force: true }) }
    } finally { requireMigration(await ownership.release(), 'source-ownership-release-failed') }
  })
}
