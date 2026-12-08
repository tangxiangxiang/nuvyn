import { isReadonly } from 'vue'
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
    next.resolve([board('a'), board('b'), board('old-opened', 2)])
    await loading
    expect(source.getSnapshot().map((value) => value.id)).toEqual(['b', 'a', 'old-opened'])

    source.upsert({ ...board('a', 15), title: 'renamed' })
    expect(source.getSnapshot().map((value) => value.title)).toEqual(['renamed', 'b', 'old-opened'])
    source.remove('b')
    source.remove('not-present')
    await source.ensureLoaded()
    expect(source.getSnapshot().map((value) => value.id)).toEqual(['a', 'old-opened'])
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
