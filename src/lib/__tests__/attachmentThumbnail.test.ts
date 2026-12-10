import { describe, expect, it, vi } from 'vitest'
import { loadAttachmentThumbnail } from '../attachmentThumbnail'

function pending() {
  let resolve!: (blob: Blob) => void
  const promise = new Promise<Blob>(done => { resolve = done })
  return { promise, resolve }
}

describe('thumbnail work limits', () => {
  it('runs at most three reads, serializes large or unknown reads, and discards cancelled queued work', async () => {
    const entries = Array.from({ length: 6 }, pending)
    const jobs = entries.map(entry => vi.fn(() => entry.promise))
    const controllers = entries.map(() => new AbortController())
    const sizes = [2_000_000, null, 100, 100, 100, 100]
    const runs = jobs.map((job, i) => loadAttachmentThumbnail(sizes[i]!, controllers[i]!.signal, job).catch(error => error))
    await Promise.resolve()
    expect(jobs.map(job => job.mock.calls.length)).toEqual([1, 0, 1, 1, 0, 0])
    controllers[4]!.abort()
    const svg = new Blob(['<svg />'], { type: 'image/svg+xml' })
    entries[0]!.resolve(svg)
    await vi.waitFor(() => expect(jobs[1]).toHaveBeenCalledOnce())
    expect(jobs[4]).not.toHaveBeenCalled()
    expect(jobs[5]).not.toHaveBeenCalled()
    entries.forEach(entry => entry.resolve(svg))
    const results = await Promise.all(runs)
    expect(results[4]).toMatchObject({ name: 'AbortError' })
    expect(jobs[4]).not.toHaveBeenCalled()
    expect(jobs[5]).toHaveBeenCalledOnce()
  })
})
