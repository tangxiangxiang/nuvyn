import { SpeechProviderError } from '../providerError.js'
import { LEDGER_BOOKKEEPING_INPUT_LIMIT } from '../../../shared/ledgerBookkeeping.js'
import { ledgerVoiceFormats, type LedgerVoiceMime } from '../../../shared/ledgerVoice.js'
import { validCachedMp3 } from '../mp3.js'
import { NOTE_TTS_LIMITS, NoteTtsError, TTS_AUDIO_MAX_BYTES } from '../ttsLimits.js'

type Destination = { baseURL: string; apiKey: string }
export type OpenAiTtsParameters = { model: string; voice: string; response_format: 'mp3' }
export const openAiTtsOptions = (model: string, voice: string): OpenAiTtsParameters => ({ model, voice, response_format: 'mp3' })

async function readLimited(response: Response, limit: number, invalid: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new SpeechProviderError(invalid, 502)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new SpeechProviderError(invalid, 502)
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

function contentType(response: Response) {
  return response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}
async function checkStatus(response: Response) {
  if (response.ok) return
  const status = response.status
  let code: unknown
  if ((status === 400 || status === 404 || status === 422) && contentType(response) === 'application/json') {
    try { code = JSON.parse(new TextDecoder().decode(await readLimited(response, 4096, 'speech-provider-error')))?.error?.code }
    catch { /* Do not propagate upstream error text. */ }
  } else await response.body?.cancel()
  if (status === 401 || status === 403) throw new SpeechProviderError('speech-provider-credentials', 502)
  if (status === 429) throw new SpeechProviderError('speech-provider-rate-limited', 429)
  if (code === 'model_not_found' || code === 'unsupported_model') throw new SpeechProviderError('speech-provider-model', 502)
  if (code === 'invalid_voice' || code === 'voice_not_found') throw new SpeechProviderError('speech-provider-voice', 502)
  if (status >= 500) throw new SpeechProviderError('speech-provider-unavailable', 502)
  throw new SpeechProviderError('speech-provider-error', 502)
}

export async function synthesizeOpenAiSpeech(runtime: Destination, input: string, parent: AbortSignal,
  fetchImpl: typeof fetch, parameters: OpenAiTtsParameters): Promise<Uint8Array> {
  const timeout = AbortSignal.timeout(NOTE_TTS_LIMITS.requestTimeoutMs)
  const signal = AbortSignal.any([parent, timeout])
  try {
    signal.throwIfAborted()
    const response = await fetchImpl(`${runtime.baseURL}/audio/speech`, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${runtime.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...parameters, input }),
    })
    await checkStatus(response)
    if (!['audio/mpeg', 'audio/mp3', 'application/octet-stream'].includes(contentType(response))) {
      await response.body?.cancel()
      throw new SpeechProviderError('tts-invalid-audio', 502)
    }
    const audio = await readLimited(response, TTS_AUDIO_MAX_BYTES, 'tts-upstream-too-large')
    if (!validCachedMp3(audio)) throw new SpeechProviderError('tts-invalid-audio', 502)
    signal.throwIfAborted()
    return audio
  } catch (error) {
    if (parent.aborted) throw new NoteTtsError('tts-cancelled', 'Speech request was cancelled', 499)
    if (timeout.aborted) throw new NoteTtsError('tts-timeout', 'Speech generation timed out', 504)
    if (error instanceof SpeechProviderError) throw error
    throw new SpeechProviderError('speech-provider-unavailable', 502)
  }
}

export async function transcribeOpenAiAudio(audio: Blob, mime: LedgerVoiceMime,
  runtime: Destination & { asrModel: string }, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const body = new FormData()
  body.set('file', audio, `recording.${ledgerVoiceFormats[mime]}`)
  body.set('model', runtime.asrModel)
  body.set('response_format', 'json')
  signal.throwIfAborted()
  let response: Response
  try {
    response = await fetchImpl(`${runtime.baseURL}/audio/transcriptions`, {
      method: 'POST', redirect: 'error', signal, headers: { Authorization: `Bearer ${runtime.apiKey}` }, body,
    })
  } catch {
    signal.throwIfAborted()
    throw new SpeechProviderError('speech-provider-unavailable', 502)
  }
  await checkStatus(response)
  const invalid = () => new SpeechProviderError('speech-provider-invalid-transcript', 502)
  if (contentType(response) !== 'application/json') {
    await response.body?.cancel()
    throw invalid()
  }
  let result: unknown
  try { result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readLimited(response, 16 * 1024, invalid().code))) }
  catch { signal.throwIfAborted(); throw invalid() }
  signal.throwIfAborted()
  if (!result || typeof result !== 'object' || 'error' in result || !('text' in result) || typeof result.text !== 'string') throw invalid()
  const transcript = result.text.trim()
  if (transcript.length > LEDGER_BOOKKEEPING_INPUT_LIMIT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(transcript)) throw invalid()
  return transcript || null
}
