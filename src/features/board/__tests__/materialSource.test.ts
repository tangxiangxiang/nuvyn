import { describe, expect, it, vi } from 'vitest'
import type { BoardMaterial } from '../../../../shared/boardMaterialProtocol'
import { createBoardMaterialSource } from '../materialSource'

function material(id: string, archived = false, updatedAt = 1): BoardMaterial {
  return { id, name: id, kind: 'svg', svg: '<svg></svg>', archived, createdAt: 1, updatedAt }
}

function pendingList() {
  let resolve!: (items: readonly BoardMaterial[]) => void
  let reject!: (error: Error) => void
  const promise = new Promise<readonly BoardMaterial[]>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('Board Material source', () => {
  it('loads active and archived materials once and keeps them sorted', async () => {
    const fetchMaterials = vi.fn(async (archived: boolean) => archived
      ? [material('archived', true, 2)]
      : [material('active-a', false, 4), material('active-b', false, 3)])
    const source = createBoardMaterialSource(fetchMaterials)

    await source.ensureLoaded()
    await source.ensureLoaded()
    expect(fetchMaterials).toHaveBeenCalledTimes(2)
    expect(source.getSnapshot().map((item) => item.id)).toEqual(['active-a', 'active-b', 'archived'])
  })

  it('updates and invalidates its snapshot without leaking stale records', async () => {
    const source = createBoardMaterialSource(async () => [])
    const next = material('next', false, 8)
    source.upsert(next)
    expect(source.getSnapshot()).toEqual([next])
    source.remove(next.id)
    expect(source.getSnapshot()).toEqual([])
    source.upsert(next)
    source.invalidate()
    expect(source.getSnapshot()).toEqual([])
  })
  it.each([false, true])('does not publish when the previous group finishes late (partial archived=%s)', async (archivedFirst) => {
    const active = pendingList()
    const archived = pendingList()
    const fetched = vi.fn()
      .mockReturnValueOnce(active.promise).mockReturnValueOnce(archived.promise)
      .mockResolvedValueOnce([material('fresh')]).mockResolvedValueOnce([])
    const source = createBoardMaterialSource(fetched)
    const stale = source.ensureLoaded()
    const early = archivedFirst ? archived : active
    const late = archivedFirst ? active : archived
    early.resolve([material('old-first', archivedFirst)])
    await Promise.resolve()
    expect(source.getSnapshot()).toEqual([])
    source.invalidate()
    await source.ensureLoaded()
    late.resolve([material('old-last', !archivedFirst)])
    await stale
    expect(source.getSnapshot()).toEqual([material('fresh')])
    expect(fetched.mock.calls).toEqual([[false], [true], [false], [true]])
  })

  it('propagates a stale rejection without clearing the new in-flight pair', async () => {
    const old = pendingList()
    const current = pendingList()
    const fetched = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce([])
      .mockReturnValueOnce(current.promise).mockResolvedValueOnce([])
    const source = createBoardMaterialSource(fetched)
    const previous = source.ensureLoaded()
    source.invalidate()
    const active = source.ensureLoaded()
    const error = new Error('previous fetch failed')
    old.reject(error)
    await expect(previous).rejects.toBe(error)
    expect(source.ensureLoaded()).toBe(active)
    expect(source.getSnapshot()).toEqual([])
    current.resolve([material('fresh')])
    await active
    expect(source.getSnapshot()).toEqual([material('fresh')])
    expect(fetched.mock.calls).toEqual([[false], [true], [false], [true]])
  })

})
