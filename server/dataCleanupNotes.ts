import type { Database } from 'better-sqlite3'
import { isManagedDiaryPath } from '../shared/diaryProtocol.js'
import { isIntegrityNotePath } from './knowledgeIntegrity.js'
import { requireMigration } from './migration/errors.js'

type Document = {
  id: string; path: string; title: string; summary: string; created_at: number; updated_at: number
  mood: string | null; note_bundle_origin: string | null
}
type Link = { association_id: number; tag_id: number; name: string; normalized_name: string }
export type ArchivedNote = { document: Document; links: Link[]; hidden: boolean; legacyDiary?: true }

export function readCleanupNote(db: Database, logical: string, legacyDiary?: true): ArchivedNote | undefined {
  const document = db.prepare('SELECT * FROM documents WHERE path=?').get(logical) as Document | undefined
  if (!document?.id || typeof document.id !== 'string'
    || !(legacyDiary ? isManagedDiaryPath(logical) : isIntegrityNotePath(logical))
    || typeof document.title !== 'string' || typeof document.summary !== 'string'
    || (document.note_bundle_origin !== null && typeof document.note_bundle_origin !== 'string') || !Number.isSafeInteger(document.created_at)
    || !Number.isSafeInteger(document.updated_at)
    || (document.mood !== null && (!legacyDiary || typeof document.mood !== 'string'))) return
  const id = document.id
  // Detached tombstones for another generation stay untouched, including their backups.
  // Refuse ambiguous generations, recovery provenance, and cross-domain owners.
  if (db.prepare(`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM metadata_migrations WHERE path=@logical OR document_id=@id OR path='@deleted/'||@id
      OR (original_path=@logical AND NOT (status='orphaned' AND document_id IS NULL
        AND path GLOB '@deleted/?*' AND instr(substr(path, 10), '/')=0)))
    OR EXISTS (SELECT 1 FROM history_metadata_document_tombstones WHERE document_id=@id OR original_path=@logical)
    OR EXISTS (SELECT 1 FROM history_metadata_revisions WHERE document_id=@id OR generation_id=@id OR path_at_revision=@logical||'.md')
    OR EXISTS (SELECT 1 FROM tag_undo_association_deltas WHERE document_id=@id)
    OR EXISTS (SELECT 1 FROM sessions WHERE document_id=@id)
    OR EXISTS (SELECT 1 FROM documents WHERE path=@logical COLLATE NOCASE AND id<>@id)`).get({ logical, id })) return
  const links = db.prepare(`SELECT d.association_id,d.tag_id,t.name,t.normalized_name FROM document_tags d
    JOIN tags t ON t.id=d.tag_id WHERE document_id=? ORDER BY association_id`).all(id) as Link[]
  if (links.some(link => !Number.isSafeInteger(link.association_id) || !Number.isSafeInteger(link.tag_id)
    || typeof link.name !== 'string' || typeof link.normalized_name !== 'string')) return
  return { document, links, hidden: !!db.prepare('SELECT 1 FROM hidden_note_documents WHERE document_id=?').get(id),
    ...(legacyDiary ? { legacyDiary } : {}) }
}

export function restoreCleanupNote(db: Database, note: ArchivedNote, deletedAt: number) {
  const { document, links, hidden } = note
  const { id, path } = document
  const stale = 'data-repair-plan-stale'
  requireMigration(typeof path === 'string' && (note.legacyDiary === true ? isManagedDiaryPath(path) : isIntegrityNotePath(path))
    && (note.legacyDiary === undefined || note.legacyDiary === true) && typeof id === 'string'
    && Array.isArray(links) && typeof hidden === 'boolean'
    && !db.prepare('SELECT 1 FROM documents WHERE id=? OR path=? COLLATE NOCASE').get(id, path)
    && db.prepare(`DELETE FROM history_metadata_document_tombstones
      WHERE document_id=? AND original_path=? AND deleted_at=?`).run(id, path, deletedAt).changes === 1, stale)
  db.prepare(`INSERT INTO documents(id,path,title,summary,created_at,updated_at,mood,note_bundle_origin)
    VALUES(@id,@path,@title,@summary,@created_at,@updated_at,@mood,@note_bundle_origin)`).run(document)
  for (const link of links) {
    requireMigration(db.prepare('SELECT 1 FROM tags WHERE id=? AND name=? AND normalized_name=?')
      .get(link.tag_id, link.name, link.normalized_name), stale)
    db.prepare('INSERT INTO document_tags(association_id,document_id,tag_id) VALUES(?,?,?)')
      .run(link.association_id, id, link.tag_id)
  }
  // Visibility survives domain deletion. Never overwrite a later preference.
  requireMigration(JSON.stringify(readCleanupNote(db, path, note.legacyDiary)) === JSON.stringify(note), stale)
}
