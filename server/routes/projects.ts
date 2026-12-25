import { projectAttachmentReferences } from '../attachments/vaultAttachmentIdentity.js'
import { sanitizeNoteSvg } from '../noteSvg.js'
import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import type { Database } from 'better-sqlite3'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  HOME_PROJECT_LIMIT, PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX,
  isPrivateProjectReference, isProjectReferenceKind, isProjectResourceId, isProjectAttachmentKind, isProjectStatus,
  type HomeProject, type HomeProjectScheduleCount, type Project, type ProjectStatus, type ProjectReference, type ProjectFinanceSummary, type ProjectReferenceKey, type ProjectPickerReference,
} from '../../shared/projects.js'
import { SqliteBoardRepository } from '../board/repository.js'
import { withDiaryBodyOperation } from '../diaryAccess/guard.js'
import { DiaryAccessServiceError, type DiaryBodyOperation } from '../diaryAccess/service.js'
import { diaryLifeStore } from '../diaryLife.js'
import { diaryTaskStore } from '../diaryTasks.js'
import { isIntegrityNotePath } from '../knowledgeIntegrity.js'
import { isPendingNoteImportPath, pendingNoteImportFence } from '../noteImportJournalRead.js'
import { CONTENT_DIR, resolveSafeRelativePath } from '../paths.js'
import { metadataDb } from './shared.js'
import { apiErrorResponse } from '../apiErrors.js'
import { downloadProjectAttachment, linkProjectAttachment, readProjectAttachment, searchProjectAttachments } from '../attachments/projectAttachments.js'
import { createLedgerRepository, ledgerActivityCalendar, readLedgerTransactionSummaries } from '../ledger/repository.js'
import { createLedgerProjections } from '../ledger/projections.js'
import { parseTransactionQuery } from '../ledger/validation.js'
import { civilDate, eventOccurrenceStart, lifePeriodSummary, nextOccurrence, occursOn } from '../../shared/diaryLife.js'
import { diaryToday, resolveDiaryTimeZone, DIARY_TIME_ZONE_HEADER } from '../diaryDate.js'
import { localDateRange } from '../ledger/time.js'
import { checkedSubMinor } from '../ledger/money.js'
import { withLedgerErrors } from '../ledger/routes/shared.js'

type Env = { Variables: { authUser: { id: number }; authSessionId: number } }
type ProjectRow = Omit<Project, 'pinned'> & { pinned: number }
type NoteRow = { path: string; title: string; updatedAt: number }
const routes = new Hono<Env>()
routes.use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next() })
// A profile edit includes both the original and proposed text, including JSON escapes.
const projectBody = bodyLimit({ maxSize: 4096 })
const profileEditBody = bodyLimit({ maxSize: 8192 })
routes.use('*', (c, next) => (c.req.method === 'PATCH' ? profileEditBody : projectBody)(c, next))

function projectFromRow(row: ProjectRow): Project {
  return { ...row, pinned: row.pinned === 1 }
}
function readProject(db: Database, id: string): Project | null {
  if (!isProjectResourceId(id)) return null
  const row = db.prepare('SELECT id, name, description, pinned, status FROM projects WHERE id = ?').get(id) as ProjectRow | undefined
  return row ? projectFromRow(row) : null
}
function fields(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const { name, description = '', pinned = false, status = 'active' } = value as Partial<Project>
  if (typeof name !== 'string' || typeof description !== 'string' || typeof pinned !== 'boolean' || !isProjectStatus(status)) return null
  const title = name.trim()
  const details = description.trim()
  return title && title.length <= PROJECT_NAME_MAX && details.length <= PROJECT_DESCRIPTION_MAX
    ? { name: title, description: details, pinned, status } : null
}
function notFound(c: Context<Env>) { return c.json({ code: 'project-not-found' }, 404) }
function targetUnavailable(c: Context<Env>) { return c.json({ code: 'project-reference-unavailable' }, 404) }
function refKey(c: Context<Env>): ProjectReferenceKey | null {
  const kind = c.req.param('kind')
  const id = c.req.param('target')
  return isProjectReferenceKind(kind) && isProjectResourceId(id) ? { kind, id } : null
}

async function notePresent(path: string, signal: AbortSignal): Promise<boolean> {
  try {
    const file = await resolveSafeRelativePath(CONTENT_DIR, path + '.md', { signal })
    return (await lstat(file)).isFile()
  } catch {
    signal.throwIfAborted()
    return false
  }
}

function ledgerReferences(db: Database, ids: readonly string[]): ProjectReference[] {
  return readLedgerTransactionSummaries(db, ids).map(({ id, updatedAt, ...transaction }) => ({
    kind: 'ledger', id, title: transaction.title, updatedAt, transaction,
  }))
}

function readPublicTarget(db: Database, key: ProjectReferenceKey): ProjectReference | null {
  if (key.kind === 'ledger') return ledgerReferences(db, [key.id])[0] ?? null
  if (key.kind === 'board') {
    const row = new SqliteBoardRepository(db).getBoardMetadata(key.id)
    return row ? { ...key, title: row.title, updatedAt: row.updatedAt, thumbnailAssetId: row.thumbnailAssetId } : null
  }
  if (key.kind !== 'note') return null
  const row = db.prepare('SELECT path, title, updated_at AS updatedAt FROM documents WHERE id = ?').get(key.id) as NoteRow | undefined
  return row && isIntegrityNotePath(row.path) && !isPendingNoteImportPath(db, row.path)
    ? { ...key, title: row.title, updatedAt: row.updatedAt, notePath: row.path } : null
}

function readPrivateTarget(db: Database, owner: number, op: DiaryBodyOperation, key: ProjectReferenceKey, today?: string): ProjectReference | null {
  op.assertCurrent()
  if (key.kind === 'event') {
    const record = diaryLifeStore(db, owner, op).getEvent(key.id)
    if (!record) return null
    const reference: ProjectReference = { ...key, title: record.title, updatedAt: record.updatedAt, date: record.startDate, emoji: record.emoji }
    if (today) {
      // Keep the original reference date and identity; only the dedicated
      // Schedule tab needs the current recurring occurrence and its status.
      const occurrence = occursOn(record, today) ? today : nextOccurrence(record, today)
      const ongoing = lifePeriodSummary(record, today)?.status === 'active'
      const date = ongoing ? record.startDate : occurrence ?? record.startDate
      reference.eventSchedule = {
        date, upcoming: ongoing || occurrence !== null,
        time: !record.allDay && (!occurrence || eventOccurrenceStart(record, date) === date) ? record.startTime : null,
        ...(ongoing ? { ongoing: true } as const : {}),
      }
    }
    return reference
  }
  const tasks = diaryTaskStore(db, owner, op)
  if (key.kind === 'todo-series') {
    const record = tasks.getSeries(key.id)
    return record ? { ...key, title: record.title, updatedAt: record.updatedAt } : null
  }
  if (key.kind === 'todo') {
    const record = tasks.getTask(key.id)
    return record ? { ...key, title: record.title, completed: record.completedAt !== null, date: record.dueDate, updatedAt: record.updatedAt } : null
  }
  return null
}

function linked(db: Database, project: string, privateOnly: boolean): ProjectReferenceKey[] {
  // Separate subsets before mapping, not after fetching. No total, timestamps,
  // placeholder, or cursor derived from invisible rows leaves either endpoint.
  return db.prepare(`SELECT kind, target_id AS id FROM project_references
    WHERE project_id = ? AND kind IN (${privateOnly ? "'todo','todo-series','event'" : "'note','board','ledger','attachment-asset','attachment-note-image','attachment-file'"})
    ORDER BY created_at, kind, target_id`).all(project) as ProjectReferenceKey[]
}

async function guardedPrivate(c: Context<Env>, action: (db: Database, owner: number, op: DiaryBodyOperation) => Response) {
  const locked = () => c.json({ code: 'diary-locked' }, 423)
  const owner = c.get('authUser')?.id
  if (typeof owner !== 'number') return locked()
  try {
    return await withDiaryBodyOperation(c, op => {
      const result = action(metadataDb(), owner, op)
      op.assertCurrent()
      return result
    }) ?? locked()
  } catch (error) {
    if (error instanceof DiaryAccessServiceError) return locked()
    throw error
  }
}

function setReference(db: Database, project: string, key: ProjectReferenceKey, add: boolean): void {
  if (add) {
    db.prepare(`INSERT INTO project_references(project_id,kind,target_id,created_at) VALUES (?,?,?,?)
      ON CONFLICT(project_id,kind,target_id) DO NOTHING`).run(project, key.kind, key.id, Date.now())
  } else {
    db.prepare('DELETE FROM project_references WHERE project_id=? AND kind=? AND target_id=?').run(project, key.kind, key.id)
  }
}

const projectListOrder = "CASE WHEN status = 'active' THEN 0 ELSE 1 END, CASE WHEN status = 'active' THEN pinned ELSE 0 END DESC, updated_at DESC, id"

routes.get('/', c => {
  const rows = metadataDb().prepare(`SELECT id, name, description, pinned, status FROM projects ORDER BY ${projectListOrder}`).all() as ProjectRow[]
  return c.json({ projects: rows.map(projectFromRow) })
})

const homeProjectsWhere = "status = 'active' AND pinned = 1"
const homeProjectIds = `SELECT id FROM projects WHERE ${homeProjectsWhere} ORDER BY updated_at DESC, id LIMIT ?`

routes.get('/home', async c => {
  const db = metadataDb()
  const signal = c.req.raw.signal
  const allProjects = c.req.query('scope') === 'all'
  const projects = (allProjects
    ? db.prepare(`SELECT id, name, description, pinned, status FROM projects ORDER BY ${projectListOrder}`).all()
    : db.prepare(`SELECT id, name, description, pinned, status FROM projects
      WHERE ${homeProjectsWhere} ORDER BY updated_at DESC, id LIMIT ?`).all(HOME_PROJECT_LIMIT)) as ProjectRow[]
  if (!projects.length) return c.json({ projects: [] as HomeProject[] })
  const ids = projects.map(project => project.id)
  const scope = ids.map(() => '?').join(',')
  const notes = db.prepare(`SELECT r.project_id AS projectId, r.target_id AS targetId, d.path FROM project_references r
    JOIN documents d ON d.id = r.target_id
    WHERE r.kind = 'note' AND r.project_id IN (${scope})`)
  const candidates = notes.all(...ids) as { projectId: string; targetId: string; path: string }[]
  const originalPaths = new Map(candidates.map(row => [row.targetId, row.path]))
  const pending = pendingNoteImportFence(db)
  const paths = [...new Set(candidates.map(row => row.path))]
    .filter(path => isIntegrityNotePath(path) && !pending(path))
  const present = new Set<string>()
  // Only filesystem metadata is needed for Notes; verify each distinct path once.
  for (let i = 0; i < paths.length; i += 16) {
    await Promise.all(paths.slice(i, i + 16).map(async path => {
      signal.throwIfAborted()
      if (await notePresent(path, signal)) present.add(path)
    }))
  }
  signal.throwIfAborted()
  const activeFence = pendingNoteImportFence(db)
  const totals = new Map(ids.map(id => [id, { note: 0, board: 0, ledger: 0, attachments: 0 }]))
  for (const row of notes.all(...ids) as typeof candidates) {
    if (originalPaths.get(row.targetId) === row.path && present.has(row.path) && !activeFence(row.path)) {
      totals.get(row.projectId)!.note++
    }
  }
  const boards = db.prepare(`SELECT r.project_id AS projectId, COUNT(*) AS count FROM project_references r
    JOIN boards b ON b.id = r.target_id AND b.deleted_at IS NULL
    WHERE r.kind = 'board' AND r.project_id IN (${scope}) GROUP BY r.project_id`).all(...ids) as { projectId: string; count: number }[]
  for (const row of boards) totals.get(row.projectId)!.board = row.count
  const ledger = db.prepare(`SELECT r.project_id AS projectId, COUNT(*) AS count FROM project_references r
    JOIN ledger_transactions t ON t.id = r.target_id AND t.deleted_at IS NULL
    WHERE r.kind = 'ledger' AND NOT (t.group_id IS NOT NULL AND t.type IN ('income','expense'))
      AND r.project_id IN (${scope}) GROUP BY r.project_id`).all(...ids) as { projectId: string; count: number }[]
  if (ledgerActivityCalendar(db, Date.now())) {
    for (const row of ledger) totals.get(row.projectId)!.ledger = row.count
  }
  // One bulk reference projection; no attachment byte reads or per-reference SQL.
  for (const refs of projectAttachmentReferences(db, CONTENT_DIR, ids).values()) {
    for (const reference of refs) {
      const total = totals.get(reference.owner.id)
      if (total) total.attachments++
    }
  }
  const summary: HomeProject[] = projects.map(row => ({ ...projectFromRow(row), counts: totals.get(row.id)! }))
  return c.json({ projects: summary })
})

routes.get('/home/diary', c => guardedPrivate(c, (db, owner, op) => {
  op.assertCurrent()
  const counts = db.prepare(`SELECT r.project_id AS projectId, COUNT(*) AS count FROM project_references r
    WHERE ${c.req.query('scope') === 'all' ? '1=1' : `r.project_id IN (${homeProjectIds})`} AND (
      (r.kind = 'event' AND EXISTS (SELECT 1 FROM diary_events WHERE owner_user_id = @owner AND id = r.target_id))
      OR (r.kind = 'todo' AND EXISTS (SELECT 1 FROM diary_tasks WHERE owner_user_id = @owner AND id = r.target_id))
      OR (r.kind = 'todo-series' AND EXISTS (SELECT 1 FROM diary_task_series WHERE owner_user_id = @owner AND id = r.target_id))
    ) GROUP BY r.project_id`).all(...(c.req.query('scope') === 'all' ? [] : [HOME_PROJECT_LIMIT]), { owner }) as HomeProjectScheduleCount[]
  return c.json({ counts })
}))

function pickerOffset(value: string | undefined): number | null {
  if (value === undefined) return 0
  const offset = /^\d+$/.test(value) ? Number(value) : -1
  return Number.isSafeInteger(offset) && offset >= 0 && offset <= 100_000 ? offset : null
}
function pickerQuery(c: Context<Env>) {
  const query = c.req.query('q')?.trim() ?? ''
  const offset = pickerOffset(c.req.query('cursor'))
  const from = c.req.query('from') || undefined
  const to = c.req.query('to') || undefined
  if (query.length > 120 || offset === null || (from && !civilDate(from)) || (to && !civilDate(to)) || (from && to && from > to)) return null
  return { query: query.toLocaleLowerCase(), offset, from, to }
}
function excludedKeys(db: Database, projectId: string, diary: boolean): Set<string> {
  return new Set(linked(db, projectId, diary).map(key => key.kind + ':' + key.id))
}

// Metadata-only browsing for Note and Board; do not invoke full-text/scene search.
routes.get('/:project/candidates', async c => {
  const db = metadataDb()
  const id = c.req.param('project')
  if (!readProject(db, id)) return notFound(c)
  const input = pickerQuery(c)
  const kind = c.req.query('kind')
  const directory = c.req.query('directory') || ''
  if (!input || (kind !== 'note' && kind !== 'board') || directory.length > 1024) return c.json({ code: 'invalid-project-search' }, 400)
  const excluded = excludedKeys(db, id, false)
  const fence = pendingNoteImportFence(db)
  const source = kind === 'note'
    ? db.prepare(`SELECT id, title, path, updated_at AS updatedAt FROM documents
      WHERE NOT EXISTS (SELECT 1 FROM project_references r WHERE r.project_id = ? AND r.kind = 'note' AND r.target_id = documents.id)
        AND (? = '' OR substr(path, 1, length(?) + 1) = ? || '/')
        AND (? = '' OR instr(lower(title), ?) > 0 OR instr(lower(id), ?) > 0)
      ORDER BY updated_at DESC, id LIMIT 101 OFFSET ?`).all(id, directory, directory, directory, input.query, input.query, input.query, input.offset) as (NoteRow & { id: string })[]
    : db.prepare(`SELECT id, title, updated_at AS updatedAt FROM boards WHERE deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM project_references r WHERE r.project_id = ? AND r.kind = 'board' AND r.target_id = boards.id)
        AND (? = '' OR instr(lower(title), ?) > 0 OR instr(lower(id), ?) > 0)
      ORDER BY updated_at DESC, id LIMIT 101 OFFSET ?`).all(id, input.query, input.query, input.query, input.offset) as (NoteRow & { id: string })[]
  const results: ProjectPickerReference[] = []
  let consumed = 0
  for (const row of source.slice(0, 100)) {
    c.req.raw.signal.throwIfAborted()
    consumed++
    if (!isProjectResourceId(row.id) || excluded.has(kind + ':' + row.id)) continue
    if (kind === 'note' && (!isIntegrityNotePath(row.path) || fence(row.path) || !await notePresent(row.path, c.req.raw.signal))) continue
    const folder = kind === 'note' ? row.path.split('/').slice(0, -1).join('/') : undefined
    results.push({ kind, id: row.id, title: row.title, updatedAt: row.updatedAt, ...(folder ? { directory: folder } : {}) })
    if (results.length === 20) break
  }
  // Directory options contain only legal public Note metadata, never body text.
  const directories = kind === 'note' && input.offset === 0 ? new Set<string>() : null
  if (directories) for (const row of db.prepare('SELECT path FROM documents').iterate() as Iterable<{ path: string }>) {
    if (!isIntegrityNotePath(row.path) || fence(row.path)) continue
    const parts = row.path.split('/').slice(0, -1)
    for (let i = 1; i <= parts.length; i++) directories.add(parts.slice(0, i).join('/'))
  }
  return c.json({ results, cursor: consumed < source.length ? String(input.offset + consumed) : null,
    ...(directories ? { directories: [...directories].sort() } : {}) })
})

routes.get('/:project/diary-candidates', c => guardedPrivate(c, (db, owner, op) => {
  const id = c.req.param('project')
  if (!readProject(db, id)) return notFound(c)
  const input = pickerQuery(c)
  const kind = c.req.query('kind')
  const status = c.req.query('status') ?? 'open'
  const zone = resolveDiaryTimeZone(c.req.header(DIARY_TIME_ZONE_HEADER))
  if (!input || !zone || (kind !== 'todo' && kind !== 'event') || (status !== 'open' && status !== 'completed' && status !== 'all')) {
    return c.json({ code: 'invalid-project-search' }, 400)
  }
  const options = { ...input, today: diaryToday(zone), excluded: excludedKeys(db, id, true) }
  return c.json(kind === 'todo' ? diaryTaskStore(db, owner, op).projectTasks({ ...options, status })
    : diaryLifeStore(db, owner, op).projectEvents(options))
}))

routes.get('/attachment-search', async c => {
  const query = c.req.query('q')?.trim() ?? ''
  const raw = c.req.query('cursor') ?? '0'
  const offset = /^\d+$/.test(raw) ? Number(raw) : -1
  if (query.length > 120 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) return c.json({ code: 'invalid-project-search' }, 400)
  const db = metadataDb()
  const projectId = c.req.query('project')
  const type = c.req.query('type')
  if (projectId && !readProject(db, projectId)) return notFound(c)
  if (type !== undefined && !['image', 'file', 'pdf', 'presentation'].includes(type)) return c.json({ code: 'invalid-project-search' }, 400)
  try {
    const page = await searchProjectAttachments(db, CONTENT_DIR, query, offset, c.req.raw.signal, type === 'image' ? 'image' : type ? 'file' : undefined)
    const excluded = projectId ? excludedKeys(db, projectId, false) : new Set<string>()
    return c.json({ ...page, results: page.results.filter(row => {
      if (excluded.has(row.kind + ':' + row.id)) return false
      if (type === 'pdf') return row.attachment?.mimeType === 'application/pdf'
      if (type === 'presentation') return /powerpoint|presentationml/.test(row.attachment?.mimeType ?? '')
      return true
    }) })
  } catch (error) { return apiErrorResponse(c, error, { code: 'project-attachment-search-failed', message: 'Could not search attachments.' }) }
})

routes.post('/:project/attachments', async c => {
  const db = metadataDb()
  const id = c.req.param('project')
  if (!readProject(db, id)) return notFound(c)
  try {
    await linkProjectAttachment(db, CONTENT_DIR, id, await c.req.json().catch(() => null), c.req.raw.signal)
    return c.body(null, 204)
  } catch (error) { return apiErrorResponse(c, error, { code: 'project-attachment-link-failed', message: 'Could not link attachment.' }) }
})

routes.get('/:project/attachments/:kind/:target/:action', async c => {
  const key = refKey(c)
  const action = c.req.param('action')
  if (!key || !isProjectAttachmentKind(key.kind) || (action !== 'download' && action !== 'preview')) return targetUnavailable(c)
  try {
    const file = await downloadProjectAttachment(metadataDb(), CONTENT_DIR, c.req.param('project'), key, c.req.raw.signal)
    if (action === 'preview') {
      if (!file.mimeType.startsWith('image/')) return targetUnavailable(c)
      const data = file.mimeType === 'image/svg+xml' ? sanitizeNoteSvg(file.bytes) : file.bytes
      return c.body(new Uint8Array(data), 200, {'Content-Type':file.mimeType,'Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'})
    }
    return c.body(new Uint8Array(file.bytes), 200, { 'Content-Type': 'application/octet-stream',
      'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name).replace(/['()*]/g, value => '%' + value.charCodeAt(0).toString(16)),
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' })
  } catch (error) { return apiErrorResponse(c, error, { code: 'project-attachment-download-failed', message: 'Could not download attachment.' }) }
})

// Reuse the Ledger's validated, logical transaction search and stable cursor.
routes.get('/ledger-search', c => withLedgerErrors(c, () => {
  const db = metadataDb()
  const raw = c.req.query('q')?.trim() ?? ''
  const cursor = c.req.query('cursor')
  const projectId = c.req.query('project')
  if (projectId && !readProject(db, projectId)) return notFound(c)
  const from = c.req.query('from') || undefined
  const to = c.req.query('to') || undefined
  if (raw.length > 120 || (from && !civilDate(from)) || (to && !civilDate(to)) || (from && to && from > to)) return c.json({ code: 'invalid-project-search' }, 400)
  const settings = ledgerActivityCalendar(db, Date.now())
  if (!settings) return c.json({ results: [], cursor: null })
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? localDateRange(raw, settings.timezone) : null
  const startMs = from ? localDateRange(from, settings.timezone).startMs : date?.startMs
  const endMs = to ? localDateRange(to, settings.timezone).endMs : date?.endMs
  const type = c.req.query('type')
  if (type && !['all', 'income', 'expense', 'transfer', 'repayment', 'withdrawal', 'adjustment'].includes(type)) return c.json({ code: 'invalid-project-search' }, 400)
  const baseType = type === 'repayment' || type === 'withdrawal' ? 'transfer' : type === 'adjustment' ? 'all' : type
  const query = parseTransactionQuery({ ...(!date ? { search: raw } : {}), ...(cursor ? { cursor } : {}), ...(baseType ? { type: baseType } : {}),
    ...(startMs !== undefined ? { from: String(startMs) } : {}), ...(endMs !== undefined ? { to: String(endMs) } : {}), limit: '20' })
  const page = createLedgerProjections(createLedgerRepository(db)).listTransactions(query, { includeSummary: false })
  const ids = page.transactions.map(row => row.id)
  const excluded = projectId ? excludedKeys(db, projectId, false) : new Set<string>()
  const found = new Map(ledgerReferences(db, ids).map(row => [row.id, row]))
  return c.json({ results: ids.flatMap(id => {
    const row = found.get(id)
    if (!row || excluded.has('ledger:' + id)) return []
    if (type === 'transfer' || type === 'repayment' || type === 'withdrawal') return row.transaction?.transferKind === (type === 'transfer' ? 'general' : type) ? [row] : []
    if (type === 'adjustment') return row.transaction?.type === 'adjustment' ? [row] : []
    return [row]
  }), cursor: page.page.nextCursor })
}))

// Creation, pinning, and reopening share the same active-pin invariant.
function pinCapacityAvailable(db: Database, input: { status: ProjectStatus; pinned: boolean }, id: string): boolean {
  if (input.status !== 'active' || !input.pinned) return true
  const count = db.prepare(`SELECT count(*) FROM projects WHERE ${homeProjectsWhere} AND id <> ?`).pluck().get(id) as number
  return count < HOME_PROJECT_LIMIT
}

routes.post('/', async c => {
  const input = fields(await c.req.json().catch(() => null))
  if (!input) return c.json({ code: 'invalid-project' }, 400)
  const project = { id: randomUUID(), ...input }
  const db = metadataDb()
  return db.transaction(() => {
    if (!pinCapacityAvailable(db, project, project.id)) return c.json({ code: 'project-pin-limit' }, 409)
    const now = Date.now()
    db.prepare('INSERT INTO projects (id,name,description,pinned,created_at,updated_at,status) VALUES (?,?,?,?,?,?,?)')
      .run(project.id, project.name, project.description, Number(project.pinned), now, now, project.status)
    return c.json({ project }, 201)
  }).immediate()
})
routes.patch('/:project', async c => {
  const body = await c.req.json().catch(() => null)
  const id = c.req.param('project')
  const db = metadataDb()
  return db.transaction(() => {
    const current = readProject(db, id)
    if (!current) return notFound(c)
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || !['name', 'description', 'status', 'pinned'].some(key => Object.hasOwn(body, key))) {
      return c.json({ code: 'invalid-project' }, 400)
    }
    const input = fields({ ...current, ...body })
    if (!input) return c.json({ code: 'invalid-project' }, 400)
    // Compare the editable values under the same write lock, independently of pin changes.
    const editing = input.name !== current.name || input.description !== current.description || input.status !== current.status
    if (editing || body.expected !== undefined) {
      const expected = body.expected
      if (expected?.name !== current.name || expected?.description !== current.description
        || expected?.status !== current.status || ('pinned' in body && expected.pinned !== current.pinned)) {
        return c.json({ code: 'project-changed' }, 409)
      }
    }
    if (!pinCapacityAvailable(db, input, id)) return c.json({ code: 'project-pin-limit' }, 409)
    if (editing) {
      db.prepare('UPDATE projects SET name=?, description=?, pinned=?, status=?, updated_at=? WHERE id=?')
        .run(input.name, input.description, Number(input.pinned), input.status, Date.now(), id)
    } else if (input.pinned !== current.pinned) {
      db.prepare('UPDATE projects SET pinned=?, updated_at=? WHERE id=?').run(Number(input.pinned), Date.now(), id)
    }
    return c.json({ project: { id, ...input } })
  }).immediate()
})
routes.delete('/:project', c => {
  const id = c.req.param('project')
  if (!isProjectResourceId(id)) return notFound(c)
  return metadataDb().prepare('DELETE FROM projects WHERE id=?').run(id).changes
    ? c.body(null, 204) : notFound(c)
})
routes.get('/:project', async c => {
  const db = metadataDb()
  const id = c.req.param('project')
  const project = readProject(db, id)
  if (!project) return notFound(c)
  const verified = new Map<string, ProjectReference>()
  for (const key of linked(db, id, false)) {
    c.req.raw.signal.throwIfAborted()
    if (key.kind === 'ledger' || key.kind === 'board') continue
    if (isProjectAttachmentKind(key.kind)) {
      const attachment = await readProjectAttachment(db, CONTENT_DIR, key)
      if (attachment) verified.set(key.kind + ':' + key.id, attachment)
      continue
    }
    const target = readPublicTarget(db, key)
    if (!target) continue
    const { notePath } = target
    if (notePath && !await notePresent(notePath, c.req.raw.signal)) continue
    // Rename, trash, or unlink during the file check must not publish a stale row.
    const current = readPublicTarget(db, key)
    if (current && current.notePath === notePath) verified.set(key.kind + ':' + key.id, current)
  }
  // The linked logical rows and their totals must be read from one SQLite
  // snapshot. Ledger enforces a single base currency for all accounts.
  const result = db.transaction(() => {
    const updated = readProject(db, id)
    if (!updated) return null
    // Recheck membership after all file awaits. Read live boards in this snapshot, in link order.
    const keys = linked(db, id, false)
    const boardIds = keys.filter(key => key.kind === 'board').map(key => key.id)
    if (boardIds.length) {
      for (const row of new SqliteBoardRepository(db).listBoards(boardIds)) {
        verified.set('board:' + row.id, { kind: 'board', id: row.id, title: row.title,
          updatedAt: row.updatedAt, thumbnailAssetId: row.thumbnailAssetId })
      }
    }
    const references: ProjectReference[] = []
    for (const key of keys) {
      const row = verified.get(key.kind + ':' + key.id)
      if (row) references.push(row)
    }
    const finance = ledgerReferences(db, keys.filter(key => key.kind === 'ledger').map(key => key.id))
    references.push(...finance)
    const settings = ledgerActivityCalendar(db, Date.now())
    let financeSummary: ProjectFinanceSummary | null = null
    if (settings) {
      try {
        const summary = finance.length
          ? createLedgerRepository(db).summarizeTransactions({ logicalIds: finance.map(row => row.id), limit: 1 })
          : { incomeMinor: 0, expenseMinor: 0 }
        financeSummary = {
          currency: settings.currency, incomeMinor: summary.incomeMinor, expenseMinor: summary.expenseMinor,
          balanceMinor: checkedSubMinor(summary.incomeMinor, summary.expenseMinor),
        }
      } catch {
        // A failed or overflowing aggregate must not be displayed as zero,
        // nor prevent access to the project's other linked resources.
        console.warn('Project finance summary unavailable')
      }
    }
    return { project: updated, references, financeSummary }
  })()
  return result ? c.json(result) : notFound(c)
})
routes.get('/:project/diary', c => guardedPrivate(c, (db, owner, op) => {
  const id = c.req.param('project')
  if (!readProject(db, id)) return notFound(c)
  const today = diaryToday(resolveDiaryTimeZone(c.req.header(DIARY_TIME_ZONE_HEADER)) ?? undefined)
  const references = linked(db, id, true).flatMap(key => {
    c.req.raw.signal.throwIfAborted()
    const target = readPrivateTarget(db, owner, op, key, today)
    return target ? [target] : []
  })
  return c.json({ references })
}))
routes.on(['PUT', 'DELETE'], '/:project/references/:kind/:target', async c => {
  const key = refKey(c)
  if (!key) return c.json({ code: 'invalid-project-reference' }, 400)
  const id = c.req.param('project')
  const add = c.req.method === 'PUT'
  if (add && isProjectAttachmentKind(key.kind)) return c.json({ code: 'invalid-project-reference' }, 400)
  if (isPrivateProjectReference(key.kind)) {
    // Gate before looking for the project, target, or association. A locked
    // caller sees one response for existing, missing, and duplicate links.
    return guardedPrivate(c, (db, owner, op) => db.transaction(() => {
      if (!readProject(db, id)) return notFound(c)
      if (add && !readPrivateTarget(db, owner, op, key)) return targetUnavailable(c)
      op.assertCurrent()
      setReference(db, id, key, add)
      return c.body(null, 204)
    })())
  }
  const db = metadataDb()
  if (!readProject(db, id)) return notFound(c)
  const target = add ? readPublicTarget(db, key) : null
  if (add && (!target || (target.notePath && !await notePresent(target.notePath, c.req.raw.signal)))) return targetUnavailable(c)
  return db.transaction(() => {
    if (!readProject(db, id)) return notFound(c)
    if (add) {
      const current = readPublicTarget(db, key)
      if (!current || current.notePath !== target?.notePath) return targetUnavailable(c)
    }
    setReference(db, id, key, add)
    return c.body(null, 204)
  })()
})

export default routes
