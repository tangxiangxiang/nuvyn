import { LEDGER_VOICE_MAX_SECONDS, LEDGER_VOICE_WAV_SAMPLE_RATE, type LedgerVoiceMime } from '../../shared/ledgerVoice.js'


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
