import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { resumeForwardReset, type ForwardReset, type ResetPhase } from '../instanceReset/forward.js'

const signal = new AbortController().signal

function fixture() {
  const id = randomUUID()
  let phase: ResetPhase = 'authorized'
  const transaction = {
    cursor: async () => ({ id, phase }),
    advance: vi.fn(async (expected, next) => {
      expect(expected).toEqual({ id, phase })
      phase = next
    }),
    verifyAuthorized: vi.fn(async () => undefined),
    deleteOld: vi.fn(async () => expect(phase).toBe('deleting')),
    initializeOriginalPaths: vi.fn(async () => expect(phase).toBe('initializing')),
    verifyFresh: vi.fn(async () => undefined),
  } satisfies ForwardReset
  return transaction
}

describe('forward reset sequencing', () => {
  it('does not delete without prior durable authorization and never replays a completed reset', async () => {
    const tx = fixture()
    tx.advance.mockRejectedValueOnce(new Error('journal unavailable'))
    await expect(resumeForwardReset(tx, signal)).rejects.toThrow('journal unavailable')
    expect(tx.deleteOld).not.toHaveBeenCalled()
    await expect(resumeForwardReset(tx, signal)).resolves.toMatchObject({ phase: 'completed' })
    await resumeForwardReset(tx, signal)
    expect(tx.deleteOld).toHaveBeenCalledTimes(1)
    expect(tx.initializeOriginalPaths).toHaveBeenCalledTimes(1)
  })

  it('resumes initialization without retrying destructive work', async () => {
    const tx = fixture()
    tx.initializeOriginalPaths.mockRejectedValueOnce(new Error('process interrupted'))
    await expect(resumeForwardReset(tx, signal)).rejects.toThrow('process interrupted')
    await expect(tx.cursor()).resolves.toMatchObject({ phase: 'initializing' })
    await expect(resumeForwardReset(tx, signal)).resolves.toMatchObject({ phase: 'completed' })
    expect(tx.deleteOld).toHaveBeenCalledTimes(1)
    expect(tx.initializeOriginalPaths).toHaveBeenCalledTimes(2)
  })
})
