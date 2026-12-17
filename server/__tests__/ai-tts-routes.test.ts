import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { applyMigrations } from '../db'
import { saveSpeechProfile, setSpeechDefault, setTtsConsent } from '../speech/profiles'
import type { SpeechSelection } from '../../shared/speechProtocol'
import { acquireNoteTtsSlot, resetNoteTtsLimitsForTesting } from '../speech/tts'
import { noteTtsCache } from '../speech/cache'
import { authBoundary } from '../auth/middleware'
import { authenticatedRequest, closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth'

const { testDbRef, cacheRoot } = vi.hoisted(() => ({ testDbRef: { value: null as Database.Database | null }, cacheRoot: { value: '' } }))

vi.mock('../db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db')>()
  return { ...actual, getDb: () => testDbRef.value!, getDataDir: () => cacheRoot.value }
})

import speechRoutes from '../speech/routes'

const MASTER_KEY = '6b'.repeat(32)
const originalMasterKey = process.env.NUVYN_MASTER_KEY
const originalMasterKeyFile = process.env.NUVYN_MASTER_KEY_FILE
const originalFetch = globalThis.fetch
let db: Database.Database

type Vars = { authUser: { id: number; username: string }; authSessionId: number }
function authenticatedApp(userId = 1) {
  const app = new Hono<{ Variables: Vars }>()
  app.use('*', async (c, next) => {
    c.set('authUser', { id: userId, username: 'fixture' })
    c.set('authSessionId', 1)
    await next()
  })
  app.route('/api/speech', speechRoutes)
  return app
}

beforeEach(() => {
  cacheRoot.value = mkdtempSync(path.join(os.tmpdir(), 'nuvyn-tts-route-'))
  process.env.NUVYN_MASTER_KEY = MASTER_KEY
  delete process.env.NUVYN_MASTER_KEY_FILE
  db = new Database(':memory:')
  applyMigrations(db)
  testDbRef.value = db
  resetNoteTtsLimitsForTesting()
})

afterEach(async () => {
  await noteTtsCache.clear(1)
  rmSync(cacheRoot.value, { recursive: true, force: true })
  db.close()
  testDbRef.value = null
  resetNoteTtsLimitsForTesting()
  globalThis.fetch = originalFetch
  if (originalMasterKey === undefined) delete process.env.NUVYN_MASTER_KEY
  else process.env.NUVYN_MASTER_KEY = originalMasterKey
  if (originalMasterKeyFile === undefined) delete process.env.NUVYN_MASTER_KEY_FILE
  else process.env.NUVYN_MASTER_KEY_FILE = originalMasterKeyFile
})

function request(app: Hono, method: string, pathname: string, body?: unknown) {
  return app.fetch(new Request(`http://localhost${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }))
}

function configuredSpeech() {
  return saveSpeechProfile(db, {
    name: 'Speech profile', provider: 'minimax', baseURL: '', apiKey: 'sk-cp-route-test-key',
    ttsModel: 'speech-2.8-turbo', ttsVoice: 'audiobook_male_1', asrModel: null,
  })
}
const segment = (text: string, profile: SpeechSelection) => ({ text, selection: { id: profile.id, version: profile.version } })

describe('Note TTS routes', () => {
  it('validates and protects persistent pronunciation settings with authentication and Origin checks', async () => {
    const context = createAuthenticatedTestContext({ db })
    const app = new Hono()
    app.use('/api/*', authBoundary)
    app.route('/api/speech', speechRoutes)
    try {
      expect((await request(app, 'GET', '/api/speech/pronunciations')).status).toBe(401)
      expect((await request(app, 'PUT', '/api/speech/pronunciations', [])).status).toBe(401)
      const rules = [{ id: 'tianmu', text: '天姥', pinyin: 'tian1 mu3' }]
      const put = (body: unknown, origin = context.runtime.config.allowedOrigins[0]) => app.fetch(authenticatedRequest(context, '/api/speech/pronunciations', { method: 'PUT', origin, body }))
      expect((await put(rules, 'https://attacker.example')).status).toBe(403)
      expect((await put(rules)).status).toBe(200)
      const get = await app.fetch(authenticatedRequest(context, '/api/speech/pronunciations', { method: 'GET' }))
      expect(get.headers.get('cache-control')).toBe('no-store')
      expect(await get.json()).toEqual(rules)
      expect((await put([...rules, ...rules])).status).toBe(400)
      expect((await put('x'.repeat(100_000))).status).toBe(413)
      expect((await put([])).status).toBe(200)
    } finally { closeAuthTestContext(context) }
  })


  it('pins configuration versions, validates voices, and reuses only matching voice cache entries', async () => {
    const profile = configuredSpeech()
    const app = authenticatedApp()
    const input = { name: profile.name, provider: profile.provider, baseURL: profile.baseURL,
      ttsModel: profile.ttsModel, ttsVoice: 'audiobook_female_1', asrModel: null, expectedVersion: profile.version }
    const edit = (body: unknown) => request(app, 'PUT', '/api/speech/profiles/' + profile.id, body)
    expect((await edit({ ...input, ttsVoice: 'bad voice!' })).status).toBe(400)
    setSpeechDefault(db, 'tts', profile, null)
    setTtsConsent(db, profile, true)
    const bytes = Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413)])
    const upstream = vi.fn(async (_url: unknown, _init: RequestInit) => new Response(JSON.stringify({ data: { audio: bytes.toString('hex') }, base_resp: { status_code: 0 } })))
    globalThis.fetch = upstream as typeof fetch
    const speak = (selected = profile) => request(app, 'POST', '/api/speech/tts/synthesize', segment('天姥连天向天横。', selected))
    expect((await speak()).status).toBe(200)
    expect((await speak()).status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(1)
    const edited = await edit(input)
    expect(edited.status).toBe(200)
    const updated = await edited.json()
    expect((await speak()).status).toBe(409)
    expect((await speak(updated)).status).toBe(200)
    expect((await speak(updated)).status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(2)
    expect(upstream.mock.calls.map(call => JSON.parse(call[1].body as string).voice_setting.voice_id))
      .toEqual(['audiobook_male_1', 'audiobook_female_1'])
    expect(JSON.parse(upstream.mock.calls[1]![1].body as string)).toMatchObject({ model: 'speech-2.8-turbo',
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 } })
  })

  it('does not share a pending generation or persisted audio after a key-only change', async () => {
    const profile = configuredSpeech()
    const app = authenticatedApp()
    setSpeechDefault(db, 'tts', profile, null)
    setTtsConsent(db, profile, true)
    const audio = (fill: number) => Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413, fill)])
    const response = (fill: number) => new Response(JSON.stringify({ data: { audio: audio(fill).toString('hex') }, base_resp: { status_code: 0 } }))
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    const upstream = vi.fn(async () => {
      if (upstream.mock.calls.length === 1) { started(); await held; return response(1) }
      return response(2)
    })
    globalThis.fetch = upstream as typeof fetch
    const speak = (selected: SpeechSelection) => request(app, 'POST', '/api/speech/tts/synthesize', segment('同一段文字', selected))
    const pending = speak(profile)
    try {
      await entered
      const updated = saveSpeechProfile(db, { ...profile, apiKey: 'replacement-test-key', expectedVersion: profile.version }, profile.id)
      // A new job must honor the per-user limit instead of joining the held job.
      expect((await speak(updated)).status).toBe(429)
      expect(upstream).toHaveBeenCalledTimes(1)
      release()
      expect((await pending).status).toBe(409)
      const current = await speak(updated)
      expect(current.status).toBe(200)
      expect(Buffer.from(await current.arrayBuffer())).toEqual(audio(2))
      expect(upstream).toHaveBeenCalledTimes(2)
      const cached = await speak(updated)
      expect(Buffer.from(await cached.arrayBuffer())).toEqual(audio(2))
      expect(upstream).toHaveBeenCalledTimes(2)
      setTtsConsent(db, updated, false)
      expect((await speak({ ...updated, version: updated.version + 1 })).status).toBe(403)
      expect(upstream).toHaveBeenCalledTimes(2)
    } finally { release(); await pending }
  })

  it('requires an authenticated owner and current explicit confirmation to skip blocked speech enrollment', async () => {
    const context = createAuthenticatedTestContext({ db })
    const app = new Hono()
    app.use('/api/*', authBoundary)
    app.route('/api/speech', speechRoutes)
    const endpoint = '/api/speech/legacy-enrollment/skip'
    const set = db.prepare('INSERT INTO settings(key,value) VALUES (?,?)')
    set.run('ai.speech.profileId', 'missing-profile')
    try {
      const send = (body: unknown, origin = context.runtime.config.allowedOrigins[0]) =>
        app.fetch(authenticatedRequest(context, endpoint, { method: 'POST', origin, body }))
      const list = async () => (await app.fetch(authenticatedRequest(context, '/api/speech/profiles', { method: 'GET' }))).json()
      const { migrationConfirmation } = await list()
      expect(migrationConfirmation).toMatch(/^[a-f0-9]{64}$/)
      const confirmation = { confirm: true, expected: migrationConfirmation }
      expect((await request(app, 'POST', endpoint, confirmation)).status).toBe(401)
      expect((await request(authenticatedApp(99), 'POST', endpoint, confirmation)).status).toBe(403)
      expect((await send(confirmation, 'https://other.example.test')).status).toBe(403)
      expect((await send({ ...confirmation, confirm: false })).status).toBe(400)
      set.run('ai.speech.voiceId', 'audiobook_female_1')
      expect((await send(confirmation)).status).toBe(409)
      const current = { confirm: true, expected: (await list()).migrationConfirmation }
      expect((await send(current)).status).toBe(200)
      expect((await send(current)).status).toBe(200)
      expect(await list()).not.toHaveProperty('migrationError')
      expect(db.prepare("SELECT value FROM settings WHERE key = 'ai.speech.profileId'").pluck().get()).toBe('missing-profile')
    } finally { closeAuthTestContext(context) }
  })

  it('restricts corrupt dictionary recovery to authenticated same-origin users', async () => {
    const context = createAuthenticatedTestContext({ db })
    const app = new Hono()
    app.use('/api/*', authBoundary)
    app.route('/api/speech', speechRoutes)
    const endpoint = '/api/speech/pronunciations/reset'
    try {
      expect((await request(app, 'POST', endpoint)).status).toBe(401)
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('ai.speech.pronunciations.v1', '{broken')
      const send = (origin: string) => app.fetch(authenticatedRequest(context, endpoint, { method: 'POST', origin }))
      expect((await send('https://attacker.example')).status).toBe(403)
      const error = await app.fetch(authenticatedRequest(context, '/api/speech/pronunciations', { method: 'GET' }))
      expect(await error.json()).toMatchObject({ code: 'tts-pronunciations-corrupt' })
      const recovered = await send(context.runtime.config.allowedOrigins[0]!)
      expect(recovered.status).toBe(200)
      expect(await recovered.json()).toEqual([])
      expect((await send(context.runtime.config.allowedOrigins[0]!)).status).toBe(409)
    } finally { closeAuthTestContext(context) }
  })
  it('uses only effective pronunciation rules for both cached audio and actual MiniMax requests', async () => {
    const profile = configuredSpeech()
    setTtsConsent(db, profile, true)
    const app = authenticatedApp()
    const bytes = Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413)])
    const upstream = vi.fn(async () => new Response(JSON.stringify({ data: { audio: bytes.toString('hex') }, base_resp: { status_code: 0 } })))
    globalThis.fetch = upstream as unknown as typeof fetch
    const speak = async (text = '梦游天姥吟留别。', target = app) => {
      const response = await request(target, 'POST', '/api/speech/tts/synthesize', segment(text, profile))
      expect(response.status).toBe(200)
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
    }
    const rule = { id: 'tianmu', text: '天姥', pinyin: 'tian1 mu3' }
    const save = async (rules: unknown) => expect((await request(app, 'PUT', '/api/speech/pronunciations', rules)).status).toBe(200)
    await speak()
    await speak()
    await speak('势拔五岳掩赤城。')
    expect(upstream).toHaveBeenCalledTimes(2)
    await save([rule])
    await Promise.all([speak(), speak()])
    expect(upstream).toHaveBeenCalledTimes(3)
    const body = JSON.parse((upstream.mock.calls[2] as unknown as [string, RequestInit])[1].body as string)
    expect(body).toMatchObject({ text: '梦游天姥吟留别。', pronunciation_dict: { tone: ['天姥/(tian1)(mu3)'] }, model: 'speech-2.8-turbo', voice_setting: { voice_id: 'audiobook_male_1' }, audio_setting: { sample_rate: 32000, format: 'mp3' } })
    expect(JSON.parse((upstream.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).not.toHaveProperty('pronunciation_dict')
    await speak()
    await speak('势拔五岳掩赤城。')
    await save([rule, { id: 'chongqing', text: '重庆', pinyin: 'chong2 qing4' }])
    await speak()
    expect(upstream).toHaveBeenCalledTimes(3)
    await save([{ ...rule, pinyin: 'tian1 lao3' }])
    await speak()
    expect(upstream).toHaveBeenCalledTimes(4)
    await save([])
    await speak()
    expect(upstream).toHaveBeenCalledTimes(4)
    await speak('梦游天姥吟留别。', authenticatedApp(2))
    expect(upstream).toHaveBeenCalledTimes(5)
    await noteTtsCache.clear(2)
  })

  it('keeps in-flight rule snapshots and cache identity stable while the dictionary changes', async () => {
    const profile = configuredSpeech()
    setTtsConsent(db, profile, true)
    const app = authenticatedApp()
    const rule = { id: 'tianmu', text: '天姥', pinyin: 'tian1 mu3' }
    await request(app, 'PUT', '/api/speech/pronunciations', [rule])
    const bytes = Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413)])
    let release!: () => void
    const started = new Promise<void>((resolve) => { release = resolve })
    let complete!: (response: Response) => void
    const upstream = vi.fn(() => { release(); return new Promise<Response>((resolve) => { complete = resolve }) })
    globalThis.fetch = upstream as unknown as typeof fetch
    const pending = request(app, 'POST', '/api/speech/tts/synthesize', segment('天姥', profile))
    await started
    await request(app, 'PUT', '/api/speech/pronunciations', [{ ...rule, pinyin: 'tian1 lao3' }])
    complete(new Response(JSON.stringify({ data: { audio: bytes.toString('hex') }, base_resp: { status_code: 0 } })))
    expect((await pending).status).toBe(200)
    const next = request(app, 'POST', '/api/speech/tts/synthesize', segment('天姥', profile))
    await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(2))
    complete(new Response(JSON.stringify({ data: { audio: bytes.toString('hex') }, base_resp: { status_code: 0 } })))
    expect((await next).status).toBe(200)
    expect(upstream.mock.calls.map((call) => JSON.parse((call as unknown as [string, RequestInit])[1].body as string).pronunciation_dict.tone))
      .toEqual([['天姥/(tian1)(mu3)'], ['天姥/(tian1)(lao3)']])
    await request(app, 'PUT', '/api/speech/pronunciations', [rule])
    expect((await request(app, 'POST', '/api/speech/tts/synthesize', segment('天姥', profile))).status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  it('accepts the numeric owner identity from a real authenticated session without invalidating it', async () => {
    const context = createAuthenticatedTestContext({ db })
    const app = new Hono()
    app.use('/api/*', authBoundary)
    app.route('/api/speech', speechRoutes)
    try {
      const profile = configuredSpeech()
      const get = await app.fetch(authenticatedRequest(context, '/api/speech/profiles', { method: 'GET' }))
      expect(get.status).toBe(200)
      const save = await app.fetch(authenticatedRequest(context, '/api/speech/tts/consent', {
        method: 'PUT', origin: context.runtime.config.allowedOrigins[0],
        body: { selection: profile, consent: true },
      }))
      expect(save.status).toBe(200)
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
        data: { audio: '4944330400000000' }, base_resp: { status_code: 0 },
      }))) as unknown as typeof fetch
      const speech = await app.fetch(authenticatedRequest(context, '/api/speech/tts/synthesize', {
        method: 'POST', origin: context.runtime.config.allowedOrigins[0], body: segment('正常登录的朗读请求', profile),
      }))
      expect(speech.status).toBe(200)
      expect(speech.headers.get('content-type')).toBe('audio/mpeg')
      const after = await app.fetch(authenticatedRequest(context, '/api/speech/profiles', { method: 'GET' }))
      expect(after.status).toBe(200)
      const anonymous = await request(app, 'GET', '/api/speech/profiles')
      expect(anonymous.status).toBe(401)
    } finally {
      closeAuthTestContext(context)
    }
  })

  it('requires authentication for reading and changing speech settings and synthesis', async () => {
    const get = await request(speechRoutes, 'GET', '/profiles')
    const put = await request(speechRoutes, 'PUT', '/tts/consent', { consent: false })
    const post = await request(speechRoutes, 'POST', '/tts/synthesize', { text: 'text' })
    for (const response of [get, put, post]) {
      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ code: 'auth-session-required' })
    }
  })

  it('persists explicit settings, enforces saved consent server-side, and returns MP3 bytes', async () => {
    const profile = configuredSpeech()
    const app = authenticatedApp()
    const settings = await request(app, 'GET', '/api/speech/profiles')
    expect(settings.status).toBe(200)
    expect(await settings.json()).toMatchObject({ ttsProfileId: null, asrProfileId: null, profiles: [{ id: profile.id, configured: true }] })

    const blocked = await request(app, 'POST', '/api/speech/tts/synthesize', segment('must not be sent', profile))
    expect(blocked.status).toBe(403)
    expect(await blocked.json()).toMatchObject({ code: 'tts-privacy-consent-required' })

    const save = await request(app, 'PUT', '/api/speech/tts/consent', { selection: profile, consent: true })
    expect(save.status).toBe(200)
    expect(await save.json()).toEqual({ consent: true })

    const bytes = Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413)])
    const upstream = vi.fn(async () => new Response(JSON.stringify({
      data: { audio: bytes.toString('hex') },
      base_resp: { status_code: 0 },
    }), { status: 200 }))
    globalThis.fetch = upstream as unknown as typeof fetch
    const response = await request(app, 'POST', '/api/speech/tts/synthesize', segment('已同意的内容', profile))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('audio/mpeg')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
    expect(upstream).toHaveBeenCalledTimes(1)

    // Hits bypass synthesis quota/concurrency but still enforce consent below.
    const release = acquireNoteTtsSlot('1')
    try {
      const hit = await request(app, 'POST', '/api/speech/tts/synthesize', segment('已同意的内容', profile))
      expect(hit.status).toBe(200)
      expect(hit.headers.get('content-type')).toBe('audio/mpeg')
      expect(Buffer.from(await hit.arrayBuffer())).toEqual(bytes)
      const miss = await request(app, 'POST', '/api/speech/tts/synthesize', segment('different', profile))
      expect(miss.status).toBe(429)
      expect(upstream).toHaveBeenCalledTimes(1)
    } finally { release() }
    expect(await (await request(app, 'GET', '/api/speech/cache')).json()).toMatchObject({ bytes: bytes.length })

    const revoke = await request(app, 'PUT', '/api/speech/tts/consent', { selection: profile, consent: false })
    expect(revoke.status).toBe(200)
    const revoked = await request(app, 'POST', '/api/speech/tts/synthesize', segment('已同意的内容', profile))
    expect(revoked.status).toBe(409)
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('protects cache administration with the real authentication and Origin boundary', async () => {
    const context = createAuthenticatedTestContext({ db })
    const app = new Hono()
    app.use('/api/*', authBoundary)
    app.route('/api/speech', speechRoutes)
    try {
      expect((await request(app, 'GET', '/api/speech/cache')).status).toBe(401)
      expect((await request(app, 'DELETE', '/api/speech/cache')).status).toBe(401)
      const denied = await app.fetch(authenticatedRequest(context, '/api/speech/cache', { method: 'DELETE', origin: 'https://attacker.example' }))
      expect(denied.status).toBe(403)
      const clear = await app.fetch(authenticatedRequest(context, '/api/speech/cache', { method: 'DELETE', origin: context.runtime.config.allowedOrigins[0] }))
      expect(clear.status).toBe(200)
      expect(await clear.json()).toMatchObject({ bytes: 0 })
    } finally { closeAuthTestContext(context) }
  })

  it('rejects unbound profiles, extra credential fields, and oversized text', async () => {
    const app = authenticatedApp()
    const profile = configuredSpeech()

    const missing = await request(app, 'POST', '/api/speech/tts/synthesize', { text: 'no implicit default' })
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ code: 'speech-selection-invalid' })

    setTtsConsent(db, profile, true)
    const extra = await request(app, 'POST', '/api/speech/tts/synthesize', { text: 'text', apiKey: 'sk-secret' })
    expect(extra.status).toBe(400)
    expect(await extra.json()).toMatchObject({ code: 'tts-invalid-request' })
    const longText = await request(app, 'POST', '/api/speech/tts/synthesize', segment('甲'.repeat(801), profile))
    expect(longText.status).toBe(413)
    expect(await longText.json()).toMatchObject({ code: 'tts-text-too-long' })
  })

  it('does not expose upstream bodies when provider requests fail', async () => {
    const profile = configuredSpeech()
    setTtsConsent(db, profile, true)
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      error: 'secret provider details',
      api_key: 'sk-cp-route-test-key',
    }), { status: 500 })) as unknown as typeof fetch
    const response = await request(authenticatedApp(), 'POST', '/api/speech/tts/synthesize', segment('safe text', profile))
    const body = await response.text()
    expect(response.status).toBe(502)
    expect(body).toContain('speech-provider-unavailable')
    expect(body).not.toContain('secret provider details')
    expect(body).not.toContain('sk-cp-route-test-key')
    expect(body).not.toContain('safe text')
  })
})

describe('OpenAI-compatible profiles through the Speech API', () => {
  const audio = Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(413)])
  const input = { provider: 'openai', name: 'Compatible', baseURL: 'https://compat.example.test/v1/',
    apiKey: 'fixture-key', ttsModel: 'custom-tts', ttsVoice: 'custom-voice', asrModel: 'custom-asr' } as const

  it('uses binary MP3 and cached results without sending MiniMax options or applying its dictionary', async () => {
    const app = authenticatedApp()
    const profile = saveSpeechProfile(db, input)
    const rules = [{ id: 'tianmu', text: '天姥', pinyin: 'tian1 mu3' }]
    setSpeechDefault(db, 'tts', profile, null)
    setTtsConsent(db, profile, true)
    const upstream = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://compat.example.test/v1/audio/speech')
      expect(init.redirect).toBe('error')
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture-key')
      expect(JSON.parse(String(init.body))).toEqual({
        input: '天姥', model: 'custom-tts', voice: 'custom-voice', response_format: 'mp3',
      })
      return new Response(audio, { headers: { 'content-type': 'audio/mpeg' } })
    })
    globalThis.fetch = upstream as typeof fetch
    const speak = () => request(app, 'POST', '/api/speech/tts/synthesize', segment('天姥', profile))
    expect((await speak()).status).toBe(200)
    expect((await request(app, 'PUT', '/api/speech/pronunciations', rules)).status).toBe(200)
    expect((await speak()).status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('allows only valid MiniMax voice overrides in an authenticated owner preview', async () => {
    const ctx = createAuthenticatedTestContext({ db })
    const app = new Hono()
    app.use('/api/*', authBoundary)
    app.route('/api/speech', speechRoutes)
    try {
      const profile = configuredSpeech()
      const url = '/api/speech/profiles/test/tts'
      const body = { confirm: true, selection: { id: profile.id, version: profile.version }, preview: 'zh', voiceId: 'male-qn-badao' }
      const upstream = vi.fn(async (destination: string, init: RequestInit) => {
        expect(destination).toBe('https://api.minimaxi.com/v1/t2a_v2')
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer sk-cp-route-test-key')
        expect(JSON.parse(String(init.body))).toMatchObject({
          model: 'speech-2.8-turbo',
          voice_setting: { voice_id: 'male-qn-badao' },
          text: '你好，欢迎使用 Nuvyn。愿每一次记录，都能留下生活的痕迹。',
        })
        return Response.json({ base_resp: { status_code: 0 }, data: { audio: Buffer.from(audio).toString('hex') } })
      })
      globalThis.fetch = upstream as typeof fetch
      expect((await request(app, 'POST', url, body)).status).toBe(401)
      expect((await request(authenticatedApp(999), 'POST', url, body)).status).toBe(403)
      const probe = (input: unknown) => app.fetch(authenticatedRequest(ctx, url, { method: 'POST', body: input }))
      expect((await probe({ ...body, voiceId: 'bad voice?' })).status).toBe(400)
      expect(upstream).not.toHaveBeenCalled()
      expect((await probe(body)).status).toBe(200)
      expect(upstream).toHaveBeenCalledTimes(1)
      expect(db.prepare('SELECT tts_voice, version FROM speech_profiles WHERE id = ?').get(profile.id))
        .toEqual({ tts_voice: profile.ttsVoice, version: profile.version })
      expect((await noteTtsCache.usage(1)).bytes).toBe(0)
    } finally { closeAuthTestContext(ctx) }
  })

  it('transcribes through independent defaults and tests saved profiles without granting consent or caching a probe', async () => {
    const ctx = createAuthenticatedTestContext({ db })
    const app = new Hono()
    app.use('/api/*', authBoundary)
    app.route('/api/speech', speechRoutes)
    try {
      const profile = saveSpeechProfile(db, input)
      const other = configuredSpeech()
      setSpeechDefault(db, 'tts', other, null)
      setSpeechDefault(db, 'asr', profile, null)
      const upstream = vi.fn(async (url: string, init: RequestInit) => {
        expect(init.redirect).toBe('error')
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture-key')
        if (url.endsWith('/audio/speech')) {
          expect(['你好，欢迎使用 Nuvyn。', 'Hello, and welcome to Nuvyn. Every note leaves a little trace of life.']).toContain(JSON.parse(String(init.body)).input)
          return new Response(audio, { headers: { 'content-type': 'application/octet-stream' } })
        }
        expect(url).toBe('https://compat.example.test/v1/audio/transcriptions')
        const form = init.body as FormData
        expect([...form.keys()].sort()).toEqual(['file', 'model', 'response_format'])
        expect(form.get('model')).toBe('custom-asr')
        expect(form.get('response_format')).toBe('json')
        expect((form.get('file') as File).name).toBe('recording.mp3')
        return Response.json({ text: ' 记一笔早餐 ' })
      })
      globalThis.fetch = upstream as typeof fetch
      const probe = (cap: string, confirm = true, selection: SpeechSelection = profile, extras = {}) =>
        app.fetch(authenticatedRequest(ctx, '/api/speech/profiles/test/' + cap, {
          method: 'POST', body: { confirm, selection, ...extras },
        }))
      expect((await probe('tts', false)).status).toBe(400)
      expect((await probe('tts', true, { id: profile.id, version: 2 })).status).toBe(409)
      expect((await probe('tts')).status).toBe(200)
      expect((await probe('asr')).status).toBe(200)
      expect((await probe('tts', true, profile, { text: 'private note', preview: 'en' })).status).toBe(400)
      expect((await probe('asr', true, profile, { preview: 'en' })).status).toBe(400)
      for (const extras of [
        { voiceId: 'alternate' },
        { preview: 'en', voiceId: null },
        { preview: 'en', voiceId: 'x'.repeat(101) },
        { preview: 'en', voiceId: 'line\nbreak' },
        ...['model', 'baseURL', 'apiKey', 'provider', 'text'].map(field => ({ preview: 'en', [field]: 'forbidden' })),
      ]) expect((await probe('tts', true, profile, extras)).status).toBe(400)
      expect((await probe('asr', true, profile, { voiceId: 'alternate' })).status).toBe(400)
      const preview = await probe('tts', true, profile, { preview: 'en', voiceId: 'custom preview voice' })
      expect(preview.status).toBe(200)
      expect(preview.headers.get('cache-control')).toBe('no-store')
      expect(preview.headers.get('content-type')).toBe('audio/mpeg')
      expect(Buffer.from(await preview.arrayBuffer())).toEqual(Buffer.from(audio))
      expect(JSON.parse(String(upstream.mock.calls[0]?.[1].body)).voice).toBe(input.ttsVoice)
      expect(JSON.parse(String(upstream.mock.calls[2]?.[1].body))).toMatchObject({
        model: input.ttsModel, voice: 'custom preview voice',
        input: 'Hello, and welcome to Nuvyn. Every note leaves a little trace of life.',
      })
      expect(db.prepare('SELECT tts_voice, version FROM speech_profiles WHERE id = ?').get(profile.id))
        .toEqual({ tts_voice: input.ttsVoice, version: profile.version })
      expect((await app.fetch(authenticatedRequest(ctx, '/api/speech/tts/synthesize', {
        method: 'POST', body: { ...segment('private', profile), voiceId: 'alternate' },
      }))).status).toBe(400)
      const upload = new FormData()
      upload.set('file', new Blob([audio], { type: 'audio/mpeg' }), 'voice.mp3')
      const result = await authenticatedApp().request('/api/speech/asr/transcribe', {
        method: 'POST', body: upload, headers: {
          'X-Nuvyn-Speech-Profile': profile.id, 'X-Nuvyn-Speech-Version': String(profile.version),
        },
      })
      expect(result.status).toBe(200)
      expect(await result.json()).toEqual({ text: '记一笔早餐' })
      const tts = await app.fetch(authenticatedRequest(ctx, '/api/speech/tts/synthesize', { method: 'POST', body: segment('private', profile) }))
      expect(tts.status).toBe(403)
      expect((await noteTtsCache.usage(1)).bytes).toBe(0)
      expect(upstream).toHaveBeenCalledTimes(4)
      // Do not disclose in-flight preview audio if another window edited the profile.
      upstream.mockImplementationOnce(async () => {
        saveSpeechProfile(db, { ...input, name: 'Modified during preview', expectedVersion: profile.version }, profile.id)
        return new Response(audio, { headers: { 'content-type': 'audio/mpeg' } })
      })
      const outdated = await probe('tts', true, profile, { preview: 'en', voiceId: 'alternate' })
      expect(outdated.status).toBe(409)
      expect(await outdated.json()).toEqual({ code: 'speech-profile-changed' })
      expect((await noteTtsCache.usage(1)).bytes).toBe(0)
    } finally { closeAuthTestContext(ctx) }
  })
})
