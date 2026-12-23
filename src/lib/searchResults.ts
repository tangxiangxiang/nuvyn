import type { PostSummary } from './api'
import type { DocumentSearchSource } from './documentSearchSource'
import { buildIndex, captureSearchEpoch, invalidateSearchState, needsBodyPrime, primeBody, rebuildIndex, search, type SearchHit } from './search'
import { isManagedDiaryPath } from '../../shared/diaryProtocol'

export type SearchResultType = 'file' | 'heading' | 'tag' | 'alias' | 'command' | 'ai' | 'recent-file' | 'board' | 'diary-day' | 'diary-event' | 'diary-task'
export interface SearchResult<T = unknown> { id: string; type: SearchResultType; title: string; subtitle?: string; icon?: string; score: number; payload: T }
export interface SearchResultSection { id: string; label: string; results: SearchResult[]; error?: boolean; showLabel?: boolean; hasMore?: boolean; requiresManualContinuation?: boolean }
export type SearchProvider = ((query: string) => SearchResultSection | Promise<SearchResultSection>) & {
  subscribe?: (listener: () => void) => () => void
  loadMore?: (query: string) => Promise<SearchResultSection | null>
  clear?: () => void
}
export type LatestSearchRunner = ((query: string) => Promise<void>) & { cancel: () => void }
export interface DocumentSearchPayload { path: string; documentId?: string; match: SearchHit['match']; snippet?: string; bodyQuery?: string }

function postsSignature(posts: readonly PostSummary[]): string {
  return posts.map((post) => `${post.path}\0${isManagedDiaryPath(post.path) ? '' : post.title}\0${post.mtime}\0${isManagedDiaryPath(post.path) ? '' : (post.documentId ?? '')}\0${isManagedDiaryPath(post.path) ? '' : (post.summary ?? '')}\0${isManagedDiaryPath(post.path) ? '' : post.tags.join(',')}`).join('\u0001')
}

type DocumentPostsInput =
  | (() => readonly PostSummary[] | Promise<readonly PostSummary[]>)
  | Pick<DocumentSearchSource, 'ensureLoaded' | 'getSnapshot'>

async function resolvePosts(input: DocumentPostsInput): Promise<PostSummary[]> {
  if (typeof input === 'function') return [...await input()]
  await input.ensureLoaded()
  return [...input.getSnapshot()]
}

type DocumentSearchProvider = SearchProvider & ((query: string, limit?: number, include?: (post: PostSummary) => boolean) => Promise<SearchResultSection>)

export function createDocumentSearchProvider(input: DocumentPostsInput): DocumentSearchProvider {
  let indexed = false
  let signature = ''
  let priming: Promise<boolean> | null = null
  let retryAfter = 0
  const listeners = new Set<() => void>()

  const provider: DocumentSearchProvider = async (query: string, limit: number = 12, include?: (post: PostSummary) => boolean) => {
    if (!query.trim()) return { id: 'files', label: 'Files', results: [] }

    const requestEpoch = captureSearchEpoch()
    const posts = (await resolvePosts(input)).filter(post => !post.hidden)
    const nextSignature = postsSignature(posts)
    if (!indexed) {
      buildIndex(posts)
      indexed = true
      signature = nextSignature
    } else if (signature !== nextSignature) {
      rebuildIndex(posts)
      signature = nextSignature
      priming = null
      retryAfter = 0
    }

    if (requestEpoch !== captureSearchEpoch()) {
      return { id: 'files', label: 'Files', results: [] }
    }

    // Return metadata hits immediately. Body requests are started in the
    // background and bounded inside primeBody; completion notifies the
    // palette so it can merge body-only hits into the current query.
    if (!priming && Date.now() >= retryAfter && needsBodyPrime(posts)) {
      const attemptSignature = nextSignature
      const attempt = primeBody(posts)
      priming = attempt
      const finish = (succeeded: boolean) => {
        if (priming !== attempt || signature !== attemptSignature) return
        priming = null
        retryAfter = succeeded ? 0 : Date.now() + 1500
        for (const listener of listeners) listener()
      }
      void attempt.then(finish, () => finish(false))
    }

    const indexedPosts = new Map(posts.map(post => [post.path, post]))
    const results = search(query, limit, include ? path => {
      const post = indexedPosts.get(path)
      return !!post && include(post)
    } : undefined).map<SearchResult<DocumentSearchPayload>>((hit) => {
      const documentId = !isManagedDiaryPath(hit.path)
        ? indexedPosts.get(hit.path)?.documentId
        : undefined
      return {
        id: `file:${hit.path}`, type: 'file', title: hit.title, subtitle: hit.path, score: hit.score,
        payload: {
          path: hit.path,
          ...(documentId ? { documentId } : {}),
          match: hit.match,
          snippet: hit.snippet,
          ...(hit.bodyQuery ? { bodyQuery: hit.bodyQuery } : {}),
        },
      }
    })
    return { id: 'files', label: 'Files', results }
  }

  provider.subscribe = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return provider
}

export async function searchEverywhere(
  query: string,
  providers: SearchProvider[],
  onProgress?: (sections: SearchResultSection[]) => void,
): Promise<SearchResultSection[]> {
  if (!query.trim()) return []
  const results: Array<SearchResultSection | undefined> = new Array(providers.length)
  const visible = () => results.filter((section): section is SearchResultSection => section !== undefined)
  await Promise.all(providers.map(async (provider, index) => {
    // Independent providers publish as they settle, but keep provider order.
    let section: SearchResultSection
    try {
      section = await provider(query)
    } catch {
      return
    }
    if (!section.results.length && !section.error && !section.hasMore) return
    results[index] = section
    onProgress?.(visible())
  }))
  return visible()
}

export function createLatestSearchRunner(
  getProviders: () => SearchProvider[],
  apply: (sections: SearchResultSection[]) => void,
): LatestSearchRunner {
  let version = 0
  const run = async (query: string): Promise<void> => {
    const requestVersion = ++version
    const requestEpoch = captureSearchEpoch()
    const applyIfCurrent = (sections: SearchResultSection[]) => {
      if (requestVersion === version && requestEpoch === captureSearchEpoch()) apply(sections)
    }
    const sections = await searchEverywhere(query, getProviders(), applyIfCurrent)
    if (!sections.length) applyIfCurrent([])
  }
  return Object.assign(run, { cancel: () => { version += 1 } })
}

/** Public teardown seam used by VaultView/session coordination. */
export function invalidateDocumentSearchState(): void {
  invalidateSearchState()
}
