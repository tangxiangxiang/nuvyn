import type { Database } from 'better-sqlite3'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { civilDate } from '../shared/diaryLife.js'
import type { DiaryBodyOperation } from './diaryAccess/service.js'

export type DiarySearchScope = 'days' | 'events' | 'tasks'
export type DiarySearchPhase = 'exact-id' | 'date' | 'exact-title' | 'partial-id' | 'title' | 'description'
const SEARCH_SCAN_LIMIT = 1000
const SEARCH_BATCH_SIZE = 100
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export type DiarySearchEntityKind = 'one-off' | 'series'

export interface DiarySearchCursor {
  v: 2
  owner: number
  scope: DiarySearchScope
  queryHash: string
  phase: DiarySearchPhase
  afterId: string | null
  afterKind?: DiarySearchEntityKind | null
  revision?: number
}

export class DiarySearchCursorError extends Error {}

function cursorSecret(db: Database): Buffer {
  const row = db.prepare('SELECT secret FROM diary_task_list_cursor_key WHERE id = 1').get() as { secret: Buffer } | undefined
  if (!row || !Buffer.isBuffer(row.secret) || row.secret.length !== 32) {
    throw new Error('Diary search cursor signing key is unavailable')
  }
  return row.secret
}

function queryHash(query: string): string {
  return createHash('sha256').update(query.trim().toLowerCase()).digest('hex')
}

export function encodeDiarySearchCursor(
  db: Database,
  payload: Omit<DiarySearchCursor, 'queryHash'> & { query: string },
): string {
  const { query, ...cursor } = payload
  const encoded = Buffer.from(JSON.stringify({ ...cursor, queryHash: queryHash(query) })).toString('base64url')
  const signature = createHmac('sha256', cursorSecret(db)).update(encoded).digest('base64url')
  return `${encoded}.${signature}`
}

export function decodeDiarySearchCursor(
  db: Database,
  cursor: string,
  expected: { owner: number; scope: DiarySearchScope; query: string },
): DiarySearchCursor {
  if (!cursor || cursor.length > 1024) throw new DiarySearchCursorError()
  const parts = cursor.split('.')
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[1]!)) {
    throw new DiarySearchCursorError()
  }
  const encoded = parts[0]!
  const bytes = Buffer.from(encoded, 'base64url')
  const supplied = Buffer.from(parts[1]!, 'base64url')
  if (bytes.toString('base64url') !== encoded || supplied.toString('base64url') !== parts[1]!
    || supplied.length !== 32) throw new DiarySearchCursorError()
  const signature = createHmac('sha256', cursorSecret(db)).update(encoded).digest()
  if (!timingSafeEqual(supplied, signature)) throw new DiarySearchCursorError()

  let value: unknown
  try { value = JSON.parse(bytes.toString('utf8')) } catch { throw new DiarySearchCursorError() }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DiarySearchCursorError()
  const payload = value as Record<string, unknown>
  const keys = Object.keys(payload).sort()
  const expectedKeys = (expected.scope !== 'tasks'
    ? ['afterId', 'owner', 'phase', 'queryHash', 'scope', 'v']
    : ['afterId', 'afterKind', 'owner', 'phase', 'queryHash', 'revision', 'scope', 'v']).sort()
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])
    || payload.v !== 2 || payload.owner !== expected.owner || payload.scope !== expected.scope
    || payload.queryHash !== queryHash(expected.query)
    || !(typeof payload.phase === 'string' && diarySearchPhases(expected.scope, expected.query.trim().toLowerCase()).includes(payload.phase as DiarySearchPhase))
    || !(payload.afterId === null || (typeof payload.afterId === 'string'
      && (expected.scope === 'days' ? civilDate(payload.afterId) : UUID.test(payload.afterId))))) {
    throw new DiarySearchCursorError()
  }
  if (expected.scope === 'tasks' && (!(payload.afterKind === null || payload.afterKind === 'one-off' || payload.afterKind === 'series')
    || (payload.afterId === null) !== (payload.afterKind === null)
    || !Number.isSafeInteger(payload.revision) || (payload.revision as number) < 0)) throw new DiarySearchCursorError()
  return payload as unknown as DiarySearchCursor
}

function diarySearchPhases(scope: DiarySearchScope, needle: string): DiarySearchPhase[] {
  const exactId = UUID.test(needle)
  // A civil-date-shaped string cannot be a substring of a UUID: its first
  // two separators are only two characters apart.
  const partialId = /^[a-f0-9-]{1,35}$/.test(needle) && !/^\d{4}-\d{2}-\d{2}$/.test(needle)
  if (scope === 'days') return [
    ...(exactId ? ['exact-id'] as const : []),
    ...(civilDate(needle) ? ['date'] as const : []),
    ...(partialId ? ['partial-id'] as const : []),
    'description',
  ]
  return [
    ...(exactId ? ['exact-id'] as const : []),
    'exact-title',
    ...(partialId ? ['partial-id'] as const : []),
    'title', 'description',
  ]
}

export function diaryRecordSearchMatch(id: string, titles: readonly string[], description: string, needle: string): DiarySearchPhase | null {
  if (id === needle) return 'exact-id'
  const folded = titles.map(title => title.toLowerCase())
  if (folded.includes(needle)) return 'exact-title'
  if (id.includes(needle)) return 'partial-id'
  if (folded.some(title => title.includes(needle))) return 'title'
  return description.toLowerCase().includes(needle) ? 'description' : null
}

type SearchRow = { id: string; kind?: DiarySearchEntityKind }
type SearchPosition = { phase: DiarySearchPhase; afterId: string | null; afterKind: DiarySearchEntityKind | null }

export async function searchDiaryByPriority<Row extends SearchRow, Item>(options: {
  db: Database
  owner: number
  scope: DiarySearchScope
  query: string
  limit: number
  cursor: string | null
  operation: DiaryBodyOperation
  signal?: AbortSignal
  revision?: number
  checkRevision?: (revision: number | undefined) => void
  readBatch: (position: SearchPosition, count: number, needle: string) => Row[]
  classify: (row: Row, needle: string) => { phase: DiarySearchPhase; item: () => Item } | null
}): Promise<{ items: Item[]; nextCursor: string | null }> {
  const { db, owner, scope, query, limit, cursor, operation, signal, revision, checkRevision, readBatch, classify } = options
  const empty = { items: [], nextCursor: null }
  operation.assertCurrent()
  const needle = query.trim().toLowerCase()
  if (signal?.aborted || !needle) return empty
  const phases = diarySearchPhases(scope, needle)
  const decoded = cursor === null ? null : decodeDiarySearchCursor(db, cursor, { owner, scope, query })
  if (decoded) checkRevision?.(decoded.revision)
  let phaseIndex = decoded ? phases.indexOf(decoded.phase) : 0
  let afterId = decoded?.afterId ?? null
  let afterKind = decoded?.afterKind ?? null
  let scanned = 0
  const items: Item[] = []
  // Only ranks, never plaintext or snippets. Bound by the request's scan
  // budget and discarded on return, cancellation, or loss of authorization.
  const ranks = new Map<string, DiarySearchPhase | null>()
  while (phaseIndex < phases.length && scanned < SEARCH_SCAN_LIMIT && items.length < limit) {
    const phase = phases[phaseIndex]!
    const count = Math.min(SEARCH_BATCH_SIZE, SEARCH_SCAN_LIMIT - scanned)
    const rows = readBatch({ phase, afterId, afterKind }, count, needle)
    let consumed = 0
    for (const row of rows) {
      operation.assertCurrent()
      if (signal?.aborted) return empty
      afterId = row.id
      afterKind = row.kind ?? null
      scanned += 1
      consumed += 1
      const key = row.kind ? `${row.kind}:${row.id}` : row.id
      if (!ranks.has(key) || ranks.get(key) === phase) {
        // Partial ID tiers do not decrypt unrelated rows. Keep visiting bounded
        // keyset batches instead of an unbounded SQL substring scan.
        if (scope === 'days' || phase !== 'partial-id' || row.id.includes(needle)) {
          const match = classify(row, needle)
          ranks.set(key, match?.phase ?? null)
          if (match?.phase === phase) items.push(match.item())
        }
      }
      if (items.length >= limit) break
    }
    if (consumed === rows.length && rows.length < count) {
      phaseIndex += 1
      afterId = null
      afterKind = null
    }
    if (rows.length) await new Promise<void>(resolve => setImmediate(resolve))
    operation.assertCurrent()
    if (signal?.aborted) return empty
    checkRevision?.(revision)
  }
  const phase = phases[phaseIndex]
  const nextCursor = phase === undefined ? null : encodeDiarySearchCursor(db, {
    v: 2, owner, scope, query, phase, afterId,
    ...(scope === 'tasks' ? { afterKind, revision } : {}),
  })
  return { items, nextCursor }
}

export function diarySearchSnippet(text: string, query: string): string {
  const normalizedText = text.replace(/\s+/g, ' ').trim()
  const normalizedQuery = query.trim()
  const startAt = normalizedText.toLowerCase().indexOf(normalizedQuery.toLowerCase())
  if (startAt < 0) return ''
  const contextBefore = Math.min(56, Math.max(0, 160 - normalizedQuery.length))
  const start = Math.max(0, startAt - contextBefore)
  const end = Math.min(normalizedText.length, Math.max(start + 160, startAt + normalizedQuery.length))
  return `${start > 0 ? '…' : ''}${normalizedText.slice(start, end)}${end < normalizedText.length ? '…' : ''}`
}
