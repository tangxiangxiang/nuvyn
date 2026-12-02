import type { AiModelCapabilities } from '../../shared/aiProfiles.js'
import type { NormalizedMessage, NormalizedTool } from './llm.js'
import type { AiRuntimeConfig } from './settings.js'
import { miniMaxM31Protocol } from './provider-compatibility.js'

const DEFAULT_CAPABILITIES = { contextWindowTokens: 32_768, maxOutputTokens: 4_096 }
const MAX_RUNNING_WINDOW = 512_000
// Direct OpenAI Chat Completions only. A gateway can serve the same ID at a lower limit.
// https://developers.openai.com/api/docs/models/gpt-4.1
// https://developers.openai.com/api/docs/models/gpt-4.1-mini
// https://developers.openai.com/api/docs/models/gpt-4o
// https://platform.claude.com/docs/en/models/overview
const OPENAI_LONG_CONTEXT_IDS = new Set([
  'gpt-4.1', 'gpt-4.1-2025-04-14', 'gpt-4.1-mini', 'gpt-4.1-mini-2025-04-14',
])

function isDirectOpenAi(config: Pick<AiRuntimeConfig, 'provider' | 'baseURL'>): boolean {
  return config.provider === 'openai'
    && (!config.baseURL || config.baseURL.replace(/\/+$/, '') === 'https://api.openai.com/v1')
}

export function resolveAiModelCapabilities(config: Pick<AiRuntimeConfig, 'provider' | 'model' | 'baseURL' | 'modelCapabilities'>): AiModelCapabilities {
  let known = DEFAULT_CAPABILITIES
  if (isDirectOpenAi(config)) {
    if (OPENAI_LONG_CONTEXT_IDS.has(config.model)) known = { contextWindowTokens: 1_047_576, maxOutputTokens: 32_768 }
    else if (config.model === 'gpt-4o') known = { contextWindowTokens: 128_000, maxOutputTokens: 16_384 }
  } else if (config.provider === 'anthropic' && config.model === 'claude-sonnet-4-6'
    && (!config.baseURL || config.baseURL.replace(/\/+$/, '') === 'https://api.anthropic.com')) {
    known = { contextWindowTokens: 1_000_000, maxOutputTokens: 128_000 }
  }
  if (miniMaxM31Protocol(config)) {
    // MiniMax documents a 1M context for M3.1. Keep the shared runtime cap at
    // 512K and use the Finance runtime's existing 16K output ceiling. Thinking
    // and visible text share this provider output budget.
    known = { contextWindowTokens: 1_000_000, maxOutputTokens: 16_384 }
  }
  return { ...known, ...config.modelCapabilities }
}

export function financeRuntimeBudget(capabilities = DEFAULT_CAPABILITIES, observedWindow?: number) {
  const contextWindowTokens = Math.min(capabilities.contextWindowTokens, observedWindow ?? Infinity)
  const contextBudgetTokens = Math.min(contextWindowTokens, MAX_RUNNING_WINDOW)
  const safetyTokens = Math.ceil(contextBudgetTokens * 0.08)
  const maxOutputTokens = Math.min(16_384, capabilities.maxOutputTokens, Math.floor(contextBudgetTokens / 8))
  const inputTokens = contextBudgetTokens - safetyTokens - maxOutputTokens
  const scale = Math.max(0, (contextBudgetTokens - DEFAULT_CAPABILITIES.contextWindowTokens)
    / (MAX_RUNNING_WINDOW - DEFAULT_CAPABILITIES.contextWindowTokens))
  const interpolate = (small: number, large: number) => Math.floor(small + (large - small) * scale)
  return {
    contextWindowTokens, contextBudgetTokens, inputTokens, safetyTokens, maxOutputTokens,
    compactionHighTokens: Math.floor(inputTokens * 0.78),
    compactionTargetTokens: Math.floor(inputTokens * 0.55),
    summaryTokens: Math.min(maxOutputTokens, interpolate(1_400, 8_192)),
    maxToolRounds: interpolate(8, 24),
    maxToolCalls: interpolate(24, 64),
    maxToolResultBytes: interpolate(12_000, 128_000),
    maxCumulativeToolResultBytes: interpolate(48_000, 512_000),
    maxDetailRows: interpolate(16, 100),
  }
}

export type FinanceRuntimeBudget = ReturnType<typeof financeRuntimeBudget>

/** Local estimate, not a tokenizer. Charge punctuation and UTF-8-heavy text
 * separately to account for JSON, code and multilingual text. */
export function estimateTextTokens(text: string): number {
  let tokens = 0
  for (const [part] of text.matchAll(/[A-Za-z]+|[0-9]+|[ \t]+|[^\x00-\x7f]|[\s\S]/gu)) {
    const first = part.charCodeAt(0)
    if (first > 127) tokens += Buffer.byteLength(part)
    else if (first >= 48 && first <= 57) tokens += Math.ceil(part.length / 2)
    else if (first === 32 || first === 9) tokens += Math.ceil(part.length / 3)
    else if (/[A-Za-z]/.test(part[0]!)) tokens += Math.ceil(part.length / 3)
    else tokens++
  }
  return tokens
}

// Finance messages are sealed once appended to the request. Don't tokenize
// the same long history and previous tool results on every subsequent round.
const messageEstimates = new WeakMap<NormalizedMessage, number>()

export function estimateMessageTokens(message: NormalizedMessage): number {
  const known = messageEstimates.get(message)
  if (known !== undefined) return known
  const content = message.providerState?.protocol === 'anthropic'
    ? JSON.stringify(message.providerState.content)
    : typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
  const estimate = 12 + estimateTextTokens(content)
    + (message.providerState?.protocol === 'openai' ? estimateTextTokens(message.providerState.reasoningContent) : 0)
    + (message.tool_call_id ? estimateTextTokens(message.tool_call_id) : 0)
  messageEstimates.set(message, estimate)
  return estimate
}

export function estimateRequestTokens(system: string, messages: readonly NormalizedMessage[], tools: readonly NormalizedTool[]): number {
  return 64 + estimateTextTokens(system) + messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0)
    + tools.reduce((sum, tool) => sum + 24 + estimateTextTokens(JSON.stringify(tool)), 0)
}
