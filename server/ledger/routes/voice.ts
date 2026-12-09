import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { LEDGER_VOICE_MAX_BYTES, ledgerVoiceMime } from '../../../shared/ledgerVoice.js'
import { hasLedgerAudioHeader, transcribeLedgerAudio } from '../../ai/ledgerAsr.js'
import { aiSpeechRuntime } from '../../ai/profiles.js'
import { getDb } from '../../db.js'

export function createLedgerVoiceRoutes({
  getKey = () => aiSpeechRuntime(getDb()).apiKey,
  transcribe = transcribeLedgerAudio,
  timeoutMs = 20_000,
} = {}) {
  const routes = new Hono()
  const limit = bodyLimit({
    maxSize: LEDGER_VOICE_MAX_BYTES + 2048,
    onError: c => c.json({ code: 'ledger-voice-too-large' }, 413),
  })
  // The app only has one authenticated owner. Hold the slot while accepting
  // the body too, so other tabs cannot buffer parallel audio uploads.
  let active = false
  routes.post('/', async (c, next) => {
    if (active) return c.json({ code: 'ledger-voice-busy' }, 429)
    active = true
    try { await next() } finally { active = false }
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
    let key: string | undefined
    try { key = getKey() } catch { /* Missing or unreadable credential. */ }
    if (!key) return c.json({ code: 'ledger-voice-unconfigured' }, 503)
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = AbortSignal.any([c.req.raw.signal, timeout])
    try {
      signal.throwIfAborted()
      // Discard the client filename and normalize only a validated container's MIME.
      const text = await transcribe(file.slice(0, file.size, mime), mime, key, signal)
      signal.throwIfAborted()
      if (!text) return c.json({ code: 'ledger-voice-no-transcript' }, 422)
      return c.json({ text })
    } catch {
      if (timeout.aborted) return c.json({ code: 'ledger-voice-timeout' }, 504)
      if (c.req.raw.signal.aborted) return c.json({ code: 'ledger-voice-cancelled' }, 408)
      return c.json({ code: 'ledger-voice-failed' }, 502)
    }
  })
  return routes
}
