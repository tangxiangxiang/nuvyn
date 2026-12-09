import { LEDGER_BOOKKEEPING_INPUT_LIMIT } from '../../shared/ledgerBookkeeping.js'
import { LEDGER_VOICE_MAX_SECONDS, LEDGER_VOICE_WAV_SAMPLE_RATE, ledgerVoiceFormats, type LedgerVoiceMime } from '../../shared/ledgerVoice.js'

const MINIMAX_ASR_URL = 'https://api.minimaxi.com/v1/speech_to_text'
const responseLimit = 16 * 1024

export async function hasLedgerAudioHeader(audio: Blob, mime: LedgerVoiceMime): Promise<boolean> {
  if (audio.size < 16) return false
  const bytes = Buffer.from(await audio.slice(0, 300).arrayBuffer())
  if (mime === 'audio/mp4') {
    const boxSize = bytes.readUInt32BE(0)
    return boxSize >= 16 && boxSize < audio.size && bytes.toString('ascii', 4, 8) === 'ftyp'
  }
  if (mime === 'audio/wav') {
    // Only accept the fixed-size header emitted by the client-side encoder.
    const payload = audio.size - 44
    return payload > 0 && payload % 2 === 0 && payload <= LEDGER_VOICE_WAV_SAMPLE_RATE * 2 * LEDGER_VOICE_MAX_SECONDS
      && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.readUInt32LE(4) === audio.size - 8
      && bytes.toString('ascii', 8, 16) === 'WAVEfmt ' && bytes.readUInt32LE(16) === 16
      && bytes.readUInt16LE(20) === 1 && bytes.readUInt16LE(22) === 1 && bytes.readUInt32LE(24) === LEDGER_VOICE_WAV_SAMPLE_RATE
      && bytes.readUInt32LE(28) === LEDGER_VOICE_WAV_SAMPLE_RATE * 2 && bytes.readUInt16LE(32) === 2 && bytes.readUInt16LE(34) === 16
      && bytes.toString('ascii', 36, 40) === 'data' && bytes.readUInt32LE(40) === payload
  }
  if (mime === 'audio/ogg') {
    const start = 27 + (bytes[26] ?? 0)
    return bytes.toString('ascii', 0, 4) === 'OggS' && bytes[4] === 0
      && Boolean((bytes[5] ?? 0) & 2) && bytes.toString('ascii', start, start + 8) === 'OpusHead'
  }
  return bytes.toString('ascii', 0, 3) === 'ID3'
    || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe6) === 0xe2)
}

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

export async function transcribeLedgerAudio(
  audio: Blob, mime: LedgerVoiceMime, apiKey: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const body = new FormData()
  body.append('model', 'asr-1.0')
  body.append('response_format', 'json')
  body.append('file', audio, `recording.${ledgerVoiceFormats[mime]}`)
  signal.throwIfAborted()
  const response = await fetchImpl(MINIMAX_ASR_URL, {
    method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body, signal, redirect: 'error',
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
