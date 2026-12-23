import MiniSearch from 'minisearch'
import type { PostSummary } from './api'
import { authFetchForPath } from './diary-request'
import { isManagedDiaryPath } from '../../shared/diaryProtocol'

/**
 * Client search indexes PostSummary metadata in MiniSearch, then primes Note
 * bodies in the background with bounded concurrency for full-text matches.
 */
export interface SearchDoc {
  id: string
  path: string
  title: string
  tags: string
  summary: string
}

export interface SearchHit {
  path: string
  title: string
  score: number
  match: 'id' | 'title' | 'path' | 'tag' | 'summary' | 'body'
  snippet?: string
  bodyQuery?: string
}

let mini: MiniSearch<SearchDoc> | null = null
interface BodyCacheEntry {
  body: string
  mtime: number
}
let bodyCache: Map<string, BodyCacheEntry> = new Map()
let searchEpoch = 0
let indexGeneration = 0
let indexedPaths = new Set<string>()
let indexedMtimes = new Map<string, number>()
let indexedDocumentIds: Array<{ path: string; title: string; id: string }> = []

const BODY_PRIME_CONCURRENCY = 6

function managedTitle(path: string): string {
  return path.split('/').pop() ?? path
}

/** Capture/invalidate the search lifecycle token at the existing Diary
 * session teardown seam. This is a subordinate cache token, never a second
 * authorization/session owner. */
export function captureSearchEpoch(): number { return searchEpoch }

export function invalidateSearchState(): void {
  searchEpoch += 1
  // Body search is ordinary-Note state.  Managed Diary bodies are never
  // admitted to this cache, but remove any legacy/test residue by
  // classification rather than clearing every Note entry on a Diary lock.
  // The epoch still drops stale provider results; preserving the Note cache
  // keeps the shared search surface behavior unchanged after teardown.
  for (const key of [...bodyCache.keys()]) {
    if (isManagedDiaryPath(key)) bodyCache.delete(key)
  }
}

export function bodyCachePathsForTesting(): string[] {
  return [...bodyCache.keys()]
}

function makeIndex(): MiniSearch<SearchDoc> {
  return new MiniSearch<SearchDoc>({
    fields: ['title', 'path', 'tags', 'summary'],
    storeFields: ['path', 'title', 'tags', 'summary'],
    idField: 'id',
    searchOptions: {
      boost: { title: 3, path: 2.5, tags: 2, summary: 1 },
      prefix: true,
      fuzzy: 0.2,
    },
  })
}

export function buildIndex(posts: PostSummary[]): void {
  const docs: SearchDoc[] = posts.map((p) => ({
    id: p.path,
    path: p.path,
    // Managed Diary contributes structural path/date only. Private title,
    // tags, and summary stay out of MiniSearch even while unlocked.
    title: isManagedDiaryPath(p.path) ? managedTitle(p.path) : p.title,
    tags: isManagedDiaryPath(p.path) ? '' : (p.tags ?? []).join(' '),
    summary: isManagedDiaryPath(p.path) ? '' : (p.summary ?? ''),
  }))
  indexGeneration += 1
  indexedPaths = new Set(docs.map((doc) => doc.path))
  indexedMtimes = new Map(posts.map((post) => [post.path, post.mtime]))
  indexedDocumentIds = posts.flatMap(post => post.documentId && !post.hidden && !isManagedDiaryPath(post.path)
    ? [{ path: post.path, title: post.title, id: post.documentId.toLowerCase() }]
    : [])
  mini = makeIndex()
  mini.addAll(docs)
  for (const key of [...bodyCache.keys()]) {
    const cached = bodyCache.get(key)
    if (isManagedDiaryPath(key) || !indexedPaths.has(key) || cached?.mtime !== indexedMtimes.get(key)) bodyCache.delete(key)
  }
}

/** 重建索引(在 posts 列表变化后调用) */
export function rebuildIndex(posts: PostSummary[]): void {
  buildIndex(posts)
}

/** Whether any ordinary Note body is missing or stale in the current cache. */
export function needsBodyPrime(posts: readonly PostSummary[]): boolean {
  return posts.some((post) => {
    if (isManagedDiaryPath(post.path)) return false
    const cached = bodyCache.get(post.path)
    return !cached || cached.mtime !== post.mtime
  })
}

/** 拉正文并缓存(供 body 搜索用), with bounded concurrency. */
export async function primeBody(posts: PostSummary[]): Promise<boolean> {
  const capturedEpoch = searchEpoch
  const capturedGeneration = indexGeneration
  const stale = posts.filter((post) => {
    if (isManagedDiaryPath(post.path)) return false
    const cached = bodyCache.get(post.path)
    return !cached || cached.mtime !== post.mtime
  })
  if (!stale.length) return true

  let succeeded = true
  let cursor = 0
  const primeOne = async (post: PostSummary): Promise<boolean> => {
    if (capturedEpoch !== searchEpoch || capturedGeneration !== indexGeneration) return false
    try {
      // encodeURI (not encodeURIComponent) — the splat route
      // /api/posts/* expects the path segments to be raw, not %2F
      // encoded. encodeURIComponent converts `/` to `%2F`, which makes
      // the splat path invalid server-side (filePathFor rejects it as
      // a syntax error) and the response is 400. encodeURI leaves
      // the `/` segments alone but still escapes unsafe characters
      // in the kebab segments (the path regex already restricts them
      // to [a-z0-9-] so escaping is a no-op in practice, but we
      // still call it to be defensive against a future loosening of
      // the path syntax). This matches what useEditorTabs.doSave
      // does at useEditorTabs.ts:155.
      const res = await authFetchForPath(post.path, `/api/posts/${encodeURI(post.path)}`)
      if (!res.ok) return false
      const data = (await res.json()) as { content: string }
      if (capturedEpoch !== searchEpoch || capturedGeneration !== indexGeneration || isManagedDiaryPath(post.path)) return false
      if (mini && (!indexedPaths.has(post.path) || indexedMtimes.get(post.path) !== post.mtime)) return false
      // A slower request for an older revision must not overwrite a
      // newer body that finished first.
      const current = bodyCache.get(post.path)
      if (!current || current.mtime <= post.mtime) {
        bodyCache.set(post.path, { body: data.content ?? '', mtime: post.mtime })
      }
      return true
    } catch {
      return false
    }
  }

  const worker = async (): Promise<void> => {
    while (capturedEpoch === searchEpoch && capturedGeneration === indexGeneration) {
      const post = stale[cursor++]
      if (!post) return
      if (!await primeOne(post)) succeeded = false
    }
  }
  const workerCount = Math.min(BODY_PRIME_CONCURRENCY, stale.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return succeeded && capturedEpoch === searchEpoch && capturedGeneration === indexGeneration
}

function snippetText(body: string): string {
  return body
    .replace(/^```[^\n]*\r?\n?/gm, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/`+/g, '')
    .replace(/[*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Return a compact plain-text excerpt around the exact query when available. */
function snippet(body: string, q: string): string {
  const text = snippetText(body)
  if (!text) return ''

  const normalizedQuery = q.trim().replace(/\s+/g, ' ')
  if (!normalizedQuery) return text.slice(0, 56)

  const lowerText = text.toLocaleLowerCase()
  const lowerQuery = normalizedQuery.toLocaleLowerCase()
  let matchStart = lowerText.indexOf(lowerQuery)
  let matchLength = normalizedQuery.length

  // MiniSearch can return a fuzzy summary match. Use an exact query token to
  // find useful context when the whole query is not present; the renderer
  // independently avoids highlighting this non-exact fallback.
  if (matchStart < 0) {
    for (const token of normalizedQuery.split(' ').filter(Boolean)) {
      const tokenStart = lowerText.indexOf(token.toLocaleLowerCase())
      if (tokenStart >= 0 && (matchStart < 0 || tokenStart < matchStart)) {
        matchStart = tokenStart
        matchLength = token.length
      }
    }
  }

  if (matchStart < 0) {
    const end = Math.min(text.length, 56)
    return text.slice(0, end)
  }

  const start = Math.max(0, matchStart - 18)
  const end = Math.min(text.length, matchStart + matchLength + 18)
  return text.slice(start, end)
}

export function search(query: string, limit = 12, includePath: (path: string) => boolean = () => true): SearchHit[] {
  if (!mini || !query.trim()) return []
  const q = query.trim()
  const needle = q.toLowerCase()
  const exactIds: SearchHit[] = []
  const partialIds: SearchHit[] = []
  for (const { id, path, title } of indexedDocumentIds) {
    if (!includePath(path)) continue
    if (id === needle) exactIds.push({ path, title, match: 'id', score: 2 })
    else if (id.includes(needle)) partialIds.push({ path, title, match: 'id', score: 1 })
  }
  if (exactIds.length >= limit) return exactIds.slice(0, limit)
  const seen = new Set(exactIds.map(hit => hit.path))
  // MiniSearch fuzzy matching is useful for ordinary Notes, but it can make
  // an unrelated query hit a managed Diary basename.  Managed entries may
  // only match the structural path/date projection that we intentionally
  // indexed; never let fuzzy scoring turn that projection into a broad
  // private-metadata side channel.
  const titleHits = mini.search(q).filter((h) => {
    if (!includePath(String(h.path ?? '')) || seen.has(String(h.path ?? ''))) return false
    if (!isManagedDiaryPath(String(h.path ?? ''))) return true
    const path = String(h.path ?? '').toLowerCase()
    const title = String(h.title ?? '').toLowerCase()
    return path.includes(needle) || title.includes(needle)
  })
  const hits = [...exactIds]
  // An exact human-readable title still wins over a coincidental short ID fragment.
  if (partialIds.length) {
    for (const hit of titleHits) {
      const title = String(hit.title ?? '')
      if (title.toLowerCase() !== needle || hits.length >= limit) continue
      const path = String(hit.path ?? '')
      seen.add(path)
      hits.push({ path, title, score: hit.score, match: 'title' })
    }
    for (const hit of partialIds) {
      if (hits.length >= limit) break
      if (seen.has(hit.path)) continue
      seen.add(hit.path)
      hits.push(hit)
    }
  }
  for (const h of titleHits) {
    if (hits.length >= limit) break
    if (seen.has(String(h.path ?? ''))) continue
    const title = String(h.title ?? '')
    const path = String(h.path ?? '')
    const tags = String(h.tags ?? '')
    const summary = String(h.summary ?? '')
    const matchedFields = new Set(Object.values(h.match).flat())
    const match: SearchHit['match'] = matchedFields.has('title') ? 'title'
      : matchedFields.has('path') ? 'path'
      : matchedFields.has('tags') ? 'tag'
      : matchedFields.has('summary') ? 'summary'
      : title.toLowerCase().includes(needle) ? 'title'
      : path.toLowerCase().includes(needle) ? 'path'
      : tags.toLowerCase().includes(needle) ? 'tag'
      : 'summary'
    seen.add(path)
    hits.push({ path, title, score: h.score, match, ...(match === 'summary' && summary ? { snippet: snippet(summary, q) } : {}) })
  }

  // 正文补充:在 title 没吃饱时去 body 找
  if (hits.length < limit) {
    for (const [path, cached] of bodyCache) {
      if (!includePath(path) || isManagedDiaryPath(path)) continue
      if (!indexedPaths.has(path) || indexedMtimes.get(path) !== cached.mtime) continue
      if (seen.has(path)) continue
      const body = cached.body
      if (body.toLowerCase().includes(q.toLowerCase())) {
        hits.push({ path, title: mini.getStoredFields(path)?.title as string || path, score: 0.1, match: 'body', snippet: snippet(body, q), bodyQuery: q })
        seen.add(path)
        if (hits.length >= limit) break
      }
    }
  }
  return hits
}

/** 释放全部(用于测试 / 热重载场景) */
export function dispose(): void {
  searchEpoch += 1
  indexGeneration += 1
  mini = null
  indexedPaths.clear()
  indexedMtimes.clear()
  indexedDocumentIds = []
  bodyCache.clear()
}
