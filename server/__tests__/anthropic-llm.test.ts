import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { applyMigrations } from '../db.js'
import { saveAiSettings } from '../ai/settings.js'

const { requests, responses } = vi.hoisted(() => ({
  requests: [] as Record<string, unknown>[],
  responses: [] as Record<string, unknown>[],
}))

vi.mock('@anthropic-ai/sdk', () => ({
  default: class FakeAnthropic {
    messages = {
      stream: (params: Record<string, unknown>) => {
        requests.push(params)
        const response = responses.shift()!
        const handlers: Record<string, (value: unknown) => void> = {}
        return {
          on: (event: string, callback: (value: unknown) => void) => { handlers[event] = callback },
          finalMessage: async () => {
            const content = response.content as Array<Record<string, unknown>>
            for (const block of content) if (block.type === 'text') handlers.text?.(block.text)
            return response
          },
        }
      },
    }
  },
}))

import { clearChatBackendCache, getChatBackend } from '../ai/llm.js'

const previousMasterKey = process.env.NUVYN_MASTER_KEY

describe('Anthropic Messages adapter', () => {
  let db: Database.Database

  beforeEach(() => {
    process.env.NUVYN_MASTER_KEY = '11'.repeat(32)
    db = new Database(':memory:')
    applyMigrations(db)
    saveAiSettings(db, {
      provider: 'anthropic',
      apiKey: 'test-api-key',
      baseURL: 'https://api.minimax.io/anthropic',
      model: 'MiniMax-M3.1-Flash',
    })
    requests.length = 0
    responses.length = 0
    clearChatBackendCache()
  })

  afterEach(() => {
    db.close()
    clearChatBackendCache()
    if (previousMasterKey === undefined) delete process.env.NUVYN_MASTER_KEY
    else process.env.NUVYN_MASTER_KEY = previousMasterKey
  })

  it.each(['api.minimax.io', 'api.minimax.cn'])('preserves Anthropic tool turns and lowers recovery effort on %s', async (hostname) => {
    const runtimeConfig = {
      provider: 'anthropic' as const, model: 'MiniMax-M3.1-Flash',
      baseURL: `https://${hostname}/anthropic`, apiKey: 'test-api-key', source: 'db' as const,
    }
    const reasoning = { type: 'thinking', thinking: 'inspect the requested scope', signature: 'opaque-signature' }
    const toolOne = { type: 'tool_use', id: 'cashflow-1', name: 'read_ledger', input: { kind: 'cashflow' } }
    const toolTwo = { type: 'tool_use', id: 'trend-1', name: 'read_ledger', input: { kind: 'trend', from: '2026-01-01', to: '2026-01-31' } }
    responses.push(
      { id: 'msg_1', type: 'message', role: 'assistant', content: [reasoning, toolOne, toolTwo], model: 'MiniMax-M3.1-Flash', stop_reason: 'tool_use', usage: { input_tokens: 12, output_tokens: 7 } },
      { id: 'msg_2', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Verified.' }], model: 'MiniMax-M3.1-Flash', stop_reason: 'end_turn', usage: { input_tokens: 15, output_tokens: 3 } },
      { id: 'msg_3', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Recovered.' }], model: 'MiniMax-M3.1-Flash', stop_reason: 'end_turn', usage: { input_tokens: 15, output_tokens: 3 } },
    )
    const backend = getChatBackend(db, 'anthropic')
    const first = await backend.streamRound({
      db, model: 'MiniMax-M3.1-Flash', system: 'finance', financeReasoning: true, messages: [{ role: 'user', content: 'Compare January.' }],
      tools: [{ name: 'read_ledger', description: 'read', parameters: { type: 'object' } }], onToken: () => {},
      runtimeConfig,
    })
    expect(first.rawFinishReason).toBe('tool_use')
    expect(first.providerState).toEqual({ protocol: 'anthropic', content: [reasoning, toolOne, toolTwo] })

    await backend.streamRound({
      db, model: 'MiniMax-M3.1-Flash', system: 'finance', financeReasoning: true, runtimeConfig,
      messages: [
        { role: 'user', content: 'Compare January.' },
        { role: 'assistant', content: [
          { type: 'tool_use', id: 'cashflow-1', name: 'read_ledger', input: { kind: 'cashflow' } },
          { type: 'tool_use', id: 'trend-1', name: 'read_ledger', input: { kind: 'trend', from: '2026-01-01', to: '2026-01-31' } },
        ], providerState: first.providerState },
        { role: 'tool', tool_call_id: 'cashflow-1', content: '{"summary":{"expenseMinor":82501}}' },
        { role: 'tool', tool_call_id: 'trend-1', content: '{"error":"scope unavailable"}', isError: true },
      ],
      tools: [], onToken: () => {},
    })
    await backend.streamRound({
      db, model: runtimeConfig.model, system: 'finance recovery', financeReasoning: 'final-recovery',
      runtimeConfig: { ...runtimeConfig, reasoningEffort: 'max' },
      messages: [{ role: 'user', content: 'Summarize the verified facts.' }], tools: [], onToken: () => {},
    })
    expect(requests.map(({ output_config }) => output_config)).toEqual([{ effort: 'medium' }, { effort: 'medium' }, { effort: 'low' }])
    expect(requests[2]).not.toHaveProperty('tools')
    const secondMessages = requests[1]!.messages as Array<Record<string, unknown>>
    expect(secondMessages[1]).toMatchObject({ role: 'assistant', content: [reasoning, toolOne, toolTwo] })
    expect(secondMessages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'cashflow-1', content: '{"summary":{"expenseMinor":82501}}' },
        { type: 'tool_result', tool_use_id: 'trend-1', content: '{"error":"scope unavailable"}', is_error: true },
      ],
    })
  })
})
