import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { DEFAULT_SPEECH_VOICE, isSpeechVoiceId } from '../../shared/speechProtocol.js'
import { decryptApiKey, isEncryptedFormat } from '../ai/keyEncryption.js'
import { AiKeyConfigurationError, resolveExistingMasterKey } from '../ai/settings.js'
import { MINIMAX_ASR_MODEL, MINIMAX_SPEECH_BASE_URL, MINIMAX_TTS_MODEL } from '../../shared/speechProtocol.js'

export const SPEECH_TTS_DEFAULT = 'speech.active.ttsProfileId'
export const SPEECH_ASR_DEFAULT = 'speech.active.asrProfileId'
export const SPEECH_LEGACY_ENROLLED = 'speech.legacyEnrolled.v1'
export const ttsConsentKey = (id: string) => `speech.consent.tts.${id}`

export type LegacySpeechEnrollment = { status: 'ready' } | {
  status: 'blocked'
  code: 'legacy-profile-missing' | 'stored-key-invalid' | 'master-key-required' | 'master-key-invalid'
}

/** Move only verified ciphertext. Never use the LLM endpoint/model, and never
 * create a replacement key or promote a TTS grant to an ASR grant. */
export function enrollLegacySpeech(db: Database, resolveKey = resolveExistingMasterKey): LegacySpeechEnrollment {
  return db.transaction((): LegacySpeechEnrollment => {
    const reads = db.prepare('SELECT value FROM settings WHERE key = ?').pluck()
    const get = (name: string) => reads.get(name) as string | undefined
    const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    if (get(SPEECH_LEGACY_ENROLLED) === '1') return { status: 'ready' }

    const oldId = get('ai.speech.profileId')
    if (oldId) {
      const old = db.prepare('SELECT encrypted_api_key FROM ai_profiles WHERE id = ?').get(oldId) as { encrypted_api_key: string } | undefined
      if (!old?.encrypted_api_key) return { status: 'blocked', code: 'legacy-profile-missing' }
      if (!isEncryptedFormat(old.encrypted_api_key)) return { status: 'blocked', code: 'stored-key-invalid' }
      let key: Buffer | undefined
      try { key = resolveKey() } catch (error) {
        if (!(error instanceof AiKeyConfigurationError)) throw error
        return { status: 'blocked', code: 'master-key-required' }
      }
      if (!key) return { status: 'blocked', code: 'master-key-required' }
      try {
        // An edited LLM key may no longer have passed the previous runtime.
        // Do not silently activate a previously unusable configuration.
        if (!decryptApiKey(old.encrypted_api_key, key).startsWith('sk-cp')) return { status: 'blocked', code: 'stored-key-invalid' }
      } catch {
        return { status: 'blocked', code: 'master-key-invalid' }
      } finally { key.fill(0) }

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
    set.run(SPEECH_LEGACY_ENROLLED, '1')
    return { status: 'ready' }
  }).immediate()
}
