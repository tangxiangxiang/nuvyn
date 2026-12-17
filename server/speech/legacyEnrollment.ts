import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { DEFAULT_SPEECH_VOICE, isSpeechVoiceId, MINIMAX_ASR_MODEL, MINIMAX_SPEECH_BASE_URL, MINIMAX_TTS_MODEL } from '../../shared/speechProtocol.js'
import { decryptApiKey, isEncryptedFormat } from '../ai/keyEncryption.js'
import { AiKeyConfigurationError, resolveExistingMasterKey } from '../ai/settings.js'

export const SPEECH_TTS_DEFAULT = 'speech.active.ttsProfileId'
export const SPEECH_ASR_DEFAULT = 'speech.active.asrProfileId'
export const SPEECH_LEGACY_ENROLLED = 'speech.legacyEnrolled.v1'
export const ttsConsentKey = (id: string) => `speech.consent.tts.${id}`

type BlockedCode = 'legacy-profile-missing' | 'stored-key-invalid' | 'master-key-required' | 'master-key-invalid'
const confirmationKey = randomBytes(32)
export type LegacySpeechEnrollment = { status: 'ready' | 'skipped' } | {
  status: 'blocked'
  code: BlockedCode
  confirmation: string
}

export function enrollLegacySpeech(db: Database, resolveKey = resolveExistingMasterKey): LegacySpeechEnrollment {
  return legacySpeechEnrollment(db, resolveKey)!
}

export function skipLegacySpeechEnrollment(db: Database, expected: string, resolveKey = resolveExistingMasterKey): boolean {
  return legacySpeechEnrollment(db, resolveKey, expected)?.status === 'skipped'
}

/** Move only verified ciphertext. Never use the LLM endpoint/model, and never
 * create a replacement key or promote a TTS grant to an ASR grant. */
function legacySpeechEnrollment(db: Database, resolveKey: typeof resolveExistingMasterKey, expected?: string): LegacySpeechEnrollment | null {
  return db.transaction((): LegacySpeechEnrollment | null => {
    const reads = db.prepare('SELECT value FROM settings WHERE key = ?').pluck()
    const get = (name: string) => reads.get(name) as string | undefined
    const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    const disposition = get(SPEECH_LEGACY_ENROLLED)
    if (disposition === '1') return { status: 'ready' }
    if (disposition === 'skipped') return { status: 'skipped' }

    const oldId = get('ai.speech.profileId')
    if (oldId) {
      const old = db.prepare('SELECT encrypted_api_key, updated_at FROM ai_profiles WHERE id = ?').get(oldId) as
        | { encrypted_api_key: string; updated_at: number }
        | undefined
      const blocked = (code: BlockedCode): LegacySpeechEnrollment | null => {
        // Bound to these exact inputs and this process; never expose credentials.
        const confirmation = createHmac('sha256', confirmationKey).update(JSON.stringify([
          code, oldId, old, get('ai.speech.voiceId'), get('ai.speech.privacyConsent.v1'),
        ])).digest('hex')
        if (expected === undefined) return { status: 'blocked', code, confirmation }
        if (expected !== confirmation) return null
        set.run(SPEECH_LEGACY_ENROLLED, 'skipped')
        return { status: 'skipped' }
      }
      if (!old?.encrypted_api_key) return blocked('legacy-profile-missing')
      if (!isEncryptedFormat(old.encrypted_api_key)) return blocked('stored-key-invalid')
      let key: Buffer | undefined
      try { key = resolveKey() } catch (error) {
        if (!(error instanceof AiKeyConfigurationError)) throw error
        return blocked('master-key-required')
      }
      if (!key) return blocked('master-key-required')
      // A changed LLM key may no longer pass the previous speech runtime.
      let credentialStatus: 'valid' | 'stored-key-invalid' | 'master-key-invalid'
      try {
        credentialStatus = decryptApiKey(old.encrypted_api_key, key).startsWith('sk-cp') ? 'valid' : 'stored-key-invalid'
      } catch {
        credentialStatus = 'master-key-invalid'
      } finally { key.fill(0) }
      if (credentialStatus !== 'valid') return blocked(credentialStatus)

      if (expected !== undefined) return null
      const id = randomUUID()
      const now = Date.now()
      const voice = get('ai.speech.voiceId')
      db.prepare(`INSERT INTO speech_profiles
        (id, name, provider, encrypted_api_key, base_url, tts_model, tts_voice, asr_model, created_at, updated_at)
        VALUES (?, 'MiniMax', 'minimax', ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, old.encrypted_api_key, MINIMAX_SPEECH_BASE_URL, MINIMAX_TTS_MODEL,
          isSpeechVoiceId(voice) ? voice : DEFAULT_SPEECH_VOICE, MINIMAX_ASR_MODEL, now, now)
      if (get(SPEECH_TTS_DEFAULT) === undefined) set.run(SPEECH_TTS_DEFAULT, id)
      if (get(SPEECH_ASR_DEFAULT) === undefined) set.run(SPEECH_ASR_DEFAULT, id)
      if (get('ai.speech.privacyConsent.v1') === '1') set.run(ttsConsentKey(id), MINIMAX_SPEECH_BASE_URL)
    }
    if (expected !== undefined) return null
    set.run(SPEECH_LEGACY_ENROLLED, '1')
    return { status: 'ready' }
  }).immediate()
}
