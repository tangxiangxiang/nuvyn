import { LEDGER_VOICE_MAX_SECONDS, LEDGER_VOICE_WAV_SAMPLE_RATE as sampleRate } from '../../../shared/ledgerVoice'

/** Decode a browser-native recording in memory to a real mono PCM WAV, not a renamed Blob. */
export async function ledgerVoiceWav(recording: Blob, signal: AbortSignal): Promise<Blob> {
  const bytes = await recording.arrayBuffer()
  signal.throwIfAborted()
  // decodeAudioData resamples decoded samples to the context's sample rate.
  // No rendering, audio output, upload, or file-system access happens here.
  const audio = await new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(bytes)
  signal.throwIfAborted()
  if (!audio.length || audio.duration > LEDGER_VOICE_MAX_SECONDS + 1 || !audio.numberOfChannels) {
    throw new Error('Invalid decoded recording')
  }
  const samples = Math.min(audio.length, LEDGER_VOICE_MAX_SECONDS * sampleRate)
  const dataBytes = samples * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const tag = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) view.setUint8(offset + index, text.charCodeAt(index))
  }
  tag(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, dataBytes, true)
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index))
  for (let index = 0; index < samples; index++) {
    const mean = channels.reduce((sum, channel) => sum + channel[index]!, 0) / channels.length
    const sample = Math.max(-1, Math.min(1, mean))
    view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
  }
  return new Blob([buffer], { type: 'audio/wav' })
}
