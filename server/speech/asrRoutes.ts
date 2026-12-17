import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { LEDGER_VOICE_MAX_BYTES, ledgerVoiceMime } from '../../shared/ledgerVoice.js'
import { hasLedgerAudioHeader } from './asr.js'
import type { SpeechSelection } from '../../shared/speechProtocol.js'
import { SpeechError, speechRuntime } from './profiles.js'
import { speechProviders } from './providers/index.js'
import { SpeechProviderError } from './providerError.js'
import { getDb } from '../db.js'

type AsrRuntime = { provider: keyof typeof speechProviders; baseURL: string; apiKey: string; asrModel: string }
function resolveAsr(selection: SpeechSelection): AsrRuntime {
  const profile = speechRuntime(getDb(), 'asr', selection)
  if (!profile.asrModel) throw new SpeechError('speech-profile-unconfigured', 503)
  return { ...profile, asrModel: profile.asrModel }
}

export const SPEECH_ASR_TIMEOUT_MS = 20_000
let active = false
export function acquireSpeechAsrSlot() {
  if (active) return null
  active = true
  return () => { active = false }
}

export function createSpeechAsrRoutes({
  resolve = resolveAsr,
  transcribe = (audio: Blob, mime: import('../../shared/ledgerVoice.js').LedgerVoiceMime, runtime: AsrRuntime, signal: AbortSignal) =>
    speechProviders[runtime.provider].transcribe(audio, mime, runtime, signal),
  timeoutMs = SPEECH_ASR_TIMEOUT_MS,
} = {}) {
  const routes = new Hono()
  const limit = bodyLimit({
    maxSize: LEDGER_VOICE_MAX_BYTES + 2048,
    onError: c => c.json({ code: 'ledger-voice-too-large' }, 413),
  })
  // The app only has one authenticated owner. Hold the slot while accepting
  // the body too, so other tabs cannot buffer parallel audio uploads.
  routes.post('/', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const release = acquireSpeechAsrSlot()
    if (!release) return c.json({ code: 'ledger-voice-busy' }, 429)
    try { await next() } finally { release() }
  }, limit, async (c) => {
    if (!/^multipart\/form-data\s*;/i.test(c.req.header('content-type') ?? '')) {
      return c.json({ code: 'ledger-voice-format' }, 415)
    }
    const data = await c.req.formData().catch(() => null)
    const file = data?.get('file')
    if (!data || [...data.keys()].length !== 1 || !(file instanceof Blob) || !file.size) {
      return c.json({ code: 'ledger-voice-empty' }, 400)
    }
    if (file.size > LEDGER_VOICE_MAX_BYTES) return c.json({ code: 'ledger-voice-too-large' }, 413)
    const mime = ledgerVoiceMime(file.type)
    if (!mime || !await hasLedgerAudioHeader(file, mime)) return c.json({ code: 'ledger-voice-format' }, 415)
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = AbortSignal.any([c.req.raw.signal, timeout])
    const selected = { id: c.req.header('X-Nuvyn-Speech-Profile') ?? '', version: Number(c.req.header('X-Nuvyn-Speech-Version')) }
    try {
      signal.throwIfAborted()
      const audio = file.slice(0, file.size, mime)
      if (!selected.id || selected.id.length > 100 || !Number.isSafeInteger(selected.version) || selected.version <= 0) {
        return c.json({ code: 'ledger-voice-profile-changed' }, 409)
      }
      const runtime = resolve(selected)
      const text = await transcribe(audio, mime, runtime, signal)
      resolve(selected)
      signal.throwIfAborted()
      if (!text) return c.json({ code: 'ledger-voice-no-transcript' }, 422)
      return c.json({ text })
    } catch (error) {
      if (error instanceof SpeechError) return error.code === 'speech-profile-changed'
        ? c.json({ code: 'ledger-voice-profile-changed' }, 409) : c.json({ code: 'ledger-voice-unconfigured' }, 503)
      if (timeout.aborted) return c.json({ code: 'ledger-voice-timeout' }, 504)
      if (c.req.raw.signal.aborted) return c.json({ code: 'ledger-voice-cancelled' }, 408)
      if (error instanceof SpeechProviderError) return c.json({ code: error.code }, error.status === 429 ? 429 : error.status === 504 ? 504 : 502)
      return c.json({ code: 'ledger-voice-failed' }, 502)
    }
  })
  return routes
}
