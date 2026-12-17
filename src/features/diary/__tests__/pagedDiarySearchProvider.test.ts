import { describe, expect, it, vi } from 'vitest'
import type { SearchResult } from '../../../lib/searchResults'
import { createPagedDiarySearchProvider } from '../pagedDiarySearchProvider'

type Item = { id: string; title: string; match: 'title' | 'description' }

function mapper(item: Item, query: string): SearchResult {
  return { id: item.id, type: 'diary-event', title: item.title, score: item.match === 'title' ? 2 : 1, payload: { query, match: item.match } }
}

describe('paged private Diary search providers', () => {
  it('returns one bounded page at a time and preserves title-first cursor order', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: 'title-hit', title: 'title hit', match: 'title' }], nextCursor: 'title-page' })
      .mockResolvedValueOnce({
        items: Array.from({ length: 19 }, (_, index) => ({ id: `description-${index}`, title: 'description hit', match: 'description' as const })),
        nextCursor: 'description-page',
      })
    const provider = createPagedDiarySearchProvider<Item>('events', '事件', request, mapper)

    const section = await provider('  phrase  ')
    expect(section.results).toHaveLength(1)
    expect(section.results[0]?.id).toBe('title-hit')
    expect(section.hasMore).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)

    const secondPage = await provider.loadMore!('phrase')
    expect(secondPage?.results).toHaveLength(19)
    expect(secondPage?.results[0]?.id).toBe('description-0')
    expect(secondPage?.hasMore).toBe(true)

    request.mockResolvedValueOnce({ items: [{ id: 'description-20', title: 'another description hit', match: 'description' }], nextCursor: null })
    const more = await provider.loadMore!('phrase')
    expect(more?.results.map(result => result.id)).toEqual(['description-20'])
    expect(more?.hasMore).toBe(false)
    expect(request.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ['phrase', null],
      ['phrase', 'title-page'],
      ['phrase', 'description-page'],
    ])
  })

  it('automatically continues an empty server page and stops at the first matches', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ items: [], nextCursor: 'after-1000' })
      .mockResolvedValueOnce({
        items: [{ id: 'later', title: 'After the first thousand', match: 'title' }],
        nextCursor: 'after-hit',
      })
    const provider = createPagedDiarySearchProvider<Item>('events', '事件', request, mapper)
    expect(await provider(' phrase ')).toMatchObject({
      results: [{ id: 'later', payload: { query: 'phrase', match: 'title' } }], hasMore: true,
    })
    expect(request.mock.calls.map(call => call[1])).toEqual([null, 'after-1000'])
    expect(request.mock.calls[1]?.[2]).toBe(request.mock.calls[0]?.[2])
  })

  it('uses at most three pages per continuation and resumes at the next unused cursor', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ items: [], nextCursor: 'first' })
      .mockResolvedValueOnce({ items: [], nextCursor: 'second' })
      .mockResolvedValueOnce({ items: [], nextCursor: 'third' })
      .mockResolvedValueOnce({ items: [], nextCursor: 'fourth' })
      .mockResolvedValueOnce({ items: [], nextCursor: null })
    const provider = createPagedDiarySearchProvider<Item>('tasks', '待办', request, mapper)
    expect(await provider('phrase')).toMatchObject({ results: [], hasMore: true, requiresManualContinuation: true })
    expect(request).toHaveBeenCalledTimes(3)
    expect(await provider.loadMore!('phrase')).toMatchObject({ results: [], hasMore: false })
    expect(request.mock.calls.map(call => call[1])).toEqual([null, 'first', 'second', 'third', 'fourth'])
    expect(await provider.loadMore!('phrase')).toBeNull()
  })

  it('never repeats a cursor in one continuation and exposes a failure for a non-advancing cursor', async () => {
    const request = vi.fn().mockResolvedValue({ items: [], nextCursor: 'same' })
    const provider = createPagedDiarySearchProvider<Item>('events', '事件', request, mapper)
    expect(await provider('phrase')).toMatchObject({ results: [], error: true })
    expect(request.mock.calls.map(call => call[1])).toEqual([null, 'same'])
    expect(await provider.loadMore!('phrase')).toBeNull()
  })

  it('cancels automatic continuation on a new query, even if the old request resolves late', async () => {
    let finishOld!: (page: { items: Item[]; nextCursor: string | null }) => void
    const request = vi.fn()
      .mockResolvedValueOnce({ items: [], nextCursor: 'old-cursor' })
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
      .mockResolvedValueOnce({ items: [{ id: 'new', title: 'Current', match: 'title' }], nextCursor: null })
    const provider = createPagedDiarySearchProvider<Item>('events', '事件', request, mapper)
    const old = provider('old')
    await Promise.resolve()
    expect(request.mock.calls[1]?.[1]).toBe('old-cursor')
    expect(await provider('new')).toMatchObject({ results: [{ id: 'new' }] })
    expect(request.mock.calls[1]?.[2].aborted).toBe(true)
    finishOld({ items: [{ id: 'old', title: 'Stale', match: 'title' }], nextCursor: 'stale-cursor' })
    expect((await old).results).toEqual([])
    expect(await provider.loadMore!('new')).toBeNull()
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('clears a failed continuation cursor so a retry can start from the latest revision', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: 'result', title: 'Title', match: 'title' }], nextCursor: 'stale' })
      .mockRejectedValueOnce(new Error('search revision changed'))
      .mockResolvedValueOnce({ items: [], nextCursor: null })
    const provider = createPagedDiarySearchProvider<Item>('tasks', '待办', request, mapper)
    await provider('phrase')
    expect(await provider.loadMore!('phrase')).toMatchObject({ error: true, results: [] })
    expect(await provider.loadMore!('phrase')).toBeNull()
    expect(await provider('phrase')).toMatchObject({ hasMore: false })
    expect(request.mock.calls.map(call => call[1])).toEqual([null, 'stale', null])
  })

  it('clears private cursor state and aborts the active request', async () => {
    let resolve!: (value: { items: Item[]; nextCursor: string | null }) => void
    const request = vi.fn((_query: string, _cursor: string | null, signal: AbortSignal) => new Promise<{ items: Item[]; nextCursor: string | null }>(done => {
      resolve = done
      signal.addEventListener('abort', () => done({ items: [], nextCursor: null }), { once: true })
    }))
    const provider = createPagedDiarySearchProvider<Item>('events', '事件', request, mapper)
    const pending = provider('private phrase')
    provider.clear?.()

    expect(request.mock.calls[0]?.[2].aborted).toBe(true)
    expect((await pending).results).toEqual([])
    expect(await provider.loadMore!('private phrase')).toBeNull()
    resolve?.({ items: [], nextCursor: null })
  })
})
