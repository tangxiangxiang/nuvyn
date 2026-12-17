import type { SearchProvider, SearchResult, SearchResultSection } from '../../lib/searchResults'

export interface DiarySearchProviderPage<T> { items: T[]; nextCursor: string | null }
export type DiarySearchPageRequest<T> = (query: string, cursor: string | null, signal: AbortSignal) => Promise<DiarySearchProviderPage<T>>
export type DiarySearchResultMapper<T> = (item: T, query: string) => SearchResult

// Each server page has its own scan budget. Search past empty pages without
// turning a single search (or a click on Search more) into an unbounded scan.
const PAGE_REQUEST_BUDGET = 3

/** Keeps each encrypted Diary provider's cursor, cancellation, and private result lifetime local. */
export function createPagedDiarySearchProvider<T>(
  id: string,
  label: string,
  requestPage: DiarySearchPageRequest<T>,
  mapItem: DiarySearchResultMapper<T>,
): SearchProvider {
  let activeQuery = ''
  let nextCursor: string | null = null
  let controller: AbortController | null = null
  const empty = { id, label, results: [], showLabel: true }

  function clear() {
    controller?.abort()
    controller = null
    activeQuery = ''
    nextCursor = null
  }

  async function request(query: string, cursor: string | null): Promise<SearchResultSection | null> {
    const abort = new AbortController()
    controller = abort
    const isCurrent = () => controller === abort && !abort.signal.aborted
    const visited = new Set<string | null>()
    try {
      for (let attempt = 0; attempt < PAGE_REQUEST_BUDGET; attempt++) {
        visited.add(cursor)
        const page = await requestPage(query, cursor, abort.signal)
        if (!isCurrent()) return null
        if (page.nextCursor !== null && visited.has(page.nextCursor)) {
          throw new Error('Diary search cursor did not advance')
        }
        nextCursor = page.nextCursor
        if (page.items.length || nextCursor === null) {
          return { ...empty, results: page.items.map(item => mapItem(item, query)), hasMore: nextCursor !== null }
        }
        cursor = nextCursor
      }
      return { ...empty, hasMore: true, requiresManualContinuation: true }
    } catch {
      if (!isCurrent()) return null
      // A failed cursor may be stale (e.g. a task revision changed). Retry
      // starts a fresh search instead of replaying a rejected cursor.
      nextCursor = null
      return { ...empty, error: true }
    } finally {
      if (controller === abort) controller = null
    }
  }

  const provider: SearchProvider = async rawQuery => {
    const query = rawQuery.trim()
    clear()
    activeQuery = query
    return query ? await request(query, null) ?? empty : empty
  }

  provider.loadMore = async rawQuery => {
    const query = rawQuery.trim()
    if (!query || query !== activeQuery || nextCursor === null || controller) return null
    return request(query, nextCursor)
  }

  provider.clear = clear
  return provider
}
