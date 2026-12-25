import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { CLEANUP_MAX_ROWS, DATA_REPAIR_MAX_BACKUP_BYTES, type CleanupPlan } from '../shared/dataIntegrity.js'
import { notifyAttachmentReferencesChanged } from './attachmentReferenceEvents.js'
import { projectNoteImageReferenceQuery } from './attachments/vaultAttachmentIdentity.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { validateArchive, type CleanupArchive, type Registration } from './dataCleanupArchive.js'
import { digest, type CleanupCandidates } from './dataCleanupEligibility.js'
import { readCleanupNote } from './dataCleanupNotes.js'
import { captureHistoricalCleanupReview } from './dataCleanupPreview.js'
import { scanDataIntegrityExclusive } from './dataIntegrity.js'
import { createVerifiedRepairBackup } from './dataRepairBackup.js'
import { deleteDocumentMetadata } from './documentMetadata.js'
import { withDocumentWriteLocks, withVaultStructureLock } from './documentWriteLock.js'
import { getIndex } from './linkIndex.js'
import { instanceWriteBarrier } from './migration/barrier.js'
import { checkDatabase, DB_NAME } from './migration/database.js'
import { requireMigration } from './migration/errors.js'
import type { MigrationWorkspace } from './migration/onlineWorkspace.js'
import { scanSourceVault } from './migration/snapshot.js'
import { assertSameScan } from './migration/inventory.js'
import { servingMasterKeySource } from './storageLayout.js'
import { withVaultMutation } from './vaultMutation.js'

type Scope = {
  source: { vault: string; data: string; db: Database }
  owner: { session: number; user: number }
  sessionValid: () => boolean; signal: AbortSignal
}
type Execution = Scope & { planId: string; authorize: () => Promise<void> }
type Entry = {
  plan: CleanupPlan; owner: Scope['owner']; db: Database; ids: string[]; expected: string
  paths: string[]; deletedAt: number; backup?: string
}
const plans = new Map<string, Entry>()
const stale = 'data-repair-plan-stale'
const encoded = (archive: CleanupArchive) => JSON.stringify(archive) + '\n'

function check(scope: Scope, entry?: Entry) {
  scope.signal.throwIfAborted()
  requireMigration(scope.sessionValid(), 'auth-session-required')
  if (entry) requireMigration(entry.db === scope.source.db && plans.get(entry.plan.id) === entry
    && entry.owner.session === scope.owner.session && entry.owner.user === scope.owner.user
    && entry.plan.expiresAt > Date.now(), 'data-repair-plan-not-found')
}

function entryFor(scope: Execution) {
  const entry = plans.get(scope.planId)
  requireMigration(entry, 'data-repair-plan-not-found')
  check(scope, entry)
  return entry
}

function version(db: Database) {
  return db.pragma('data_version', { simple: true }) + '/' + db.prepare('SELECT total_changes()').pluck().get()
}

// Called only under exclusive admission. The review is never execution evidence.
async function observe(scope: Scope, ids: string[], planId: string, deletedAt: number) {
  const { source, signal } = scope
  const { db, vault, data } = source
  requireMigration(db.name === path.join(data, DB_NAME), stale)
  const inventory = await scanSourceVault(vault, signal)
  const before = version(db)
  const report = await scanDataIntegrityExclusive({ ...source, signal, ...servingMasterKeySource(source) })
  let candidates: CleanupCandidates | undefined
  await captureHistoricalCleanupReview(db, vault, report, signal, value => { candidates = value })
  requireMigration(candidates && version(db) === before, stale)
  assertSameScan(inventory, candidates.inventory)
  const archive: CleanupArchive = {
    format: 'nuvyn-historical-image-cleanup', version: 2, basis: 'owner-approved-archival-removal',
    planId, deletedAt, history: candidates.history, pairing: candidates.pairing, registrations: [], notes: [],
  }
  for (const id of ids) {
    const image = candidates.images.get(id)
    const note = candidates.notes.get(id)
    if (image) archive.registrations.push(image)
    else if (note) archive.notes.push(note)
    else requireMigration(false, stale)
  }
  validateArchive(archive, attachmentVaultKey(vault))
  requireMigration(Buffer.byteLength(encoded(archive)) <= DATA_REPAIR_MAX_BACKUP_BYTES, 'data-repair-backup-too-large')
  return { archive, before, inventory }
}

export function planCleanup(scope: Scope, ids: string[]): Promise<CleanupPlan> {
  requireMigration(ids.length && ids.length <= CLEANUP_MAX_ROWS && new Set(ids).size === ids.length, stale)
  return instanceWriteBarrier.freeze(scope.signal, async () => {
    const id = randomUUID()
    const deletedAt = Date.now()
    const { archive } = await observe(scope, ids, id, deletedAt)
    check(scope)
    for (const [key, entry] of plans) if (entry.plan.expiresAt <= Date.now()) plans.delete(key)
    requireMigration(plans.size < 16, 'data-repair-plan-limit')
    const legacyDiaryNotes = archive.notes.filter(note => note.legacyDiary).length
    const plan = { id, notes: archive.notes.length, images: archive.registrations.length, expiresAt: Date.now() + 300_000,
      ...(legacyDiaryNotes ? { legacyDiaryNotes } : {}) }
    plans.set(id, { plan, owner: scope.owner, db: scope.source.db, ids, paths: archive.notes.map(note => note.document.path), deletedAt, expected: digest(encoded(archive)) })
    return plan
  })
}

async function revalidate(scope: Execution, entry: Entry) {
  check(scope, entry)
  const current = await observe(scope, entry.ids, scope.planId, entry.deletedAt)
  check(scope, entry)
  requireMigration(digest(encoded(current.archive)) === entry.expected, stale)
  return current
}

export async function backupCleanup(scope: Execution & { workspace: MigrationWorkspace; password: Buffer }) {
  const entry = entryFor(scope)
  await scope.authorize()
  const inspect = () => instanceWriteBarrier.freeze(scope.signal, () => revalidate(scope, entry))
  const { archive } = await inspect()
  const bytes = await createVerifiedRepairBackup({ ...scope, bytes: Buffer.from(encoded(archive)),
    validate: async () => { await inspect() } })
  check(scope, entry)
  entry.backup = digest(bytes)
  return bytes
}

function removeSelected(db: Database, vault: string, archive: CleanupArchive) {
  const selected = new Set(archive.registrations.map(row => JSON.stringify([row.vault_key, row.path])))
  const inventory = () => db.prepare('SELECT * FROM note_image_identity ORDER BY vault_key,path').all() as Registration[]
  const keep = inventory().filter(row => !selected.has(JSON.stringify([row.vault_key, row.path])))
  const trash = () => digest(JSON.stringify(db.prepare('SELECT * FROM attachment_trash ORDER BY id').all()))
  const originalTrash = trash()
  const projectImage = projectNoteImageReferenceQuery(db)
  const remove = db.prepare(`DELETE FROM note_image_identity WHERE vault_key=@vault_key AND path=@path
    AND resource_id=@resource_id AND mime_type=@mime_type AND byte_size=@byte_size AND sha256=@sha256
    AND dev=@dev AND ino=@ino AND mtime=@mtime`)
  for (const row of archive.registrations) {
    // The identity delete trigger would also remove links absent from the cleanup archive.
    requireMigration(!projectImage.get(row.resource_id), stale)
    requireMigration(!lstatSync(path.join(vault, row.path), { throwIfNoEntry: false }) && remove.run(row).changes === 1, stale)
  }
  for (const note of archive.notes) {
    const { id, path: logical } = note.document
    requireMigration(!lstatSync(path.join(vault, logical + '.md'), { throwIfNoEntry: false })
      && JSON.stringify(readCleanupNote(db, logical, note.legacyDiary)) === JSON.stringify(note)
      && deleteDocumentMetadata(db, logical, archive.deletedAt)
      && !db.prepare('SELECT 1 FROM documents WHERE id=?').get(id)
      && db.prepare('SELECT 1 FROM history_metadata_document_tombstones WHERE document_id=? AND original_path=? AND deleted_at=?')
        .get(id, logical, archive.deletedAt), stale)
  }
  requireMigration(trash() === originalTrash && JSON.stringify(inventory()) === JSON.stringify(keep), stale)
  checkDatabase(db)
}

export async function applyCleanup(scope: Execution & { backup: Buffer }) {
  const entry = entryFor(scope)
  const hash = digest(scope.backup)
  requireMigration(entry.backup === hash, 'data-repair-backup-mismatch')
  await scope.authorize()
  const { db, vault } = scope.source
  const execute = async () => {
    const { archive, before, inventory } = await revalidate(scope, entry)
    assertSameScan(inventory, await scanSourceVault(vault, scope.signal))
    db.transaction(() => {
      check(scope, entry)
      requireMigration(entry.backup === hash && version(db) === before && db.pragma('foreign_keys', { simple: true }) === 1, stale)
      removeSelected(db, vault, archive)
      check(scope, entry)
    }).immediate()
    plans.delete(scope.planId)
    notifyAttachmentReferencesChanged()
    if (archive.notes.length) {
      const index = await getIndex().catch(() => null)
      for (const note of archive.notes) index?.applyDelete(note.document.path)
    }
    return { removed: entry.ids.length }
  }
  return instanceWriteBarrier.freeze(scope.signal, () => withVaultMutation(vault,
    () => withVaultStructureLock(() => withDocumentWriteLocks(entry.paths, execute))))
}
