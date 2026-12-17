import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import app from '../index.js'
import { listSpeechProfiles, saveSpeechProfile, setSpeechDefault } from '../speech/profiles.js'
import { activateAiProfile, createAiProfile } from '../ai/profiles.js'
import { SPEECH_ASR_PATH } from '../../shared/speechProtocol.js'
import { __setDbForTesting, applyMigrations } from '../db.js'
import { createSession } from '../auth/session.js'
import { syncLedgerAiContext } from '../ledger/aiContext.js'
import {
  closeAuthTestContext,
  createAuthenticatedTestContext,
  type AuthenticatedTestContext,
} from './helpers/auth.js'

const db = new Database(':memory:')
let auth: AuthenticatedTestContext

beforeAll(() => {
  applyMigrations(db)
  auth = createAuthenticatedTestContext({ db })
})

afterAll(() => {
  closeAuthTestContext(auth)
  db.close()
})

beforeEach(() => {
  db.exec(`
    DELETE FROM ledger_idempotency;
    DELETE FROM ledger_transactions;
    DELETE FROM ledger_categories;
    DELETE FROM ledger_accounts;
    DELETE FROM ledger_settings;
  `)
  __setDbForTesting(db)
})

function request(
  path: string,
  options: {
    method?: string
    body?: unknown
    cookie?: string
    contentType?: string
    origin?: string
    idempotencyKey?: string
  } = {},
): Promise<Response> {
  const headers = new Headers()
  if (options.cookie !== undefined) headers.set('Cookie', options.cookie)
  if (options.origin !== undefined) headers.set('Origin', options.origin)
  if (options.idempotencyKey !== undefined) headers.set('Idempotency-Key', options.idempotencyKey)
  const body = options.body === undefined ? undefined : JSON.stringify(options.body)
  if (body !== undefined) {
    headers.set('Content-Length', String(Buffer.byteLength(body)))
    if (options.contentType !== '') headers.set('Content-Type', options.contentType ?? 'application/json')
  }
  return app.fetch(new Request(`http://localhost${path}`, {
    method: options.method ?? 'GET',
    headers,
    body,
  }))
}

describe('Ledger API auth inheritance', () => {
  it('protects draft recognition behind the Ledger owner and origin boundary', async () => {
    const path = '/api/ledger/bookkeeping'
    const draft = { method: 'POST', body: { text: '午餐 8 元' } }
    expect((await request(path, draft)).status).toBe(401)
    expect((await request(path, { ...draft, cookie: auth.cookie, origin: 'http://evil.example' })).status).toBe(403)
    const result = await request(path, { ...draft, cookie: auth.cookie })
    expect(result.status).toBe(409)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(await result.json()).toEqual({ code: 'ledger-bookkeeping-unavailable' })
    expect(db.prepare('SELECT COUNT(*) AS count FROM ledger_transactions').get()).toEqual({ count: 0 })
  })

  it('requires owner auth and an allowed Origin for the exact voice upload route', async () => {
    function send(cookie?: string, origin?: string) {
      const body = new FormData()
      body.append('file', new Blob([]), 'test.m4a')
      const headers = new Headers()
      if (cookie) headers.set('Cookie', cookie)
      if (origin) headers.set('Origin', origin)
      return app.fetch(new Request(`http://localhost${SPEECH_ASR_PATH}`, { method: 'POST', body, headers }))
    }
    expect((await send()).status).toBe(401)
    expect((await send(auth.cookie)).status).toBe(403)
    expect((await send(auth.cookie, 'https://other.example')).status).toBe(403)
    const response = await send(auth.cookie, auth.runtime.config.allowedOrigins[0])
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ code: 'ledger-voice-empty' })
    expect(db.prepare('SELECT COUNT(*) AS count FROM ledger_transactions').get()).toEqual({ count: 0 })
  })

  it('sends voice with the configured speech credential, not the active text Profile', async () => {
    vi.stubEnv('NUVYN_MASTER_KEY', '6b'.repeat(32))
    const provider = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json({ text: '午餐花了25元。', duration: 2 }))
    vi.stubGlobal('fetch', provider)
    try {
      const speech = saveSpeechProfile(db, { name: 'ASR fixture', provider: 'minimax', apiKey: 'fixture-asr', baseURL: 'https://speech.example.test/v1', ttsModel: null, ttsVoice: null, asrModel: 'configured-asr' })
      const language = createAiProfile(db, { name: 'LLM fixture', provider: 'openai', apiKey: 'fixture-llm' })
      activateAiProfile(db, language.id)
      setSpeechDefault(db, 'asr', speech, null)
      const saved = listSpeechProfiles(db)
      const pcm = Buffer.alloc(48)
      pcm.write('RIFF'); pcm.writeUInt32LE(40, 4); pcm.write('WAVEfmt ', 8)
      pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22)
      pcm.writeUInt32LE(16_000, 24); pcm.writeUInt32LE(32_000, 28); pcm.writeUInt16LE(2, 32)
      pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(4, 40)
      const body = new FormData()
      body.append('file', new Blob([new Uint8Array(pcm)], { type: 'audio/wav' }), 'discarded.wav')
      const response = await app.fetch(new Request(`http://localhost${SPEECH_ASR_PATH}`, {
        method: 'POST', headers: { Cookie: auth.cookie, Origin: auth.runtime.config.allowedOrigins[0]!,
          'X-Nuvyn-Speech-Profile': speech.id, 'X-Nuvyn-Speech-Version': String(speech.version) }, body,
      }))
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ text: '午餐花了25元。' })
      expect(provider).toHaveBeenCalledOnce()
      const [url, init] = provider.mock.calls[0]!
      expect(url).toBe('https://speech.example.test/v1/speech_to_text')
      expect(init?.headers).toEqual({ Authorization: 'Bearer fixture-asr' })
      expect(init?.redirect).toBe('error')
      expect((init?.body as FormData).get('model')).toBe('configured-asr')
      expect((init?.body as FormData).get('file')).toMatchObject({ type: 'audio/wav', name: 'recording.wav' })
      expect(listSpeechProfiles(db)).toEqual(saved)
      expect(saved.ttsProfileId).toBeNull()
      expect(db.prepare('SELECT COUNT(*) AS count FROM ledger_transactions').get()).toEqual({ count: 0 })
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })

  it('only lets the instance owner read, restore and purge deleted transactions', async () => {
    const owner = (path: string, options: Parameters<typeof request>[1] = {}) => request(path, { ...options, cookie: auth.cookie })
    const settings = await owner('/api/ledger/settings', {
      method: 'POST', idempotencyKey: 'recovery-settings', body: { baseCurrency: 'CNY', timezone: 'UTC' },
    })
    expect(settings.status).toBe(201)
    const account = await owner('/api/ledger/accounts', {
      method: 'POST', idempotencyKey: 'recovery-owner-account', body: {
        name: 'Private account', nature: 'asset', type: 'bank', openingDate: '2025-01-01', openingBalanceMinor: 0, currency: 'CNY',
      },
    })
    expect(account.status).toBe(201)
    const category = (await (await owner('/api/ledger/categories?kind=expense')).json())[0]
    const body = {
      type: 'expense', amountMinor: 50, occurredAt: Date.now(), accountId: (await account.json()).id,
      categoryId: category.id, payee: 'Private transaction',
    }
    const create = () => owner('/api/ledger/transactions', { method: 'POST', idempotencyKey: 'recovery-owner-expense', body })
    const created = await create()
    expect(created.status).toBe(201)
    const { id, version } = await created.json()
    const transactionPath = `/api/ledger/transactions/${id}`
    const listPath = '/api/ledger/transactions/recycle-bin'
    expect((await owner(transactionPath, { method: 'DELETE', body: { expectedVersion: version } })).status).toBe(200)
    const list = await owner(listPath)
    expect(list.headers.get('cache-control')).toBe('no-store')
    const page = await list.json()
    expect(page).toMatchObject({ total: 1, entries: [{ transaction: { id, deletedAt: expect.any(Number) } }] })
    const command = { batchId: page.entries[0].batchId, expectedVersion: version + 1 }

    const other = db.prepare(`
      INSERT INTO users (username, username_normalized, password_hash, disabled, created_at, updated_at)
      SELECT 'other-ledger-user', 'other-ledger-user', password_hash, 0, created_at, updated_at FROM users WHERE id = ?
    `).run(auth.userId)
    const session = createSession(db, Number(other.lastInsertRowid))
    for (const cookie of [undefined, `${auth.runtime.config.cookie.name}=${session.rawToken}`]) {
      expect((await request(listPath, { cookie })).status).toBe(401)
      expect((await request(listPath, { cookie, method: 'DELETE' })).status).toBe(401)
      expect((await request(`${transactionPath}/restore`, { cookie, method: 'POST', body: command })).status).toBe(401)
      expect((await request(`${transactionPath}/permanent`, { cookie, method: 'DELETE', body: command })).status).toBe(401)
    }
    expect(await (await owner(listPath)).json()).toEqual(page)
    expect((await owner(listPath, { method: 'DELETE', origin: 'http://evil.example' })).status).toBe(403)
    expect((await owner(`${transactionPath}/permanent`, { method: 'DELETE', body: command, origin: 'http://evil.example' })).status).toBe(403)
    const restore = await owner(`${transactionPath}/restore`, { method: 'POST', body: command })
    expect(restore.status).toBe(200)
    expect(await restore.json()).toMatchObject({ id, deletedAt: null, version: version + 2 })
    expect((await owner(transactionPath, { method: 'DELETE', body: { expectedVersion: version + 2 } })).status).toBe(200)
    const second = (await (await owner(listPath)).json()).entries[0]
    const purgeCommand = { batchId: second.batchId, expectedVersion: second.transaction.version }
    const aiBeforePurge = syncLedgerAiContext(db, auth.userId)
    expect(aiBeforePurge.transactions.has(id)).toBe(false)
    const purge = await owner(`${transactionPath}/permanent`, { method: 'DELETE', body: purgeCommand })
    expect(purge.status).toBe(200)
    expect(await purge.json()).toEqual({ id, deleted: true })
    const aiAfterPurge = syncLedgerAiContext(db, auth.userId)
    expect(aiAfterPurge.transactions).toEqual(aiBeforePurge.transactions)
    expect(aiAfterPurge.excluded).toEqual(aiBeforePurge.excluded)
    expect((await owner(`${transactionPath}/restore`, { method: 'POST', body: purgeCommand })).status).toBe(404)
    const replay = await create()
    expect(replay.status).toBe(410)
    expect(await replay.json()).toMatchObject({ code: 'ledger-transaction-purged' })

    const bulkCreated = await owner('/api/ledger/transactions', { method: 'POST', idempotencyKey: 'clear-owner-expense', body })
    expect(bulkCreated.status).toBe(201)
    const bulkTransaction = await bulkCreated.json()
    const bulkPath = `/api/ledger/transactions/${bulkTransaction.id}`
    expect((await owner(bulkPath, { method: 'DELETE', body: { expectedVersion: bulkTransaction.version } })).status).toBe(200)
    expect(await (await owner(listPath)).json()).toMatchObject({ canClear: true, total: 1 })
    const cleared = await owner(listPath, { method: 'DELETE' })
    expect(cleared.status).toBe(200)
    expect(await cleared.json()).toEqual({ purgedCount: 1, failures: [] })
    expect(await (await owner(listPath)).json()).toMatchObject({ canClear: false, total: 0 })
    expect((await owner(bulkPath)).status).toBe(404)
  })

  it('rejects anonymous reads and mutations through the existing owner boundary', async () => {
    const read = await request('/api/ledger/settings')
    const transactionRead = await request('/api/ledger/transactions')
    const accountTransactionRead = await request('/api/ledger/accounts/account/transactions')
    const overviewRead = await request('/api/ledger/overview')
    const trendRead = await request('/api/ledger/trend')
    const analysisExportRead = await request('/api/ledger/analysis-export')
    const mutation = await request('/api/ledger/settings', {
      method: 'POST',
      body: { baseCurrency: 'CNY', timezone: 'UTC' },
      idempotencyKey: 'anonymous-settings',
    })
    const transactionMutation = await request('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'transfer',
        amountMinor: 1,
        fromAccountId: 'anonymous-from',
        toAccountId: 'anonymous-to',
        occurredAt: Date.now(),
      },
      idempotencyKey: 'anonymous-transaction',
    })
    const adjustmentMutation = await request('/api/ledger/accounts/anonymous-account/adjust', {
      method: 'POST',
      body: {
        targetBalanceMinor: 1,
        expectedCalculatedBalanceMinor: 0,
        occurredAt: Date.now(),
      },
      idempotencyKey: 'anonymous-adjustment',
    })
    expect(read.status).toBe(401)
    expect(transactionRead.status).toBe(401)
    expect(accountTransactionRead.status).toBe(401)
    expect(overviewRead.status).toBe(401)
    expect(trendRead.status).toBe(401)
    expect(analysisExportRead.status).toBe(401)
    expect(mutation.status).toBe(401)
    expect(transactionMutation.status).toBe(401)
    expect(adjustmentMutation.status).toBe(401)
    expect(await read.json()).toMatchObject({ code: 'auth-session-required' })
    expect(await transactionRead.json()).toMatchObject({ code: 'auth-session-required' })
    expect(await accountTransactionRead.json()).toMatchObject({ code: 'auth-session-required' })
    expect(await overviewRead.json()).toMatchObject({ code: 'auth-session-required' })
    expect(await trendRead.json()).toMatchObject({ code: 'auth-session-required' })
    expect(await analysisExportRead.json()).toMatchObject({ code: 'auth-session-required' })
    expect(await mutation.json()).toMatchObject({ code: 'auth-session-required' })
    expect(await transactionMutation.json()).toMatchObject({ code: 'auth-session-required' })
    expect(await adjustmentMutation.json()).toMatchObject({ code: 'auth-session-required' })
  })

  it('allows the owner while preserving existing CSRF and JSON content-type checks', async () => {
    const uninitialized = await request('/api/ledger/settings', { cookie: auth.cookie })
    expect(uninitialized.status).toBe(200)
    expect(await uninitialized.json()).toBeNull()

    const crossOrigin = await request('/api/ledger/settings', {
      method: 'POST',
      cookie: auth.cookie,
      origin: 'http://evil.example',
      body: { baseCurrency: 'CNY', timezone: 'UTC' },
      idempotencyKey: 'cross-origin',
    })
    expect(crossOrigin.status).toBe(403)
    expect(await crossOrigin.json()).toMatchObject({ code: 'csrf-origin-mismatch' })

    const missingContentType = await request('/api/ledger/settings', {
      method: 'POST',
      cookie: auth.cookie,
      contentType: '',
      body: { baseCurrency: 'CNY', timezone: 'UTC' },
      idempotencyKey: 'missing-content-type',
    })
    expect(missingContentType.status).toBe(415)
    expect(await missingContentType.json()).toMatchObject({ code: 'invalid-content-type' })

    const allowed = await request('/api/ledger/settings', {
      method: 'POST',
      cookie: auth.cookie,
      body: { baseCurrency: 'CNY', timezone: 'UTC' },
      idempotencyKey: 'owner-settings',
    })
    expect(allowed.status).toBe(201)
    expect(allowed.headers.get('cache-control')).toBe('no-store')
  })
})
