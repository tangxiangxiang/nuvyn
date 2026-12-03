// Tagged error class for the AI chat flow. Every failure surfaced
// from server/ai/{llm,chat}.ts is an instance of ChatError with a
// stable `reason` string. The route layer maps reason → HTTP status
// or SSE event type; nothing else inspects the class.
import type { AiErrorCode } from './settings.js'

export type ChatErrorReason =
  | 'no-api-key'
  | 'key-error'
  | 'not-found'
  | 'empty'
  | 'aborted'
  | 'llm-error'
  | 'ledger-analysis-unavailable'
  | 'ledger-analysis-facts-unavailable'
  | 'ledger-analysis-context-limit'
  | 'parse-failed'
  | 'unsupported-provider'

export class ChatError extends Error {
  readonly reason: ChatErrorReason
  readonly assistantId?: number
  readonly code?: AiErrorCode
  constructor(
    reason: ChatErrorReason,
    message?: string,
    assistantId?: number,
    code?: AiErrorCode,
  ) {
    super(message ?? reason)
    this.name = 'ChatError'
    this.reason = reason
    this.assistantId = assistantId
    this.code = code
  }
}

export class AiTransientProviderError extends ChatError {
  constructor(message: string) {
    super('llm-error', message)
  }
}

/** Safe classification for provider errors and local input-budget failures. */
export class AiContextLimitError extends ChatError {
  readonly providerWindowTokens?: number

  constructor(providerWindowTokens?: number) {
    super('ledger-analysis-context-limit', 'The model context limit was reached.')
    this.providerWindowTokens = providerWindowTokens
  }
}

export function providerContextLimit(error: unknown): AiContextLimitError | undefined {
  if (error instanceof AiContextLimitError) return error
  if (!(error instanceof Error)) return
  const failure = error as Error & { status?: number; code?: string }
  if (failure.status !== undefined && failure.status !== 400 && failure.status !== 422) return
  const message = failure.message
  if (failure.code !== 'context_length_exceeded'
    && !/\bmaximum context (?:length|window)\b|\bcontext (?:length|window) (?:was )?exceeded\b|\bprompt is too long\b/i.test(message)) return
  const limit = Number(/(?:maximum context (?:length|window)(?: is| of)?|context window of)\s*([\d,]+)\s*tokens/i
    .exec(message)?.[1]?.replaceAll(',', '')
    ?? /(?:prompt is too long[^\n]*>)\s*([\d,]+)\s*(?:maximum|tokens)/i.exec(message)?.[1]?.replaceAll(',', ''))
  return new AiContextLimitError(Number.isSafeInteger(limit) && limit >= 1_024 ? limit : undefined)
}
