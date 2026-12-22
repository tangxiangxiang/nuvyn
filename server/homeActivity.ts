import { Temporal } from '@js-temporal/polyfill'
import { createHash } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { emptyHomeActivityCounts, homeActivityKinds, type HomeActivityItem } from '../shared/homeActivity.js'
import { isInboxDraftPath } from '../shared/historyPolicy.js'
import { diaryToday } from './diaryDate.js'
import { readExistingNuvynVaultId, log, isCanonicalNuvynVersion } from './history/git.js'
import { hasOwnGitDir } from './history/repo.js'
import { isIntegrityNotePath } from './knowledgeIntegrity.js'
import { pendingNoteImportFence } from './noteImportJournalRead.js'

export const HOME_ACTIVITY_DETAIL_LIMIT = 50
export const HOME_ACTIVITY_READ_LIMIT = 10000
export class HomeActivityLimit extends Error {}
export class HomeActivityChanged extends Error {}
export const activityStart = (date: string, zone: string) => Temporal.PlainDate.from(date).toZonedDateTime(zone).epochMilliseconds
export const activityEnd = (date: string, zone: string) => Temporal.PlainDate.from(date).add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds

type Note = { id: string; title: string; path: string; createdAt: number }
type NoteRevision = { commitSha: string; path: string; id: string | null }
export type ActivityRow = { date: string; item: HomeActivityItem }

export async function readNoteHomeActivity(db: Database, root: string, start: string, end: string, zone: string, now: number, detail: boolean, signal?: AbortSignal): Promise<ActivityRow[]> {
  if (!db.prepare('SELECT 1 FROM documents LIMIT 1').get()) return []
  // Read-only: never initialize a Vault or read an enclosing repository.
  if (!await hasOwnGitDir(root)) return []
  const vaultId = await readExistingNuvynVaultId(root)
  if (!vaultId) return []
  const from = activityStart(start, zone)
  const to = Math.min(activityEnd(end, zone), now + 1)
  if (to <= from) return []
  const commits = await log(root, { limit: HOME_ACTIVITY_READ_LIMIT + 1, activityRange: { from, to }, signal })
  if (commits.length > HOME_ACTIVITY_READ_LIMIT) throw new HomeActivityLimit()
  const eligible = commits.filter(commit => {
    const at = Date.parse(commit.date)
    return at >= from && at < to && isCanonicalNuvynVersion(commit.body, vaultId)
  })
  if (!eligible.length) return []
  const fenced = pendingNoteImportFence(db)
  const notes = (db.prepare('SELECT id, title, path, created_at AS createdAt FROM documents').all() as Note[]).filter(note =>
    isIntegrityNotePath(note.path) && !isInboxDraftPath(note.path) && !fenced(note.path))
  if (!notes.length) return []
  const byId = new Map(notes.map(note => [note.id, note]))
  const byPath = new Map(notes.map(note => [note.path + '.md', note]))
  // Captured identity takes precedence over a path that might now belong to
  // a different Note. Legacy versions retain the existing path-based history.
  const revisions = db.prepare(`SELECT r.commit_sha AS commitSha, r.path_at_revision AS path, r.document_id AS id
    FROM history_metadata_revisions r JOIN history_metadata_operations o ON o.operation_id = r.operation_id
    WHERE r.vault_id = ? AND o.kind = 'capture' AND o.state = 'committed'
      AND r.commit_sha IN (SELECT value FROM json_each(?))`)
    .all(vaultId, JSON.stringify(eligible.map(c => c.sha))) as NoteRevision[]
  const byRevision = new Map(revisions.map(r => [r.commitSha + ':' + r.path, r]))
  const result: ActivityRow[] = []
  for (const commit of eligible) {
    signal?.throwIfAborted()
    const at = Date.parse(commit.date)
    const seen = new Set<string>()
    const items: Extract<HomeActivityItem, { kind: 'note' }>['notes'] = []
    for (const path of commit.files) {
      if (!path.endsWith('.md') || !isIntegrityNotePath(path.slice(0, -3)) || isInboxDraftPath(path)) continue
      const revision = byRevision.get(commit.sha + ':' + path)
      const note = revision?.id ? byId.get(revision.id) : byPath.get(path)
      if (!note || (!revision?.id && note.createdAt > at) || seen.has(note.id)) continue
      seen.add(note.id)
      if (detail) items.push({ id: note.id, title: note.title, historicalPath: path.slice(0, -3) })
    }
    if (seen.size) result.push({ date: diaryToday(zone, at), item: { kind: 'note', id: commit.sha, at,
      summary: detail ? commit.subject : '', parentId: commit.parents[0] ?? null, notes: items } })
  }
  return result
}

export function* readBoardHomeActivity(db: Database, start: string, end: string, zone: string, now: number, detail: boolean): Iterable<ActivityRow> {
  const rows = db.prepare(`SELECT id, created_at AS at, ${detail ? 'title' : "'' AS title"} FROM boards
    WHERE deleted_at IS NULL AND created_at >= ? AND created_at < ? ORDER BY created_at, id`)
    .iterate(activityStart(start, zone), Math.min(activityEnd(end, zone), now + 1)) as Iterable<{ id: string; at: number; title: string }>
  for (const row of rows) yield { date: diaryToday(zone, row.at), item: { kind: 'board', ...row } }
}

export function dailyActivityPage(items: HomeActivityItem[], cursor: string | undefined) {
  if (items.length > HOME_ACTIVITY_READ_LIMIT) throw new HomeActivityLimit()
  items.sort((a, b) => homeActivityKinds.indexOf(a.kind) - homeActivityKinds.indexOf(b.kind) || b.at - a.at || a.id.localeCompare(b.id) || (a.kind === 'task' && b.kind === 'task' ? (a.occurrenceDate ?? '').localeCompare(b.occurrenceDate ?? '') : 0))
  const counts = emptyHomeActivityCounts()
  for (const item of items) counts[item.kind]++
  const key = createHash('sha256').update(JSON.stringify(items)).digest('hex')
  let offset = 0
  if (cursor) {
    const match = /^([0-9a-f]{64}):([1-9][0-9]{0,4})$/.exec(cursor)
    if (!match || match[1] !== key || Number(match[2]) >= items.length) throw new HomeActivityChanged()
    offset = Number(match[2])
  }
  const next = offset + HOME_ACTIVITY_DETAIL_LIMIT
  return { counts, items: items.slice(offset, next), cursor: next < items.length ? key + ':' + next : null }
}
