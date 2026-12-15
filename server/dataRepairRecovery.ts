import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { DATA_REPAIR_MAX_BACKUP_BYTES } from '../shared/dataIntegrity.js'
import { managedNoteImage } from '../shared/managedNoteImage.js'
import { readExistingNuvynVaultId } from './history/git.js'
import { DB_NAME, checkDatabase } from './migration/database.js'
import { authenticateArchive, ENVELOPE_OVERHEAD_BYTES } from './migration/envelope.js'
import { requireMigration } from './migration/errors.js'
import { isPairingIdentity, verifyStoragePairing } from './migration/pairing.js'

/** Offline recovery always creates a separate database in a new directory. */
export async function recoverAttachmentCopy(database: string, vault: string, backup: string, output: string, password: Buffer) {
  const signal = new AbortController().signal
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-attachment-recovery-'))
  let created = false
  try {
    const stat = await lstat(backup)
    requireMigration(stat.isFile() && stat.size <= DATA_REPAIR_MAX_BACKUP_BYTES + ENVELOPE_OVERHEAD_BYTES, 'invalid-package-size')
    const decoded = path.join(scratch, 'record')
    await authenticateArchive(backup, decoded, password, signal)
    const record = JSON.parse(await readFile(decoded, 'utf8'))
    const { original, replacement, plan } = record
    requireMigration(record.format === 'nuvyn-attachment-rebind-backup' && record.version === 1
      && isPairingIdentity(record.pairing) && typeof record.history === 'string'
      && plan?.operation === 'rebind-note-image' && managedNoteImage(plan.resource)?.id === plan.resourceId
      && original?.path === plan.resource && original.resource_id === plan.resourceId
      && original.vault_key === plan.originalVaultKey && replacement?.vault_key === plan.targetVaultKey
      && original.vault_key !== replacement.vault_key && /^[a-f0-9]{64}$/.test(original.vault_key)
      && ['dev', 'ino', 'mtime'].every(k => typeof original[k] === 'string' && /^-?\d+$/.test(original[k]))
      && ['path','resource_id','sha256','byte_size','mime_type'].every(k => original[k] === replacement[k]),
    'data-repair-source-unverified')
    const destination = path.join(await realpath(path.dirname(path.resolve(output))), path.basename(output))
    for (const root of [await realpath(vault), path.dirname(await realpath(database))]) {
      const relative = path.relative(root, destination)
      requireMigration(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'data-repair-storage-unverified')
    }
    await mkdir(destination, { mode: 0o700 })
    created = true
    const filename = path.join(destination, DB_NAME)
    const source = new Database(database, { readonly: true, fileMustExist: true })
    try { await source.backup(filename) } finally { source.close() }
    const db = new Database(filename, { fileMustExist: true })
    try {
      db.pragma('trusted_schema = OFF')
      checkDatabase(db, null)
      await verifyStoragePairing(db, vault, record.pairing)
      requireMigration(await readExistingNuvynVaultId(vault) === record.history, 'data-repair-storage-unverified')
      db.transaction(() => {
        const rows = db.prepare('SELECT * FROM note_image_identity WHERE path = ? COLLATE NOCASE OR resource_id = ? COLLATE NOCASE')
          .all(original.path, original.resource_id)
        requireMigration(rows.length === 1 && JSON.stringify(rows[0]) === JSON.stringify(replacement)
          && !db.prepare('SELECT 1 FROM attachment_trash WHERE path = ? COLLATE NOCASE OR resource_id = ? COLLATE NOCASE')
            .get(original.path, original.resource_id), 'data-repair-plan-stale')
        const result = db.prepare('UPDATE note_image_identity SET vault_key=?, dev=?, ino=?, mtime=? WHERE vault_key=? AND path=?')
          .run(original.vault_key, original.dev, original.ino, original.mtime, replacement.vault_key, replacement.path)
        const restored = db.prepare('SELECT * FROM note_image_identity WHERE vault_key=? AND path=?').get(original.vault_key, original.path)
        requireMigration(result.changes === 1 && JSON.stringify(restored) === JSON.stringify(original), 'data-repair-attachment-verification-failed')
      }).immediate()
    } finally { db.close() }
    return filename
  } catch (error) {
    if (created) await rm(output, { recursive: true, force: true })
    throw error
  } finally { await rm(scratch, { recursive: true, force: true }) }
}
