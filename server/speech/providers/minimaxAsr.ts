import { LEDGER_BOOKKEEPING_INPUT_LIMIT } from '../../../shared/ledgerBookkeeping.js'
import { LEDGER_VOICE_MAX_SECONDS, ledgerVoiceFormats, type LedgerVoiceMime } from '../../../shared/ledgerVoice.js'

const responseLimit = 16 * 1024

async function readResult(response: Response): Promise<unknown> {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > responseLimit) {
    await response.body?.cancel()
    throw new Error('ASR response unavailable')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let result = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(result + decoder.decode()) as unknown
      size += value.byteLength
      if (size > responseLimit) {
        await reader.cancel()
        throw new Error('ASR response too large')
      }
      result += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export async function transcribeMiniMaxAudio(
  audio: Blob, mime: LedgerVoiceMime, runtime: { baseURL: string; apiKey: string; asrModel: string }, signal: AbortSignal, fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const body = new FormData()
  body.append('model', runtime.asrModel)
  body.append('response_format', 'json')
  body.append('file', audio, `recording.${ledgerVoiceFormats[mime]}`)
  signal.throwIfAborted()
  const response = await fetchImpl(`${runtime.baseURL}/speech_to_text`, {
    method: 'POST', headers: { Authorization: `Bearer ${runtime.apiKey}` }, body, signal, redirect: 'error',
  })
  const result = record(await readResult(response))
  signal.throwIfAborted()
  // Documented JSON success has no envelope; if the gateway supplies a
  // business status, it must explicitly indicate success.
  if (!result || ('base_resp' in result && record(result.base_resp)?.status_code !== 0)
    || ('status_code' in result && result.status_code !== 0) || 'error' in result) {
    throw new Error('ASR business error')
  }
  const transcript = typeof result.text === 'string' ? result.text.trim() : ''
  return typeof result.duration === 'number' && Number.isFinite(result.duration)
    && result.duration > 0 && result.duration <= LEDGER_VOICE_MAX_SECONDS + 1
    && transcript.length > 0 && transcript.length <= LEDGER_BOOKKEEPING_INPUT_LIMIT
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(transcript) ? transcript : null
}
