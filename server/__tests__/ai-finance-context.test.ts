import { describe, expect, it } from 'vitest'
import { estimateRequestTokens, estimateTextTokens, financeRuntimeBudget, resolveAiModelCapabilities } from '../ai/finance-context.js'
import { anthropicTokenUsage, openAiTokenUsage } from '../ai/provider-usage.js'
import { resolveReasoningEffort } from '../ai/provider-compatibility.js'
import { providerContextLimit } from '../ai/errors.js'

describe('Finance model context budget', () => {
  it.each([32_768, 128_000, 256_000, 1_000_000])('reserves full output and safety space inside a %s token model', (window) => {
    const b = financeRuntimeBudget({ contextWindowTokens: window, maxOutputTokens: 32_768 })
    expect(b.contextBudgetTokens).toBe(Math.min(window, 512_000))
    expect(b.inputTokens + b.safetyTokens + b.maxOutputTokens).toBe(b.contextBudgetTokens)
    expect(b.compactionTargetTokens).toBeLessThan(b.compactionHighTokens)
    expect(b.compactionHighTokens).toBeLessThan(b.inputTokens)
    expect(b.maxDetailRows).toBeLessThanOrEqual(100)
    expect(b.maxToolRounds).toBeLessThanOrEqual(24)
    expect(b.maxToolCalls).toBeLessThanOrEqual(64)
  })

  it('uses exact direct provider IDs and respects channel overrides and discovered limits', () => {
    const direct = { provider: 'openai' as const, model: 'gpt-4.1-2025-04-14' }
    expect(resolveAiModelCapabilities(direct)).toEqual({ contextWindowTokens: 1_047_576, maxOutputTokens: 32_768 })
    expect(resolveAiModelCapabilities({ ...direct, baseURL: 'https://gateway.example/v1' }))
      .toEqual({ contextWindowTokens: 32_768, maxOutputTokens: 4_096 })
    expect(resolveAiModelCapabilities({ ...direct, model: 'gateway/gpt-4.1' }).contextWindowTokens).toBe(32_768)
    expect(resolveAiModelCapabilities({ ...direct, provider: 'anthropic' }).contextWindowTokens).toBe(32_768)
    const effective = resolveAiModelCapabilities({
      ...direct, modelCapabilities: { contextWindowTokens: 128_000, maxOutputTokens: 2_048 },
    })
    expect(effective).toEqual({ contextWindowTokens: 128_000, maxOutputTokens: 2_048 })
    const discovered = financeRuntimeBudget(effective, 48_000)
    expect(discovered.contextWindowTokens).toBe(48_000)
    expect(discovered.maxOutputTokens).toBe(2_048)
    expect(discovered.inputTokens).toBeLessThan(financeRuntimeBudget(effective).inputTokens)
    const high = financeRuntimeBudget(resolveAiModelCapabilities(direct))
    expect(high).toMatchObject({
      maxToolRounds: 24, maxToolCalls: 64, maxToolResultBytes: 128_000,
      maxCumulativeToolResultBytes: 512_000, maxDetailRows: 100, maxOutputTokens: 16_384,
    })
  })

  it('recognizes only the documented first-party MiniMax M3.1 endpoints and keeps explicit caps', () => {
    const minimaxOpenAi = { provider: 'openai' as const, model: 'MiniMax-M3.1-Flash', baseURL: 'https://api.minimax.io/v1' }
    const minimaxAnthropic = { provider: 'anthropic' as const, model: 'MiniMax-M3.1-Flash', baseURL: 'https://api.minimax.io/anthropic/' }
    expect(resolveAiModelCapabilities(minimaxOpenAi)).toEqual({ contextWindowTokens: 1_000_000, maxOutputTokens: 16_384 })
    expect(resolveAiModelCapabilities(minimaxAnthropic)).toEqual({ contextWindowTokens: 1_000_000, maxOutputTokens: 16_384 })
    expect(financeRuntimeBudget(resolveAiModelCapabilities(minimaxOpenAi)).contextWindowTokens).toBe(1_000_000)
    expect(resolveAiModelCapabilities({
      ...minimaxOpenAi,
      modelCapabilities: { contextWindowTokens: 131_072, maxOutputTokens: 16_384 },
    })).toEqual({ contextWindowTokens: 131_072, maxOutputTokens: 16_384 })
    expect(resolveAiModelCapabilities({ ...minimaxOpenAi, baseURL: 'https://gateway.example/v1' }).contextWindowTokens).toBe(32_768)
    expect(resolveAiModelCapabilities({ ...minimaxOpenAi, model: 'MiniMax-M3.1-Flash-Preview' }).contextWindowTokens).toBe(32_768)
    expect(resolveAiModelCapabilities({ ...minimaxOpenAi, baseURL: 'http://api.minimax.io/v1' }).contextWindowTokens).toBe(32_768)
  })

  it.each([['anthropic', 'anthropic'], ['openai', 'v1']] as const)(
    'uses scoped MiniMax reasoning effort on the %s protocol', (provider, path) => {
      const config = { provider, baseURL: `https://api.minimax.io/${path}`, model: 'MiniMax-M3.1-Flash', source: 'db' as const }
      expect(resolveReasoningEffort(config, config.model, true)).toEqual({ protocol: provider, effort: 'medium', source: 'finance-auto' })
      expect(resolveReasoningEffort(config, config.model)).toEqual({ protocol: provider, source: 'provider-default' })
      expect(resolveReasoningEffort({ ...config, reasoningEffort: 'xhigh' }, config.model, true))
        .toEqual({ protocol: provider, effort: 'xhigh', source: 'profile' })
      expect(resolveReasoningEffort({ ...config, reasoningEffort: 'max' }, 'agnes-2.5-flash', true)).not.toHaveProperty('effort')
      expect(resolveReasoningEffort(config, 'agnes-2.5-flash', 'final-recovery')).not.toHaveProperty('effort')
      expect(resolveReasoningEffort({ ...config, provider: provider === 'openai' ? 'anthropic' : 'openai' }, config.model, true)).not.toHaveProperty('effort')
      expect(resolveReasoningEffort({ ...config, baseURL: 'https://api.minimax.io.example/v1' }, config.model, true)).not.toHaveProperty('effort')
    },
  )

  it('estimates multilingual text and counts the system, tools, message frames and results', () => {
    expect(estimateTextTokens('账'.repeat(80))).toBeGreaterThan(estimateTextTokens('bank '.repeat(16)))
    expect(estimateTextTokens('{"id":123,"text":"a"}')).toBeGreaterThan(estimateTextTokens('aaaaaaaaaaaaaaaaaaaaa'))
    const base = estimateRequestTokens('system + memory + summary', [{ role: 'user', content: 'question' }], [])
    const withTools = estimateRequestTokens('system + memory + summary', [{ role: 'user', content: 'question' }], [
      { name: 'read_ledger', description: 'Query Ledger', parameters: { type: 'object' } },
    ])
    const withResults = estimateRequestTokens('system + memory + summary', [
      { role: 'user', content: 'question' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'read', name: 'read_ledger', input: { kind: 'accounts' } }] },
      { role: 'tool', tool_call_id: 'read', content: '{"result":"你好"}' },
    ], [{ name: 'read_ledger', description: 'Query Ledger', parameters: { type: 'object' } }])
    expect(withTools).toBeGreaterThan(base)
    expect(withResults).toBeGreaterThan(withTools)
  })

  it('normalizes optional usage without double counting cache tokens', () => {
    expect(openAiTokenUsage(null)).toBeUndefined()
    expect(openAiTokenUsage({ completion_tokens: 200 })?.inputTokens).toBeUndefined()
    expect(openAiTokenUsage({ completion_tokens: 200, completion_tokens_details: { reasoning_tokens: 80 } })?.reasoningTokens).toBe(80)
    expect(openAiTokenUsage({ completion_tokens: 200 })?.reasoningTokens).toBeUndefined()
    expect(openAiTokenUsage({ prompt_tokens: 100, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 80 } }))
      .toMatchObject({ inputTokens: 100, outputTokens: 40, cacheReadTokens: 80 })
    expect(anthropicTokenUsage({ input_tokens: 10, cache_read_input_tokens: 60, cache_creation_input_tokens: 30, output_tokens: 4 }))
      .toMatchObject({ inputTokens: 100, outputTokens: 4, cacheReadTokens: 60, cacheCreationTokens: 30 })
    expect(anthropicTokenUsage({ cache_read_input_tokens: 17 })?.inputTokens).toBeUndefined()
    expect(anthropicTokenUsage({ input_tokens: 23 })?.inputTokens).toBe(23)
  })

  it('identifies context failures and leaves other provider failures alone', () => {
    const sizeError = Object.assign(new Error("This model's maximum context length is 32,768 tokens. Details omitted."), { status: 400 })
    expect(providerContextLimit(sizeError)).toMatchObject({ providerWindowTokens: 32_768 })
    expect(providerContextLimit(new Error('prompt is too long: 35,000 tokens > 32,768 maximum')))
      .toMatchObject({ providerWindowTokens: 32_768 })
    expect(providerContextLimit(Object.assign(new Error('provider context length exceeded'), { status: 429 }))).toBeUndefined()
    expect(providerContextLimit(Object.assign(new Error('Invalid API key'), { status: 401 }))).toBeUndefined()
    expect(providerContextLimit(new Error('Network issue'))).toBeUndefined()
    expect(providerContextLimit(new Error('Insufficient credits'))).toBeUndefined()
  })
})
