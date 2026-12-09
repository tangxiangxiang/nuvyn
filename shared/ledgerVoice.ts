// Only formats MiniMax documents for file transcription are offered. An MP4
// audio container is sent as .m4a. WebM is never uploaded; the client
// may decode it locally and send a new PCM WAV file.
export const LEDGER_VOICE_PATH = '/api/ledger/bookkeeping/transcribe'
export const LEDGER_VOICE_MAX_BYTES = 1024 * 1024
export const LEDGER_VOICE_MAX_SECONDS = 30
export const LEDGER_VOICE_WAV_SAMPLE_RATE = 16_000

export const ledgerVoiceFormats = {
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
} as const

export type LedgerVoiceMime = keyof typeof ledgerVoiceFormats

export function ledgerVoiceMime(value: string): LedgerVoiceMime | null {
  const [type, ...parameters] = value.toLowerCase().split(';').map(item => item.trim())
  const parameter = parameters.find(item => item.startsWith('codecs='))
  const codec = parameter?.slice('codecs='.length).replace(/^"|"$/g, '')
  if (type === 'audio/mp4' && (!parameter || codec === 'mp4a.40.2')) return type
  if (type === 'audio/ogg' && (!parameter || codec === 'opus')) return type
  return (type === 'audio/mpeg' || type === 'audio/wav') && !parameter ? type : null
}
