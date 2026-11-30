import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { applyMigrations } from '../db'
import * as messages from '../ai/messages'
import * as sessions from '../ai/sessions'

const { generateTextMock } = vi.hoisted(() => ({
  generateTextMock: vi.fn(async (_options: {
    system: string
    user: string
    model?: string
    runtimeConfig?: unknown
    signal?: AbortSignal
  }) => ({ text: 'Durable memory', finishReason: 'stop' as const })),
}))

vi.mock('../ai/llm.js', () => ({ generateText: generateTextMock }))

import { financeRuntimeBudget } from '../ai/finance-context'
import { compactAiThreadIfNeeded, compactLedgerAiThreadIfNeeded, financeTurnTokens } from '../ai/compaction'

describe('AI thread compaction', () => {
  let db: Database.Database

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    applyMigrations(db)
    generateTextMock.mockReset()
    generateTextMock.mockResolvedValue({ text: 'Durable memory', finishReason: 'stop' })
  })

  afterEach(() => db.close())

  it('summarizes complete older turns while keeping raw history and a recent window', async () => {
    const thread = sessions.ensureAiThread(db, {
      kind: 'document',
      vaultId: 'vault-a',
      documentId: 'note-a',
      path: 'guide.md',
      title: 'Guide',
    })
    const rows: Array<{ id: number; role: 'user' | 'assistant'; content: string }> = []
    for (let index = 0; index < 36; index++) {
      const role = index % 2 === 0 ? 'user' : 'assistant'
      const result = messages.appendMessage(
        db,
        thread.session.id,
        role,
        `${role}-${index}: ${'x'.repeat(1_000)}`,
      )
      if (result.ok) rows.push({ id: result.message.id, role, content: result.message.content })
    }

    await compactAiThreadIfNeeded({ db, sessionId: thread.session.id, model: 'test-model' })

    const state = sessions.getAiThreadCompactionState(db, thread.session.id)
    expect(state?.compactSummary).toBe('Durable memory')
    expect(state?.compactedThroughMessageId).toBe(rows[17].id)
    expect(messages.listMessages(db, thread.session.id)).toHaveLength(36)
    expect(messages.listMessagesAfter(db, thread.session.id, state?.compactedThroughMessageId ?? 0))
      .toHaveLength(18)
    expect(generateTextMock).toHaveBeenCalledTimes(2)
    expect(generateTextMock.mock.calls[0][0].system).toContain('Current goal')
  })

  it('leaves ordinary legacy sessions out of background compaction', async () => {
    const session = sessions.createSession(db)
    for (let index = 0; index < 40; index++) {
      messages.appendMessage(
        db,
        session.id,
        index % 2 === 0 ? 'user' : 'assistant',
        `Message ${index}`,
      )
    }

    await compactAiThreadIfNeeded({ db, sessionId: session.id, model: 'test-model' })

    expect(generateTextMock).not.toHaveBeenCalled()
    expect(messages.listMessages(db, session.id)).toHaveLength(40)
  })

  function financeTurn(threadId: number, topic: string, padding = '', interrupted = false) {
    messages.appendMessage(db, threadId, 'user', `${topic} ${padding}`, { privateLedgerAnalysis: true })
    return messages.appendMessage(db, threadId, 'assistant', JSON.stringify({
      v: 2, text: `Answer: ${topic}`, rounds: [], toolCalls: [], privateLedgerAnalysis: true,
      ...(interrupted ? { interrupted: true, cancelled: true } : {}),
    }))
  }

  it('uses input pressure and keeps a complete recent suffix with the triggering model', async () => {
    const thread = sessions.ensureLedgerAiThread(db, 41)
    const sessionId = thread.session.id
    const runtimeConfig = { provider: 'openai' as const, source: 'db' as const, model: 'selected-model', apiKey: 'test-key' }
    const options = { db, sessionId, model: 'selected-model', runtimeConfig }
    for (let index = 1; index <= 8; index++) financeTurn(sessionId, `Finance topic ${index}`)
    await expect(compactLedgerAiThreadIfNeeded(options)).resolves.toBe(false)
    expect(generateTextMock).not.toHaveBeenCalled()

    for (let index = 1; index <= 5; index++) financeTurn(sessionId, `Detailed topic ${index}`, '账'.repeat(1_500))
    const original = messages.listMessagesAfter(db, sessionId, 0)
    await expect(compactLedgerAiThreadIfNeeded(options)).resolves.toBe(true)
    expect(generateTextMock.mock.calls[0]![0].model).toBe('selected-model')
    expect(generateTextMock.mock.calls[0]![0].runtimeConfig).toBe(runtimeConfig)
    expect(generateTextMock.mock.calls[0]![0].user).toContain('Finance topic 1')
    const state = sessions.getAiThreadCompactionState(db, sessionId)!
    const remaining = messages.listMessagesAfter(db, sessionId, state.compactedThroughMessageId) ?? []
    const retained = messages.extractCompleteLedgerTurns(remaining)
    expect(retained.length).toBeGreaterThan(0)
    expect(retained.at(-1)?.userText).toContain('Detailed topic 5')
    expect(remaining).toHaveLength(retained.length * 2)
    expect(retained.reduce((sum, turn) => sum + financeTurnTokens(turn), 0))
      .toBeLessThanOrEqual(financeRuntimeBudget().compactionTargetTokens)
    expect(messages.listMessagesAfter(db, sessionId, 0)).toEqual(original)
    const calls = generateTextMock.mock.calls.length
    await expect(compactLedgerAiThreadIfNeeded(options)).resolves.toBe(false)
    expect(generateTextMock).toHaveBeenCalledTimes(calls)
  })

  it('deduplicates simultaneous compaction requests under token pressure', async () => {
    const thread = sessions.ensureLedgerAiThread(db, 42)
    for (let index = 1; index <= 5; index++) financeTurn(thread.session.id, `Finance topic ${index}`, '账'.repeat(1_500))
    let finish!: (value: { text: string; finishReason: 'stop' }) => void
    generateTextMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const options = { db, sessionId: thread.session.id, model: 'test-model' }
    const first = compactLedgerAiThreadIfNeeded(options)
    const second = compactLedgerAiThreadIfNeeded(options)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(generateTextMock).toHaveBeenCalledOnce()
    finish({ text: 'One durable memory', finishReason: 'stop' })
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    const archived = generateTextMock.mock.calls.filter(([call]) => call.user.includes('Finance topic 1'))
    expect(archived).toHaveLength(1)
  })

  it('compacts before eight turns when a few large messages reach the high-water mark', async () => {
    const thread = sessions.ensureLedgerAiThread(db, 43)
    for (let index = 1; index <= 4; index++) financeTurn(thread.session.id, `Large topic ${index}`, '账'.repeat(1_800))
    await expect(compactLedgerAiThreadIfNeeded({ db, sessionId: thread.session.id, model: 'test-model' })).resolves.toBe(true)
    expect(generateTextMock.mock.calls[0]![0].user).toContain('Large topic 1')
    expect(sessions.getAiThreadCompactionState(db, thread.session.id)?.compactedThroughMessageId).toBeGreaterThan(0)
  })

  it('publishes the checkpoint only after every batch succeeds, ignoring interrupted turns', async () => {
    const thread = sessions.ensureLedgerAiThread(db, 44)
    const sessionId = thread.session.id
    for (let index = 1; index <= 12; index++) {
      financeTurn(sessionId, `Backlog topic ${index}`, '账'.repeat(900))
      if (index === 3 || index === 9) financeTurn(sessionId, `Bad topic ${index}`, '账'.repeat(2_000), true)
    }
    const original = messages.listMessagesAfter(db, sessionId, 0)!
    generateTextMock.mockResolvedValueOnce({ text: 'First batch only', finishReason: 'stop' })
      .mockRejectedValueOnce(new Error('Second batch failed'))
    const options = { db, sessionId, model: 'test-model' }
    await expect(compactLedgerAiThreadIfNeeded(options)).rejects.toThrow('Second batch failed')
    expect(sessions.getAiThreadCompactionState(db, sessionId)).toEqual({ compactSummary: '', compactedThroughMessageId: 0 })
    expect(messages.listMessagesAfter(db, sessionId, 0)).toEqual(original)
    expect(generateTextMock.mock.calls.map(([call]) => call.user).join()).not.toContain('Bad topic')
    financeTurn(sessionId, 'First turn after failure')
    financeTurn(sessionId, 'Second turn after failure')
    await expect(compactLedgerAiThreadIfNeeded(options)).resolves.toBe(true)
    expect(sessions.getAiThreadCompactionState(db, sessionId)).toMatchObject({ compactSummary: 'Durable memory' })
    expect(messages.listMessagesAfter(db, sessionId, 0)?.slice(0, original.length)).toEqual(original)
  })
})
