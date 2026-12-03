import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { applyMigrations } from '../db'
import { saveAiSettings } from '../ai/settings'
import * as sessions from '../ai/sessions'
import * as messages from '../ai/messages'
import { AiTransientProviderError, ChatError } from '../ai/errors'

const { createRef } = vi.hoisted(() => ({
  createRef: { value: vi.fn() },
}))

vi.mock('openai', () => ({
  default: class FakeOpenAI {
    chat = { completions: { create: (...args: unknown[]) => createRef.value(...args) } }
  },
}))

import { clearChatBackendCache, getChatBackend } from '../ai/llm'
import { runChat } from '../ai/chat'

const TEST_MASTER_KEY = '11'.repeat(32)
const previousMasterKey = process.env.NUVYN_MASTER_KEY

describe('OpenAI Chat Completions backend', () => {
  let db: Database.Database

  beforeEach(() => {
    process.env.NUVYN_MASTER_KEY = TEST_MASTER_KEY
    db = new Database(':memory:')
    applyMigrations(db)
    saveAiSettings(db, {
      provider: 'openai',
      apiKey: 'test-api-key',
      baseURL: 'https://example.invalid/v1',
      model: 'test-model',
    })
    createRef.value = vi.fn(async () => [
      { choices: [{ delta: { content: 'hello ' }, finish_reason: null }] },
      { choices: [{ delta: { content: 'world' }, finish_reason: 'stop' }] },
    ])
    clearChatBackendCache()
  })

  afterEach(() => {
    db.close()
    clearChatBackendCache()
    if (previousMasterKey === undefined) delete process.env.NUVYN_MASTER_KEY
    else process.env.NUVYN_MASTER_KEY = previousMasterKey
  })

  it('forwards streamed OpenAI text to onToken for persistence and UI streaming', async () => {
    const backend = getChatBackend(db, 'openai')
    const tokens: string[] = []
    const result = await backend.streamRound({
      db,
      model: 'test-model',
      system: 'system',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onToken: (token) => { tokens.push(token) },
    })

    expect(tokens).toEqual(['hello ', 'world'])
    expect(result.text).toBe('hello world')
    expect(result.finishReason).toBe('stop')
    expect(createRef.value.mock.calls[0][0]).toMatchObject({ max_tokens: 4096 })
  })

  it('accepts a request-specific output cap without changing the ordinary default', async () => {
    await getChatBackend(db, 'openai').streamRound({
      db,
      model: 'test-model',
      system: 'system',
      messages: [{ role: 'user', content: 'Analyze my Ledger' }],
      tools: [],
      maxOutputTokens: 8192,
      onToken: () => {},
    })
    expect(createRef.value.mock.calls[0][0]).toMatchObject({ max_tokens: 8192 })
  })

  it.each([
    ['length', 'length'],
    ['content_filter', 'other'],
    [null, 'other'],
  ])('treats provider termination %s as %s', async (reason, expected) => {
    createRef.value = vi.fn(async () => [
      { choices: [{ delta: { content: 'partial text' }, finish_reason: reason }] },
    ])
    const result = await getChatBackend(db, 'openai').streamRound({
      db, model: 'test-model', system: 'system', messages: [], tools: [], onToken: () => {},
    })
    expect(result).toMatchObject({ text: 'partial text', finishReason: expected })
  })

  it('reads usage from the terminal chunk with no choices', async () => {
    createRef.value = vi.fn(async () => [
      { choices: [{ delta: { content: 'Answer' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 10_000, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 8_000 } } },
    ])
    const result = await getChatBackend(db, 'openai').streamRound({
      db, model: 'test-model', system: 'system', messages: [], tools: [], onToken: () => {}, reportUsage: true,
    })
    expect(createRef.value.mock.calls[0][0]).toMatchObject({ stream_options: { include_usage: true } })
    expect(result.usage).toMatchObject({ inputTokens: 10_000, cacheReadTokens: 8_000, outputTokens: 7 })
    expect(result.text).toBe('Answer')
  })

  it('uses one stream compatibility retry only when the gateway rejects usage reporting', async () => {
    createRef.value = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('unsupported parameter: stream_options'), { status: 400 }))
      .mockResolvedValueOnce([{ choices: [{ delta: { content: 'Answer' }, finish_reason: 'stop' }] }])
    const result = await getChatBackend(db, 'openai').streamRound({
      db, model: 'test-model', system: 'system', messages: [], tools: [], onToken: () => {}, reportUsage: true,
    })
    expect(createRef.value).toHaveBeenCalledTimes(2)
    expect(createRef.value.mock.calls[1][0]).not.toHaveProperty('stream_options')
    expect(result.usage).toBeUndefined()
  })

  it('persists a plain OpenAI response through runChat', async () => {
    const session = sessions.createSession(db)
    const result = await runChat({
      db,
      sessionId: session.id,
      userContent: 'hi',
      model: 'test-model',
      ctx: { kind: 'none' },
      onEvent: () => {},
    })

    expect(result.fullText).toBe('hello world')
    expect(messages.listMessages(db, session.id)?.map((m) => [m.role, m.content])).toEqual([
      ['user', 'hi'],
      ['assistant', 'hello world'],
    ])
  })

  it('reassembles fragmented tool-call names, ids, and JSON arguments', async () => {
    createRef.value = vi.fn(async () => [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_123', type: 'function', function: { name: 'read_' } }] }, finish_reason: null }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'file', arguments: '{"path":"' } }] }, finish_reason: null }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'notes/a"}' } }] }, finish_reason: 'tool_calls' }] },
    ])
    const result = await getChatBackend(db, 'openai').streamRound({
      db,
      model: 'test-model',
      system: 'system',
      messages: [{ role: 'user', content: 'read it' }],
      tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object' } }],
      onToken: () => {},
    })

    expect(result.finishReason).toBe('tool_calls')
    expect(result.toolCalls).toEqual([{ id: 'call_123', name: 'read_file', input: { path: 'notes/a' } }])
  })

  it.each(['api.minimax.io', 'api.minimax.cn'])('round-trips MiniMax M3.1 tool turns and lowers recovery effort on %s', async (hostname) => {
    const runtimeConfig = {
      provider: 'openai' as const,
      model: 'MiniMax-M3.1-Flash',
      baseURL: `https://${hostname}/v1`,
      apiKey: 'test-api-key',
      source: 'db' as const,
    }
    createRef.value = vi.fn()
      .mockResolvedValueOnce([
        { choices: [{ delta: { reasoning_content: 'check the period ' }, finish_reason: null }] },
        { choices: [{ delta: {
          reasoning_content: 'against the cashflow result',
          content: 'I will check the Ledger.',
          tool_calls: [{ index: 0, id: 'cashflow-1', type: 'function', function: { name: 'read_ledger', arguments: '{"kind":"cashflow"}' } }],
        }, finish_reason: 'tool_calls' }] },
      ])
      .mockResolvedValueOnce([{ choices: [{ delta: { content: 'Verified.' }, finish_reason: 'stop' }] }])
      .mockResolvedValueOnce([{ choices: [{ delta: { content: 'Recovered.' }, finish_reason: 'stop' }] }])
    const backend = getChatBackend(db, 'openai')
    const first = await backend.streamRound({
      db, model: runtimeConfig.model, runtimeConfig, system: 'finance', financeReasoning: true,
      messages: [{ role: 'user', content: 'Summarize January.' }],
      tools: [{ name: 'read_ledger', description: 'read', parameters: { type: 'object' } }], onToken: () => {},
    })
    expect(first.providerState).toEqual({ protocol: 'openai', reasoningContent: 'check the period against the cashflow result' })
    const messages = [
      { role: 'user' as const, content: 'Summarize January.' },
      {
        role: 'assistant' as const,
        content: [
          { type: 'text' as const, text: first.text },
          { type: 'tool_use' as const, id: 'cashflow-1', name: 'read_ledger', input: { kind: 'cashflow' } },
        ],
        providerState: first.providerState,
      },
      { role: 'tool' as const, tool_call_id: 'cashflow-1', content: '{"summary":{"expenseMinor":82501}}' },
    ]
    await backend.streamRound({
      db, model: runtimeConfig.model, runtimeConfig, system: 'finance', financeReasoning: true, messages,
      tools: [{ name: 'read_ledger', description: 'read', parameters: { type: 'object' } }], onToken: () => {},
    })
    await backend.streamRound({
      db, model: runtimeConfig.model, runtimeConfig: { ...runtimeConfig, reasoningEffort: 'max' },
      system: 'finance recovery', financeReasoning: 'final-recovery',
      messages: [{ role: 'user', content: 'Summarize the verified facts.' }], tools: [], onToken: () => {},
    })
    expect(createRef.value.mock.calls.map(([params]) => params.reasoning_effort)).toEqual(['medium', 'medium', 'low'])
    const secondAssistant = createRef.value.mock.calls[1][0].messages.find((message: { role: string }) => message.role === 'assistant')
    expect(secondAssistant).toMatchObject({
      reasoning_content: 'check the period against the cashflow result',
      content: 'I will check the Ledger.',
      tool_calls: [{ id: 'cashflow-1', function: { name: 'read_ledger' } }],
    })
    expect(createRef.value.mock.calls[1][0].messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'cashflow-1' })
    expect(createRef.value.mock.calls[2][0]).not.toHaveProperty('tools')
  })

  it('does not send MiniMax reasoning fields to an OpenAI-compatible gateway', async () => {
    createRef.value = vi.fn(async () => [
      {
        choices: [{
          delta: {
            reasoning_content: 'not documented for this gateway',
            tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
          },
          finish_reason: 'tool_calls',
        }],
      },
    ])
    const result = await getChatBackend(db, 'openai').streamRound({
      db, model: 'MiniMax-M3.1-Flash', system: 'system',
      runtimeConfig: { provider: 'openai', model: 'MiniMax-M3.1-Flash', baseURL: 'https://gateway.example/v1', apiKey: 'key', source: 'db', reasoningEffort: 'max' },
      financeReasoning: true,
      messages: [{ role: 'user', content: 'read it' }],
      tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object' } }], onToken: () => {},
    })
    expect(result.providerState).toBeUndefined()
    expect(createRef.value.mock.calls[0][0]).not.toHaveProperty('reasoning_effort')
    expect(createRef.value.mock.calls[0][0].messages.some((message: { reasoning_content?: string }) => message.reasoning_content)).toBe(false)
  })

  it('retries max_completion_tokens exactly once after an explicit max_tokens rejection', async () => {
    createRef.value = vi.fn()
      .mockRejectedValueOnce(new Error('unsupported parameter: max_tokens'))
      .mockResolvedValueOnce([
        { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] },
      ])
    await getChatBackend(db, 'openai').streamRound({
      db,
      model: 'test-model',
      system: 'system',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      onToken: () => {},
    })

    expect(createRef.value).toHaveBeenCalledTimes(2)
    expect(createRef.value.mock.calls[0][0]).toMatchObject({ max_tokens: 4096 })
    expect(createRef.value.mock.calls[1][0]).toMatchObject({ max_completion_tokens: 4096 })
    expect(createRef.value.mock.calls[1][0].max_tokens).toBeUndefined()
  })

  it('reports unsupported OpenAI tools without silently retrying without tools', async () => {
    createRef.value = vi.fn(async () => {
      throw new Error('400 unsupported parameter: tools')
    })
    await expect(getChatBackend(db, 'openai').streamRound({
      db,
      model: 'test-model',
      system: 'system',
      messages: [{ role: 'user', content: 'edit it' }],
      tools: [{ name: 'write_file', description: 'write', parameters: { type: 'object' } }],
      onToken: () => {},
    })).rejects.toMatchObject({
      reason: 'llm-error',
      code: 'openai-tools-unsupported',
    } satisfies Partial<ChatError>)
    expect(createRef.value).toHaveBeenCalledTimes(1)
    expect(createRef.value.mock.calls[0][0]).toHaveProperty('tools')
  })

  it('preserves the transient classification when OpenAI rejects the stream request', async () => {
    createRef.value = vi.fn().mockRejectedValueOnce(Object.assign(new Error('503 upstream failure'), { status: 503 }))
    await expect(getChatBackend(db, 'openai').streamRound({
      db, model: 'test-model', system: 'system',
      messages: [{ role: 'user', content: 'Summarize the data.' }], tools: [], onToken: () => {},
    })).rejects.toBeInstanceOf(AiTransientProviderError)
    expect(createRef.value).toHaveBeenCalledTimes(1)
  })
})
