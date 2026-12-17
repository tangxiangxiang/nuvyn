import { miniMaxBusinessError, speechHttpError } from '../providerError.js'
import type { SpeechPronunciationEntry } from '../../../shared/speechPronunciations.js'
import { DEFAULT_SPEECH_VOICE } from '../../../shared/speechProtocol.js'
import { NOTE_TTS_LIMITS, NoteTtsError } from '../ttsLimits.js'
import { MINIMAX_TTS_MODEL } from '../../../shared/speechProtocol.js'

// The provider request and persistent cache identity share exactly these settings.
export const MINIMAX_TTS_PARAMETERS = {
  model: MINIMAX_TTS_MODEL,
  stream: false,
  voice_setting: { voice_id: DEFAULT_SPEECH_VOICE, speed: 1, vol: 1, pitch: 0 },
  audio_setting: { sample_rate: 32_000, bitrate: 128_000, format: 'mp3', channel: 1 },
  language_boost: 'Chinese',
  subtitle_enable: false,
} as const

export type MiniMaxTtsParameters = Omit<typeof MINIMAX_TTS_PARAMETERS, 'voice_setting' | 'model'> & {
  model: string
  voice_setting: Omit<typeof MINIMAX_TTS_PARAMETERS.voice_setting, 'voice_id'> & { voice_id: string }
  pronunciation_dict?: { tone: string[] }
}

export function miniMaxTtsOptions(model: string, voice: string, entries: readonly SpeechPronunciationEntry[]): MiniMaxTtsParameters {
  const tone = entries.map(entry => `${entry.text}/${entry.pinyin.split(' ').map(part => `(${part})`).join('')}`)
  return { ...MINIMAX_TTS_PARAMETERS, model, voice_setting: { ...MINIMAX_TTS_PARAMETERS.voice_setting, voice_id: voice },
    ...(tone.length ? { pronunciation_dict: { tone } } : {}) }
}

function linkedTimeout(parent: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(parent?.reason)
  if (parent?.aborted) onAbort()
  else parent?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new DOMException('Request timed out', 'TimeoutError'))
  }, timeoutMs)
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onAbort)
    },
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel()
    throw new NoteTtsError('tts-upstream-too-large', 'Speech provider response exceeded the size limit', 502)
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new NoteTtsError('tts-upstream-too-large', 'Speech provider response exceeded the size limit', 502)
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return text
  } finally {
    reader.releaseLock()
  }
}

function decodeAudioHex(value: unknown): Uint8Array {
  if (typeof value !== 'string' || value.length < 8 || value.length % 2 !== 0
    || value.length > NOTE_TTS_LIMITS.responseHexChars || !/^[0-9a-f]+$/i.test(value)) {
    throw new NoteTtsError('tts-invalid-audio', 'Speech provider returned invalid audio data', 502)
  }
  return Uint8Array.from(Buffer.from(value, 'hex'))
}

function parseProviderResponse(raw: string): { data?: { audio?: unknown }; base_resp?: { status_code?: unknown } } {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid object')
    return parsed as { data?: { audio?: unknown }; base_resp?: { status_code?: unknown } }
  } catch {
    throw speechHttpError(400)
  }
}

export async function synthesizeMiniMaxSpeech(
  runtime: { baseURL: string; apiKey: string },
  text: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  parameters: MiniMaxTtsParameters = MINIMAX_TTS_PARAMETERS,
): Promise<Uint8Array> {
  const request = linkedTimeout(signal, NOTE_TTS_LIMITS.requestTimeoutMs)
  try {
    if (signal?.aborted) throw new NoteTtsError('tts-cancelled', 'Speech request was cancelled', 499)
    let response: Response
    try {
      response = await fetchImpl(`${runtime.baseURL}/t2a_v2`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${runtime.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ...parameters, text }),
        signal: request.signal,
        redirect: 'error',
      })
    } catch {
      if (request.timedOut()) throw new NoteTtsError('tts-timeout', 'Speech generation timed out', 504)
      if (signal?.aborted) throw new NoteTtsError('tts-cancelled', 'Speech request was cancelled', 499)
      throw speechHttpError(502)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      request.signal.throwIfAborted()
      throw speechHttpError(response.status)
    }
    let raw: string
    try {
      raw = await readBoundedText(response, NOTE_TTS_LIMITS.responseHexChars)
    } catch (error) {
      if (error instanceof NoteTtsError) throw error
      if (request.timedOut()) throw new NoteTtsError('tts-timeout', 'Speech generation timed out', 504)
      if (signal?.aborted) throw new NoteTtsError('tts-cancelled', 'Speech request was cancelled', 499)
      throw speechHttpError(502)
    }
    const result = parseProviderResponse(raw)
    if (result.base_resp?.status_code !== 0) throw miniMaxBusinessError(result.base_resp?.status_code, 'tts')
    return decodeAudioHex(result.data?.audio)
  } catch (error) {
    if (signal?.aborted) throw new NoteTtsError('tts-cancelled', 'Speech request was cancelled', 499)
    if (request.timedOut()) throw new NoteTtsError('tts-timeout', 'Speech generation timed out', 504)
    throw error
  } finally {
    request.cleanup()
  }
}
