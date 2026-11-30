export interface AiTokenUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function tokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export function openAiTokenUsage(value: unknown): AiTokenUsage | undefined {
  if (!value) return
  const usage = object(value)
  const promptDetails = object(usage.prompt_tokens_details)
  return {
    // OpenAI prompt_tokens already includes cache reads and writes.
    inputTokens: tokens(usage.prompt_tokens),
    outputTokens: tokens(usage.completion_tokens),
    cacheReadTokens: tokens(promptDetails.cached_tokens),
    cacheCreationTokens: tokens(promptDetails.cache_write_tokens),
  }
}

export function anthropicTokenUsage(value: unknown): AiTokenUsage | undefined {
  if (!value) return
  const usage = object(value)
  const uncached = tokens(usage.input_tokens)
  const cacheReadTokens = tokens(usage.cache_read_input_tokens)
  const cacheCreationTokens = tokens(usage.cache_creation_input_tokens)
  return {
    inputTokens: uncached === undefined ? undefined : tokens(uncached + (cacheReadTokens ?? 0) + (cacheCreationTokens ?? 0)),
    outputTokens: tokens(usage.output_tokens),
    cacheReadTokens,
    cacheCreationTokens,
  }
}
