import { TTS_AUDIO_MAX_BYTES } from './ttsLimits.js'

/** Basic MPEG frame validation, including optional bounded ID3v2 header. Not a decoder. */
export function validCachedMp3(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes.length > TTS_AUDIO_MAX_BYTES) return false
  let offset = 0
  if (Buffer.from(bytes.subarray(0, 3)).toString() === 'ID3') {
    if (bytes.length < 10 || bytes[3]! < 2 || bytes[3]! > 4) return false
    const size = bytes.subarray(6, 10)
    if (size.some((n) => n > 127)) return false
    offset = 10 + size.reduce((n, part) => n * 128 + part, 0) + (bytes[5]! & 0x10 ? 10 : 0)
  }
  const a = bytes[offset], b = bytes[offset + 1], c = bytes[offset + 2]
  if (a !== 255 || b === undefined || c === undefined || (b & 224) !== 224) return false
  const version = (b >> 3) & 3
  if (version === 1 || (b & 6) !== 2) return false // Layer III only
  const rateIndex = (c >> 2) & 3, bitrateIndex = c >> 4
  if (rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) return false
  const bitrate = (version === 3
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[bitrateIndex]!
  const rate = [44100, 48000, 32000][rateIndex]! / (version === 3 ? 1 : version === 2 ? 2 : 4)
  return bytes.length - offset >= Math.floor((version === 3 ? 144000 : 72000) * bitrate / rate) + ((c >> 1) & 1)
}
