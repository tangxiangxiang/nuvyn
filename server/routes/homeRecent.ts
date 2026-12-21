import { lstat } from 'node:fs/promises'
import type { Database } from 'better-sqlite3'
import { Hono } from 'hono'
import type { HomeRecentItem } from '../../shared/homeActivity.js'
import { isProjectResourceId } from '../../shared/projects.js'
import { isIntegrityNotePath } from '../knowledgeIntegrity.js'
import { isPendingNoteImportPath } from '../noteImportJournalRead.js'
import { CONTENT_DIR, resolveSafeRelativePath } from '../paths.js'
import { metadataDb } from './shared.js'

const LIMIT = 5
const CANDIDATE_LIMIT = 200
type Note = { id: string; path: string; title: string }
const routes = new Hono()
routes.use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next() })

async function visibleNote(db: Database, note: Note, signal: AbortSignal): Promise<boolean> {
  if (!isIntegrityNotePath(note.path) || isPendingNoteImportPath(db, note.path)) return false
  try {
    const file = await resolveSafeRelativePath(CONTENT_DIR, note.path + '.md', { signal })
    return (await lstat(file)).isFile()
  } catch {
    signal.throwIfAborted()
    return false
  }
}

routes.get('/', async c => {
  const db = metadataDb()
  const signal = c.req.raw.signal
  const boards = db.prepare(`SELECT id, title, last_opened_at AS openedAt FROM boards
    WHERE deleted_at IS NULL AND last_opened_at IS NOT NULL ORDER BY last_opened_at DESC, id LIMIT ?`)
    .all(LIMIT) as Array<Omit<HomeRecentItem, 'kind'>>
  const notes = db.prepare(`SELECT d.id, d.title, d.path, recent.opened_at AS openedAt
    FROM note_recent_access AS recent JOIN documents AS d ON d.id = recent.document_id
    ORDER BY recent.opened_at DESC, recent.document_id LIMIT ?`)
    .all(CANDIDATE_LIMIT) as Array<Note & { openedAt: number }>
  const items: HomeRecentItem[] = boards.map(row => ({ kind: 'board', ...row }))
  let visibleNotes = 0
  for (const { id, title, openedAt, path } of notes) {
    if (!await visibleNote(db, { id, title, path }, signal)) continue
    // Avoid publishing a stale identity if a filesystem check yielded to a
    // concurrent move or delete.
    const current = db.prepare('SELECT path, title FROM documents WHERE id = ?').get(id) as Omit<Note, 'id'> | undefined
    if (current?.path !== path) continue
    items.push({ kind: 'note', id, title: current.title, openedAt })
    if (++visibleNotes === LIMIT) break
  }
  // A Board may have entered the trash while we were checking Notes.
  const liveBoard = db.prepare('SELECT title FROM boards WHERE id = ? AND deleted_at IS NULL')
  return c.json({ items: items.filter(item => {
    if (item.kind !== 'board') return true
    const current = liveBoard.get(item.id) as { title: string } | undefined
    if (current) item.title = current.title
    return !!current
  }).sort((a, b) => b.openedAt - a.openedAt || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)).slice(0, LIMIT) })
})

routes.post('/notes/:id', async c => {
  const id = c.req.param('id')
  const db = metadataDb()
  const note = isProjectResourceId(id) ? db.prepare('SELECT id, path, title FROM documents WHERE id = ?').get(id) as Note | undefined : undefined
  const signal = c.req.raw.signal
  if (!note || !await visibleNote(db, note, signal)) return c.json({ code: 'home-note-unavailable' }, 404)
  signal.throwIfAborted()
  const result = db.prepare(`INSERT INTO note_recent_access (document_id, opened_at)
    SELECT id, ? FROM documents WHERE id = ? AND path = ?
    ON CONFLICT(document_id) DO UPDATE SET opened_at = max(opened_at, excluded.opened_at)`)
    .run(Date.now(), note.id, note.path)
  return result.changes ? c.body(null, 204) : c.json({ code: 'home-note-unavailable' }, 404)
})

export default routes
