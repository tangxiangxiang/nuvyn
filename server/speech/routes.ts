import { Hono } from 'hono'
import { acquireSpeechAsrSlot, createSpeechAsrRoutes, SPEECH_ASR_TIMEOUT_MS } from './asrRoutes.js'
import { bodyLimit } from 'hono/body-limit'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { normalizeSpeechVoiceId, SPEECH_PROVIDERS, type SpeechProfileInput, type SpeechSelection } from '../../shared/speechProtocol.js'
import { matchSpeechPronunciations, SpeechPronunciationError, SPEECH_PRONUNCIATION_LIMITS } from '../../shared/speechPronunciations.js'
import { AiKeyConfigurationError } from '../ai/settings.js'
import { getDb } from '../db.js'
import { acquireNoteTtsSlot, validateNoteSpeechText } from './tts.js'
import { noteTtsCache } from './cache.js'
import { readSpeechPronunciations, saveSpeechPronunciations, resetCorruptSpeechPronunciations } from './pronunciations.js'
import { deleteSpeechProfile, listSpeechProfiles, saveSpeechProfile, setSpeechDefault, setTtsConsent, SpeechError, speechOffer, speechProbeRuntime, speechRuntime } from './profiles.js'
import { skipLegacySpeechEnrollment } from './legacyEnrollment.js'
import { speechProviders } from './providers/index.js'
import { SpeechProviderError } from './providerError.js'
import { speechProbeAudio } from './probeAudio.js'
import { validCachedMp3 } from './mp3.js'
import { NoteTtsError, NOTE_TTS_LIMITS } from './ttsLimits.js'

function readSpeechSelection(value: unknown): SpeechSelection {
  const v = value as Partial<SpeechSelection> | null
  if (!v || typeof v !== 'object' || typeof v.id !== 'string' || !v.id || v.id.length > 100
    || !Number.isSafeInteger(v.version) || v.version! <= 0) throw new SpeechError('speech-selection-invalid')
  return { id: v.id, version: v.version! }
}

const routes = new Hono<{ Variables: { authUser: { id: number } } }>()

routes.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  if (!c.get('authUser')?.id) return c.json({ code: 'auth-session-required' }, 401)
  await next()
})
routes.onError((error, c) => {
  if (error instanceof NoteTtsError && error.retryAfterSeconds) c.header('Retry-After', String(error.retryAfterSeconds))
  if (error instanceof SpeechError || error instanceof NoteTtsError || error instanceof SpeechProviderError) return c.json({ code: error.code }, error.status as ContentfulStatusCode)
  if (error instanceof AiKeyConfigurationError) return c.json({ code: error.code }, 503)
  if (error instanceof SpeechPronunciationError) return c.json({ code: error.code }, c.req.method === 'PUT' ? 400 : 503)
  if (error instanceof SyntaxError || error instanceof TypeError) return c.json({ code: 'speech-request-invalid' }, 400)
  return c.json({ code: 'speech-operation-failed' }, 500)
})

const jsonLimit = bodyLimit({ maxSize: NOTE_TTS_LIMITS.requestBodyBytes, onError: c => c.json({ code: 'tts-request-too-large' }, 413) })
routes.get('/profiles', c => c.json(listSpeechProfiles(getDb())))
routes.post('/legacy-enrollment/skip', jsonLimit, async c => {
  const body = await c.req.json()
  if (body?.confirm !== true || typeof body.expected !== 'string' || !/^[a-f0-9]{64}$/.test(body.expected)) {
    throw new SpeechError('speech-request-invalid')
  }
  const db = getDb()
  const owner = db.prepare('SELECT owner_user_id FROM auth_instance WHERE id = 1').pluck().get()
  if (owner !== c.get('authUser').id) throw new SpeechError('auth-owner-required', 403)
  if (!skipLegacySpeechEnrollment(db, body.expected)) throw new SpeechError('speech-enrollment-changed', 409)
  return c.json(listSpeechProfiles(db))
})
routes.post('/profiles', jsonLimit, async c => c.json(saveSpeechProfile(getDb(), await c.req.json<SpeechProfileInput>()), 201))
routes.put('/profiles/:id', jsonLimit, async c => c.json(saveSpeechProfile(getDb(), await c.req.json<SpeechProfileInput>(), c.req.param('id'))))
routes.delete('/profiles/:id', jsonLimit, async c => {
  const body = await c.req.json()
  deleteSpeechProfile(getDb(), readSpeechSelection({ id: c.req.param('id'), version: body?.version }), body?.disableDefaults === true)
  return c.json({ deleted: true })
})
routes.put('/settings/:capability', jsonLimit, async c => {
  const cap = c.req.param('capability')
  const body = await c.req.json()
  if ((cap !== 'tts' && cap !== 'asr') || !body || !(body.expectedId === null || typeof body.expectedId === 'string')) {
    throw new SpeechError('speech-request-invalid')
  }
  setSpeechDefault(getDb(), cap, body.selection === null ? null : readSpeechSelection(body.selection), body.expectedId)
  return c.json(listSpeechProfiles(getDb()))
})
routes.get('/offer/:capability', c => {
  const cap = c.req.param('capability')
  if (cap !== 'tts' && cap !== 'asr') throw new SpeechError('speech-request-invalid')
  return c.json(speechOffer(getDb(), cap))
})
routes.put('/tts/consent', jsonLimit, async c => {
  const body = await c.req.json()
  if (typeof body?.consent !== 'boolean') throw new SpeechError('speech-request-invalid')
  setTtsConsent(getDb(), readSpeechSelection(body.selection), body.consent)
  return c.json({ consent: body.consent })
})
routes.get('/pronunciations', c => c.json(readSpeechPronunciations(getDb())))
routes.put('/pronunciations', bodyLimit({ maxSize: SPEECH_PRONUNCIATION_LIMITS.bodyBytes, onError: c => c.json({ code: 'tts-request-too-large' }, 413) }),
  async c => c.json(saveSpeechPronunciations(getDb(), await c.req.json())))
routes.post('/pronunciations/reset', c => {
  try { return c.json(resetCorruptSpeechPronunciations(getDb())) }
  catch { return c.json({ code: 'tts-pronunciations-reset-failed' }, 409) }
})
routes.get('/cache', async c => c.json(await noteTtsCache.usage(c.get('authUser').id)))
routes.delete('/cache', async c => c.json(await noteTtsCache.clear(c.get('authUser').id)))
routes.post('/tts/check', jsonLimit, async c => {
  const body = await c.req.json()
  speechRuntime(getDb(), 'tts', readSpeechSelection(body?.selection))
  return c.json({ ready: true })
})
routes.post('/tts/synthesize', jsonLimit, async c => {
  const body = await c.req.json()
  if (typeof body?.text !== 'string' || Object.keys(body).some(key => key !== 'text' && key !== 'selection')) throw new SpeechError('tts-invalid-request')
  const selection = readSpeechSelection(body.selection)
  const text: string = body.text
  validateNoteSpeechText(text)
  const db = getDb()
  const runtime = speechRuntime(db, 'tts', selection)
  const entries = SPEECH_PROVIDERS[runtime.provider].pronunciationDictionary
    ? matchSpeechPronunciations(text, readSpeechPronunciations(db)) : []
  const adapter = speechProviders[runtime.provider]
  const { parameters, generate } = adapter.prepareSynthesis(runtime.ttsModel!, runtime.ttsVoice!, entries)
  const user = c.get('authUser')
  const identity = { profileId: runtime.id, profileVersion: runtime.version, baseURL: runtime.baseURL, provider: runtime.provider }
  const audio = await noteTtsCache.get(user.id, text, c.req.raw.signal, parameters, identity, async signal => {
    const release = acquireNoteTtsSlot(String(user.id))
    try {
      speechRuntime(db, 'tts', selection)
      const bytes = await generate(runtime, text, signal)
      speechRuntime(db, 'tts', selection)
      return bytes
    } finally { release() }
  })
  speechRuntime(db, 'tts', selection)
  return c.body(new Uint8Array(audio), 200, { 'Content-Type': 'audio/mpeg', 'X-Content-Type-Options': 'nosniff' })
})

routes.post('/profiles/test/:capability', jsonLimit, async c => {
  const cap = c.req.param('capability')
  const body = await c.req.json()
  const preview = cap === 'tts' && (body?.preview === 'zh' || body?.preview === 'en')
  if ((cap !== 'tts' && cap !== 'asr') || body?.confirm !== true || (body.preview !== undefined && !preview)
    || (body.voiceId !== undefined && !preview)
    || Object.keys(body).some(key => key !== 'selection' && key !== 'confirm' && key !== 'preview' && key !== 'voiceId')) {
    throw new SpeechError('speech-request-invalid')
  }
  const db = getDb()
  const user = c.get('authUser')
  if (db.prepare('SELECT owner_user_id FROM auth_instance WHERE id = 1').pluck().get() !== user.id) {
    throw new SpeechError('auth-owner-required', 403)
  }
  const selection = readSpeechSelection(body.selection)
  const runtime = speechProbeRuntime(db, cap, selection)
  const voiceId = body.voiceId === undefined ? runtime.ttsVoice : normalizeSpeechVoiceId(body.voiceId, runtime.provider)
  if (cap === 'tts' && !voiceId) throw new SpeechError('speech-request-invalid')
  const adapter = speechProviders[runtime.provider]
  const release = cap === 'tts' ? acquireNoteTtsSlot(String(user.id)) : acquireSpeechAsrSlot()
  if (!release) throw new SpeechError('ledger-voice-busy', 429)
  const timeout = AbortSignal.timeout(cap === 'tts' ? NOTE_TTS_LIMITS.requestTimeoutMs : SPEECH_ASR_TIMEOUT_MS)
  const signal = AbortSignal.any([c.req.raw.signal, timeout])
  try {
    signal.throwIfAborted()
    let audio: Uint8Array | undefined
    if (cap === 'tts') {
      const { generate } = adapter.prepareSynthesis(runtime.ttsModel!, voiceId!, [])
      const sample = !preview ? '你好，欢迎使用 Nuvyn。' : body.preview === 'en'
        ? 'Hello, and welcome to Nuvyn. Every note leaves a little trace of life.'
        : '你好，欢迎使用 Nuvyn。愿每一次记录，都能留下生活的痕迹。'
      audio = await generate(runtime, sample, signal)
      if (!validCachedMp3(audio)) throw new SpeechError('tts-invalid-audio', 502)
    } else {
      const transcript = await adapter.transcribe(speechProbeAudio(), 'audio/mpeg', { ...runtime, asrModel: runtime.asrModel! }, signal)
      if (!transcript) throw new SpeechError('ledger-voice-no-transcript', 422)
    }
    signal.throwIfAborted()
    speechProbeRuntime(db, cap, selection)
    if (preview && audio) return c.body(new Uint8Array(audio), 200, { 'Content-Type': 'audio/mpeg', 'X-Content-Type-Options': 'nosniff' })
    return c.json({ ready: true })
  } catch (error) {
    if (c.req.raw.signal.aborted) throw new SpeechError('speech-test-cancelled', 408)
    if (timeout.aborted) throw new SpeechError('speech-test-timeout', 504)
    if (error instanceof SpeechError || error instanceof SpeechProviderError || error instanceof NoteTtsError) throw error
    throw new SpeechError('speech-provider-error', 502)
  } finally { release() }
})

routes.route('/asr/transcribe', createSpeechAsrRoutes())

export default routes
