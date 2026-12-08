import { isReadonly, watch } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { BoardMaterial } from '../../../../shared/boardMaterialProtocol'
import type { BoardMetadata } from '../../../../shared/boardProtocol'
import { createBoardMaterialSource } from '../materialSource'
import { createBoardMetadataSource } from '../metadataSource'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

const board = (id: string, lastOpenedAt: number | null = null): BoardMetadata => ({
  id, title: id, createdAt: 1, updatedAt: 5, lastOpenedAt, folderId: null, thumbnailAssetId: null,
})
const material = (id: string, archived = false): BoardMaterial => ({
  id, name: id, kind: 'svg', svg: '', createdAt: 1, updatedAt: 5, archived,
})

describe('Board snapshot source public contracts', () => {
  it('invokes metadata fetch synchronously, shares the in-flight promise and uses the descending ID tie-break', async () => {
    const next = deferred<readonly BoardMetadata[]>()
    const fetch = vi.fn(() => next.promise)
    const source = createBoardMetadataSource(fetch)
    expect(source.getSnapshot()).toEqual([])
    expect(isReadonly(source.snapshot)).toBe(true)

    const loading = source.ensureLoaded()
    expect(fetch).toHaveBeenCalledOnce()
    expect(source.refresh()).toBe(loading)
    expect(source.ensureLoaded()).toBe(loading)
    const createdFallback = Object.assign(board('created-fallback'), { createdAt: 4, updatedAt: undefined })
    next.resolve([board('a'), board('b'), board('old-opened', 2), createdFallback])
    await loading
    expect(source.getSnapshot().map((value) => value.id)).toEqual(['b', 'a', 'created-fallback', 'old-opened'])

    source.upsert({ ...board('a', 15), title: 'renamed' })
    expect(source.getSnapshot().map((value) => value.title)).toEqual(['renamed', 'b', 'created-fallback', 'old-opened'])
    source.remove('b')
    source.remove('not-present')
    await source.ensureLoaded()
    expect(source.getSnapshot().map((value) => value.id)).toEqual(['a', 'created-fallback', 'old-opened'])
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('publishes both material lists together, deduplicates refresh and retries after either list fails', async () => {
    const oldActive = deferred<readonly BoardMaterial[]>()
    const oldArchived = deferred<readonly BoardMaterial[]>()
    const active = deferred<readonly BoardMaterial[]>()
    const archived = deferred<readonly BoardMaterial[]>()
    const fetch = vi.fn<(archived: boolean) => Promise<readonly BoardMaterial[]>>()
      .mockReturnValueOnce(oldActive.promise).mockReturnValueOnce(oldArchived.promise)
      .mockReturnValueOnce(active.promise).mockReturnValueOnce(archived.promise)
    const source = createBoardMaterialSource(fetch)
    const first = source.ensureLoaded()
    expect(fetch.mock.calls).toEqual([[false], [true]])
    expect(source.refresh()).toBe(first)
    const failure = new Error('archived unavailable')
    const rejected = expect(first).rejects.toBe(failure)
    oldArchived.reject(failure)
    await rejected
    oldActive.resolve([material('not-published')])

    const retry = source.refresh()
    expect(fetch.mock.calls).toEqual([[false], [true], [false], [true]])
    expect(source.ensureLoaded()).toBe(retry)
    active.resolve([material('a')])
    await Promise.resolve()
    expect(source.getSnapshot()).toEqual([])
    archived.resolve([material('b', true)])
    await retry
    expect(source.getSnapshot()).toEqual([material('b', true), material('a')])
    expect(isReadonly(source.snapshot)).toBe(true)
  })

  it('preserves the old metadata rejection without clearing a new session’s pending promise', async () => {
    const previous = deferred<readonly BoardMetadata[]>()
    const current = deferred<readonly BoardMetadata[]>()
    const fetch = vi.fn().mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise)
    const source = createBoardMetadataSource(fetch)
    const isolated = createBoardMetadataSource(async () => [board('independent')])
    const old = source.ensureLoaded()
    source.invalidate()
    source.invalidate()
    const fresh = source.ensureLoaded()
    const failure = new Error('old request failed')
    const rejected = expect(old).rejects.toBe(failure)
    previous.reject(failure)
    await rejected
    expect(source.ensureLoaded()).toBe(fresh)
    await isolated.ensureLoaded()
    expect(source.getSnapshot()).toEqual([])
    current.resolve([board('current')])
    await fresh
    expect(source.getSnapshot()).toEqual([board('current')])
    expect(isolated.getSnapshot()).toEqual([board('independent')])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('rejects stale material publication after explicit invalidation while preserving its promise', async () => {
    const previous = deferred<readonly BoardMaterial[]>()
    const current = deferred<readonly BoardMaterial[]>()
    const fetch = vi.fn()
      .mockReturnValueOnce(previous.promise).mockResolvedValueOnce([])
      .mockReturnValueOnce(current.promise).mockResolvedValueOnce([])
    const source = createBoardMaterialSource(fetch)
    const old = source.ensureLoaded()
    source.upsert(material('cached'))
    source.invalidate()
    expect(source.getSnapshot()).toEqual([])
    const fresh = source.ensureLoaded()
    previous.resolve([material('old-session')])
    await expect(old).resolves.toBeUndefined()
    expect(source.ensureLoaded()).toBe(fresh)
    expect(source.getSnapshot()).toEqual([])
    current.resolve([material('current')])
    await fresh
    expect(source.getSnapshot()).toEqual([material('current')])
    expect(fetch.mock.calls).toEqual([[false], [true], [false], [true]])
  })

  it('characterizes existing full-load replacement after local mutations in the same generation', async () => {
    const boards = deferred<readonly BoardMetadata[]>()
    const materials = deferred<readonly BoardMaterial[]>()
    const inputs = [
      { source: createBoardMetadataSource(() => boards.promise), item: board('local'), settle: () => boards.resolve([]) },
      { source: createBoardMaterialSource((archived) => archived ? Promise.resolve([]) : materials.promise), item: material('local'), settle: () => materials.resolve([]) },
    ] as const
    const first = inputs[0]
    const second = inputs[1]
    const boardLoad = first.source.ensureLoaded()
    const materialLoad = second.source.ensureLoaded()
    first.source.upsert(first.item)
    second.source.upsert(second.item)
    expect(first.source.getSnapshot()).toEqual([first.item])
    expect(second.source.getSnapshot()).toEqual([second.item])
    first.settle()
    second.settle()
    await Promise.all([boardLoad, materialLoad])
    expect(first.source.getSnapshot()).toEqual([])
    expect(second.source.getSnapshot()).toEqual([])
  })

  it('preserves metadata publication and reentrant loading order', async () => {
    const fetch = deferred<readonly BoardMetadata[]>()
    const item = board('new')
    const trace: string[] = []
    const source = createBoardMetadataSource(() => {
      trace.push('fetch')
      return fetch.promise
    })
    const initial = source.getSnapshot()
    const pending = source.ensureLoaded()
    const stop = watch(source.snapshot, () => {
      trace.push(source.ensureLoaded() === pending ? 'publish:pending' : 'publish:loaded')
    }, { flush: 'sync' })
    try {
      const completed = pending.then(() => trace.push('settled'))
      fetch.resolve([item])
      queueMicrotask(() => { trace.push('marker') })
      await completed
      expect(trace).toEqual(['fetch', 'publish:pending', 'marker', 'settled'])
      expect(source.getSnapshot()).not.toBe(initial)
      expect(source.getSnapshot()[0]).toBe(item)
      await source.ensureLoaded()
      expect(trace).toHaveLength(4)
    } finally {
      stop()
    }
  })

  it.each([false, true])('publishes Material atomically without an extra microtask (archived first: %s)', async (archivedFirst) => {
    const active = deferred<readonly BoardMaterial[]>()
    const archived = deferred<readonly BoardMaterial[]>()
    const item = material('active')
    const trace: string[] = []
    const source = createBoardMaterialSource((isArchived) => {
      trace.push(isArchived ? 'fetch:archived' : 'fetch:active')
      return isArchived ? archived.promise : active.promise
    })
    const pending = source.ensureLoaded()
    const stop = watch(source.snapshot, () => {
      const ids = source.getSnapshot().map(({ id }) => id).join(',')
      trace.push(source.ensureLoaded() === pending ? `publish:pending:${ids}` : 'publish:loaded')
    }, { flush: 'sync' })
    try {
      const completed = pending.then(() => trace.push('settled'))
      const [first, second] = archivedFirst ? [archived, active] : [active, archived]
      first.resolve(archivedFirst ? [material('archived', true)] : [item])
      await Promise.resolve()
      expect(source.getSnapshot()).toEqual([])
      second.resolve(archivedFirst ? [item] : [material('archived', true)])
      queueMicrotask(() => {
        trace.push('marker:1')
        queueMicrotask(() => { trace.push('marker:2') })
      })
      await completed
      expect(trace).toEqual(['fetch:active', 'fetch:archived', 'marker:1', 'publish:pending:archived,active', 'marker:2', 'settled'])
      expect(source.getSnapshot()[1]).toBe(item)
    } finally {
      stop()
    }
  })

  it('isolates both Material instances and Metadata when a loaded Material refresh fails', async () => {
    const active = deferred<readonly BoardMaterial[]>()
    const failure = new Error('active unavailable')
    const item = material('retained')
    const fetch = vi.fn<(archived: boolean) => Promise<readonly BoardMaterial[]>>()
      .mockResolvedValueOnce([item]).mockResolvedValueOnce([])
      .mockReturnValueOnce(active.promise).mockResolvedValueOnce([])
      .mockResolvedValueOnce([]).mockResolvedValueOnce([])
    const source = createBoardMaterialSource(fetch)
    const other = createBoardMaterialSource(async (archived) => archived ? [] : [material('other')])
    const metadata = createBoardMetadataSource(async () => [board('independent')])
    await source.ensureLoaded()
    const previous = source.getSnapshot()
    const refresh = source.refresh()
    const otherLoad = other.ensureLoaded()
    const metadataLoad = metadata.ensureLoaded()
    expect(source.ensureLoaded()).toBe(refresh)
    expect(otherLoad).not.toBe(refresh)
    const rejected = expect(refresh).rejects.toBe(failure)
    active.reject(failure)
    await Promise.all([rejected, otherLoad, metadataLoad])
    expect(source.getSnapshot()).toBe(previous)
    await source.ensureLoaded()
    source.invalidate()
    expect(fetch.mock.calls).toEqual([[false], [true], [false], [true], [false], [true]])
    expect(other.getSnapshot()).toEqual([material('other')])
    expect(metadata.getSnapshot()).toEqual([board('independent')])
  })

  it('keeps a completed replacement when an invalidated request resolves later', async () => {
    const old = deferred<readonly BoardMetadata[]>()
    const current = board('current')
    const fetch = vi.fn<() => Promise<readonly BoardMetadata[]>>()
      .mockReturnValueOnce(old.promise).mockResolvedValueOnce([current])
    const source = createBoardMetadataSource(fetch)
    const stale = source.ensureLoaded()
    source.invalidate()
    await source.ensureLoaded()
    const previous = source.getSnapshot()
    old.resolve([board('stale')])
    await expect(stale).resolves.toBeUndefined()
    await source.ensureLoaded()
    expect(source.getSnapshot()).toBe(previous)
    expect(previous[0]).toBe(current)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the previous snapshot when metadata normalization rejects and can retry', async () => {
    const failure = new Error('normalization failed')
    const broken = board('broken')
    Object.defineProperty(broken, 'lastOpenedAt', { get: () => { throw failure } })
    const original = board('original')
    const recovered = board('recovered')
    const fetch = vi.fn<() => Promise<readonly BoardMetadata[]>>()
      .mockResolvedValueOnce([original])
      .mockResolvedValueOnce([board('other'), broken])
      .mockResolvedValueOnce([recovered])
    const source = createBoardMetadataSource(fetch)
    await source.ensureLoaded()
    const previous = source.getSnapshot()
    const refresh = source.refresh()
    expect(source.ensureLoaded()).toBe(refresh)
    await expect(refresh).rejects.toBe(failure)
    expect(source.getSnapshot()).toBe(previous)
    await source.ensureLoaded()
    expect(source.getSnapshot()[0]).toBe(recovered)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('keeps synchronous fetch errors synchronous for both adapters', () => {
    const failure = new Error('synchronous failure')
    const fetch = vi.fn(() => { throw failure })
    for (const source of [createBoardMetadataSource(fetch), createBoardMaterialSource(fetch)]) {
      expect(() => source.ensureLoaded()).toThrow(failure)
      expect(source.getSnapshot()).toEqual([])
    }
    expect(fetch.mock.calls).toEqual([[], [false]])
  })
})
