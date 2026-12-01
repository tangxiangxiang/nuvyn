import { readonly, shallowRef } from 'vue'

export interface BoardSearchRevealRequest {
  readonly requestId: number
  readonly boardId: string
  readonly elementId: string
  readonly revision: number
}

const requestState = shallowRef<BoardSearchRevealRequest | null>(null)
let nextRequestId = 0

export const boardSearchRevealRequest = readonly(requestState)

export function requestBoardSearchReveal(
  input: Omit<BoardSearchRevealRequest, 'requestId'>,
): BoardSearchRevealRequest {
  const request: BoardSearchRevealRequest = { ...input, requestId: ++nextRequestId }
  requestState.value = request
  return request
}

export function consumeBoardSearchReveal(requestId: number): void {
  if (requestState.value?.requestId === requestId) requestState.value = null
}

export function clearBoardSearchReveal(): void {
  requestState.value = null
}
