import { afterEach, describe, expect, it } from 'vitest'
import {
  boardSearchRevealRequest,
  clearBoardSearchReveal,
  consumeBoardSearchReveal,
  requestBoardSearchReveal,
} from '../boardSearchReveal'

describe('Board search reveal request', () => {
  afterEach(() => clearBoardSearchReveal())

  it('keeps only the latest one-time request', () => {
    const first = requestBoardSearchReveal({ boardId: 'board-a', elementId: 'text-a', revision: 3 })
    const second = requestBoardSearchReveal({ boardId: 'board-a', elementId: 'text-b', revision: 4 })

    expect(second.requestId).toBeGreaterThan(first.requestId)
    expect(boardSearchRevealRequest.value).toEqual(second)
  })

  it('does not let stale consumers clear a newer request', () => {
    const first = requestBoardSearchReveal({ boardId: 'board-a', elementId: 'text-a', revision: 3 })
    const second = requestBoardSearchReveal({ boardId: 'board-b', elementId: 'text-b', revision: 5 })

    consumeBoardSearchReveal(first.requestId)

    expect(boardSearchRevealRequest.value).toEqual(second)
  })

  it('consumes only the matching request', () => {
    const request = requestBoardSearchReveal({ boardId: 'board-a', elementId: 'text-a', revision: 3 })

    consumeBoardSearchReveal(request.requestId)

    expect(boardSearchRevealRequest.value).toBeNull()
  })
})
