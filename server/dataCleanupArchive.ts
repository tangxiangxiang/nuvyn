import { lstat, mkdir, readFile, realpath, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { DATA_REPAIR_MAX_BACKUP_BYTES, CLEANUP_MAX_ROWS } from '../shared/dataIntegrity.js'
import { managedNoteImage } from './attachments/managedNoteImage.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { restoreCleanupNote, type ArchivedNote } from './dataCleanupNotes.js'
import { createVerifiedRepairBackup } from './dataRepairBackup.js'
import { readExistingNuvynVaultId } from './history/git.js'
import { authenticateArchive, ENVELOPE_OVERHEAD_BYTES } from './migration/envelope.js'
import { requireMigration } from './migration/errors.js'
import { backupLiveDatabase, checkDatabase, DB_NAME } from './migration/database.js'
import { separateRoots } from './migration/inventory.js'
import type { MigrationWorkspace } from './migration/onlineWorkspace.js'
import { isPairingIdentity, verifyStoragePairing, type PairingIdentity } from './migration/pairing.js'

export type Registration = {
  vault_key: string; path: string; resource_id: string; mime_type: string; byte_size: number;
  sha256: string; dev: string; ino: string; mtime: string
}

export type CleanupArchive = {
  format: 'nuvyn-historical-image-cleanup'; version: 2; planId: string; deletedAt: number
  basis: 'owner-approved-archival-removal'; notes: ArchivedNote[]
  pairing: PairingIdentity; history: string; registrations: Registration[]
}
type Archive = CleanupArchive | {
  format: 'nuvyn-historical-image-cleanup'; version: 1;
  pairing: PairingIdentity; history: string; registrations: Registration[]
}

const KEY = /^[a-f0-9]{64}$/
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const FIELDS = ['vault_key', 'path', 'resource_id', 'mime_type', 'byte_size', 'sha256', 'dev', 'ino', 'mtime'] as const

function sameRegistration(left: Registration | undefined, right: Registration) {
  return !!left && FIELDS.every(field => left[field] === right[field])
}

export function validateArchive(archive: Archive, currentVaultKey: string) {
  requireMigration(archive?.format === 'nuvyn-historical-image-cleanup' && (archive.version === 1 || (archive.version === 2
      && UUID.test(archive.planId) && archive.basis === 'owner-approved-archival-removal'
      && Number.isSafeInteger(archive.deletedAt) && Array.isArray(archive.notes)))
    && isPairingIdentity(archive.pairing) && typeof archive.history === 'string' && UUID.test(archive.history)
    && Array.isArray(archive.registrations) && archive.registrations.length + (archive.version === 2 ? archive.notes.length : 0) <= CLEANUP_MAX_ROWS
    && (archive.registrations.length > 0 || (archive.version === 2 && archive.notes.length > 0)),
  'data-cleanup-invalid-backup')
  const ids = new Set<string>()
  for (const row of archive.registrations) {
    requireMigration(row && typeof row.path === 'string' && row.path.length <= 1024, 'data-cleanup-invalid-backup')
    const image = managedNoteImage(row.path)
    requireMigration(Object.keys(row).length === FIELDS.length && typeof row.vault_key === 'string'
      && KEY.test(row.vault_key) && row.vault_key !== currentVaultKey
      && image && image.id === row.resource_id && image.mimeType === row.mime_type && !ids.has(image.id.toLowerCase())
      && Number.isSafeInteger(row.byte_size) && row.byte_size >= 0 && typeof row.sha256 === 'string' && KEY.test(row.sha256)
      && [row.dev, row.ino, row.mtime].every(value => typeof value === 'string' && /^-?\d{1,25}$/.test(value)),
    'data-cleanup-invalid-backup')
    ids.add(image.id.toLowerCase())
  }
}

async function binding(db: Database.Database, vault: string, archive: Archive) {
  validateArchive(archive, attachmentVaultKey(vault))
  await verifyStoragePairing(db, vault, archive.pairing)
  requireMigration(await readExistingNuvynVaultId(vault) === archive.history, 'data-repair-storage-unverified')
}

/** Archiving is not proof of eligibility or authority to remove a row. This
 * records only selected registrations, not media, credentials or other data. */
export async function createHistoricalImageCleanupArchive(options: {
  db: Database.Database; source: { vault: string; data: string }; workspace: MigrationWorkspace;
  signal: AbortSignal; password: Buffer; registrations: Registration[]; pairing: PairingIdentity; history: string;
  revalidate: () => Promise<void>
}) {
  const archive: Archive = { format: 'nuvyn-historical-image-cleanup', version: 1, pairing: options.pairing,
    history: options.history, registrations: options.registrations.map(row => ({ ...row })) }
  const verifySelection = async () => {
    await binding(options.db, options.source.vault, archive)
    const select = options.db.prepare('SELECT * FROM note_image_identity WHERE vault_key=? AND path=?')
    for (const row of archive.registrations) {
      options.signal.throwIfAborted()
      requireMigration(sameRegistration(select.get(row.vault_key, row.path) as Registration | undefined, row),
        'data-repair-plan-stale')
    }
  }
  await verifySelection()
  return createVerifiedRepairBackup({ ...options, bytes: Buffer.from(JSON.stringify(archive) + '\n'),
    validate: async () => { await options.revalidate(); await verifySelection() } })
}

/** Restore authenticated rows into a caller-owned, isolated database copy;
 * never replaces rows or writes files in the Vault. The caller owns scratch. */
async function restoreArchivedRows(options: {
  db: Database.Database; vault: string; encrypted: string; job: string; password: Buffer; signal: AbortSignal
}) {
  const { db, vault, encrypted, job, password, signal } = options
  const stat = await lstat(encrypted)
  requireMigration(stat.isFile() && stat.nlink === 1 && stat.size > ENVELOPE_OVERHEAD_BYTES
    && stat.size <= DATA_REPAIR_MAX_BACKUP_BYTES + ENVELOPE_OVERHEAD_BYTES, 'invalid-package-size')
  const authenticated = path.join(job, 'historical-registrations.verified')
  await authenticateArchive(encrypted, authenticated, password, signal)
  let archive: Archive
  try {
    const bytes = await readFile(authenticated)
    try { archive = JSON.parse(bytes.toString('utf8')) as Archive }
    finally { bytes.fill(0) }
  } finally { await unlink(authenticated) }
  await binding(db, vault, archive)
  signal.throwIfAborted()
  return db.transaction(() => {
    const exists = db.prepare(`SELECT 1 FROM note_image_identity WHERE path=? COLLATE NOCASE OR resource_id=? COLLATE NOCASE
      UNION ALL SELECT 1 FROM assets WHERE id=? COLLATE NOCASE LIMIT 1`)
    const trash = db.prepare('SELECT 1 FROM attachment_trash WHERE path=? COLLATE NOCASE OR resource_id=? COLLATE NOCASE LIMIT 1')
    const insert = db.prepare('INSERT INTO note_image_identity (' + FIELDS.join(',') + ') VALUES (' + FIELDS.map(field => '@' + field).join(',') + ')')
    const lookup = db.prepare('SELECT * FROM note_image_identity WHERE vault_key=? AND path=?')
    for (const row of archive.registrations) {
      signal.throwIfAborted()
      requireMigration(!exists.get(row.path, row.resource_id, row.resource_id) && !trash.get(row.path, row.resource_id), 'data-repair-plan-stale')
      requireMigration(insert.run(row).changes === 1
        && sameRegistration(lookup.get(row.vault_key, row.path) as Registration | undefined, row), 'data-repair-restore-verification-failed')
    }
    if (archive.version === 2) {
      for (const note of archive.notes) {
        signal.throwIfAborted()
        restoreCleanupNote(db, note, archive.deletedAt)
      }
      return archive.registrations.length + archive.notes.length
    }
    return archive.registrations.length
  }).immediate()
}


/** Independently recover to a new directory, with no writes to the source
 * database or Vault. Never publish a copy that could not restore every row. */
export async function recoverHistoricalImageCleanupCopy(options: {
  database: string; vault: string; encrypted: string; destination: string; password: Buffer; signal: AbortSignal
}) {
  const { database, vault, encrypted, password, signal } = options
  const input = await realpath(database)
  const requested = path.resolve(options.destination)
  const destination = path.join(await realpath(path.dirname(requested)), path.basename(requested))
  separateRoots(path.dirname(input), destination)
  separateRoots(await realpath(vault), destination)
  signal.throwIfAborted()
  await mkdir(destination, { mode: 0o700 })
  try {
    const filename = path.join(destination, DB_NAME)
    const source = new Database(input, { readonly: true, fileMustExist: true })
    try { await backupLiveDatabase(source, filename, signal) } finally { source.close() }
    const db = new Database(filename, { fileMustExist: true })
    try {
      db.pragma('trusted_schema = OFF')
      checkDatabase(db)
      const restored = await restoreArchivedRows({ db, vault, encrypted, job: destination, password, signal })
      checkDatabase(db)
      return { filename, restored }
    } finally { db.close() }
  } catch (error) {
    await rm(destination, { recursive: true, force: true })
    throw error
  }
}
