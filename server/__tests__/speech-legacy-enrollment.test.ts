import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { applyMigrations, LATEST_SCHEMA_VERSION } from '../db.js'
import { encryptApiKey } from '../ai/keyEncryption.js'
import { assertStoredMasterKeyCompatibility } from '../ai/settings.js'
import { checkDatabase } from '../migration/database.js'
import { enrollLegacySpeech, skipLegacySpeechEnrollment, SPEECH_ASR_DEFAULT, SPEECH_LEGACY_ENROLLED, SPEECH_TTS_DEFAULT, ttsConsentKey } from '../speech/legacyEnrollment.js'

const master = Buffer.alloc(32, 13)
const ciphertext = encryptApiKey('sk-cp-synthetic-credential', master)
const opened: Database.Database[] = []
function fixture(withConfig = true) {
  const db = new Database(':memory:')
  opened.push(db)
  applyMigrations(db, 72)
  if (withConfig) {
    db.prepare(`INSERT INTO ai_profiles (id,name,provider,encrypted_api_key,base_url,model,created_at,updated_at)
      VALUES ('old','Existing LLM','openai',?,'https://irrelevant.example.test/v1','llm-model',1,1)`).run(ciphertext)
    const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    write.run('ai.speech.profileId', 'old')
    write.run('ai.speech.privacyConsent.v1', '1')
    write.run('ai.speech.voiceId', 'audiobook_female_1')
    write.run('ai.speech.pronunciations.v1', '[]')
  }
  expect(checkDatabase(db, 72)).toBe(72)
  applyMigrations(db, 73)
  expect(checkDatabase(db, 73)).toBe(73)
  applyMigrations(db)
  expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  return db
}
function setting(db: Database.Database, id: string) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(id)
}
afterEach(() => { for (const db of opened.splice(0)) db.close() })
describe('independent speech credential enrollment', () => {
  it('copies verified ciphertext once, preserves the LLM, and transfers only the old TTS destination grant', () => {
    const db = fixture()
    expect(enrollLegacySpeech(db, () => Buffer.from(master))).toEqual({ status: 'ready' })
    expect(enrollLegacySpeech(db, () => undefined)).toEqual({ status: 'ready' })
    const profiles = db.prepare('SELECT * FROM speech_profiles').all()
    expect(profiles).toHaveLength(1)
    const id = String(setting(db, SPEECH_TTS_DEFAULT))
    expect(profiles[0]).toMatchObject({ id, provider: 'minimax', encrypted_api_key: ciphertext,
      base_url: 'https://api.minimaxi.com/v1', tts_model: 'speech-2.8-turbo', tts_voice: 'audiobook_female_1', asr_model: 'asr-1.0' })
    expect(setting(db, SPEECH_ASR_DEFAULT)).toBe(id)
    expect(setting(db, ttsConsentKey(id))).toBe('https://api.minimaxi.com/v1')
    expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'speech.consent.%'").pluck().all()).toEqual([ttsConsentKey(id)])
    expect(setting(db, 'ai.speech.pronunciations.v1')).toBe('[]')
    expect(db.prepare('SELECT model, encrypted_api_key FROM ai_profiles WHERE id = ?').get('old')).toEqual({ model: 'llm-model', encrypted_api_key: ciphertext })
    db.prepare('DELETE FROM ai_profiles WHERE id = ?').run('old')
    expect(() => assertStoredMasterKeyCompatibility(db, master)).not.toThrow()
    expect(() => assertStoredMasterKeyCompatibility(db, Buffer.alloc(32, 15))).toThrow()
    expect(() => assertStoredMasterKeyCompatibility(db, undefined)).toThrow()
  })
  it('leaves the source and completion marker untouched when the key is absent or wrong', () => {
    const db = fixture()
    expect(enrollLegacySpeech(db, () => undefined)).toMatchObject({ status: 'blocked', code: 'master-key-required' })
    expect(enrollLegacySpeech(db, () => Buffer.alloc(32, 9))).toMatchObject({ status: 'blocked', code: 'master-key-invalid' })
    expect(setting(db, SPEECH_LEGACY_ENROLLED)).toBeUndefined()
    expect(db.prepare('SELECT * FROM speech_profiles').all()).toEqual([])
    expect(setting(db, 'ai.speech.profileId')).toBe('old')
    expect(enrollLegacySpeech(db, () => Buffer.from(master))).toEqual({ status: 'ready' })
  })
  it('rejects stale confirmation, preserves all original settings and credentials, and persists the skipped state', () => {
    const db = fixture()
    const missingKey = () => undefined
    const blocked = enrollLegacySpeech(db, missingKey)
    expect(blocked.status).toBe('blocked')
    if (blocked.status !== 'blocked') throw new Error('expected blocker')
    expect(skipLegacySpeechEnrollment(db, blocked.confirmation, () => Buffer.from(master))).toBe(false)
    db.prepare("UPDATE settings SET value = 'male-qn-qingse' WHERE key = 'ai.speech.voiceId'").run()
    expect(skipLegacySpeechEnrollment(db, blocked.confirmation, missingKey)).toBe(false)
    db.prepare("INSERT INTO settings VALUES (?, 'user-choice')").run(SPEECH_TTS_DEFAULT)
    db.prepare("INSERT INTO settings VALUES (?, 'asr-choice')").run(SPEECH_ASR_DEFAULT)
    const source = db.prepare('SELECT * FROM ai_profiles').all()
    const settings = db.prepare('SELECT * FROM settings ORDER BY key').all()
    const fresh = enrollLegacySpeech(db, missingKey)
    if (fresh.status !== 'blocked') throw new Error('expected blocker')
    expect(skipLegacySpeechEnrollment(db, fresh.confirmation, missingKey)).toBe(true)
    expect(skipLegacySpeechEnrollment(db, fresh.confirmation, missingKey)).toBe(true)
    expect(db.prepare('SELECT * FROM ai_profiles').all()).toEqual(source)
    expect(db.prepare('SELECT * FROM settings WHERE key != ? ORDER BY key').all(SPEECH_LEGACY_ENROLLED)).toEqual(settings)
    expect(db.prepare('SELECT * FROM speech_profiles').all()).toEqual([])
    const reopened = new Database(db.serialize())
    opened.push(reopened)
    expect(enrollLegacySpeech(reopened, () => Buffer.from(master))).toEqual({ status: 'skipped' })
    expect(() => assertStoredMasterKeyCompatibility(reopened, undefined)).toThrow()
    expect(() => assertStoredMasterKeyCompatibility(reopened, Buffer.alloc(32, 9))).toThrow()
    expect(() => assertStoredMasterKeyCompatibility(reopened, master)).not.toThrow()
  })
  it('does not overwrite a successfully completed migration', () => {
    const db = fixture()
    const blocked = enrollLegacySpeech(db, () => undefined)
    if (blocked.status !== 'blocked') throw new Error('expected blocker')
    expect(enrollLegacySpeech(db, () => Buffer.from(master))).toEqual({ status: 'ready' })
    expect(skipLegacySpeechEnrollment(db, blocked.confirmation, () => undefined)).toBe(false)
    expect(setting(db, SPEECH_LEGACY_ENROLLED)).toBe('1')
  })
  it('keeps speech disabled for an instance without a legacy selection', () => {
    const db = fixture(false)
    expect(enrollLegacySpeech(db, () => { throw new Error('key access not expected') })).toEqual({ status: 'ready' })
    expect(setting(db, SPEECH_TTS_DEFAULT)).toBeUndefined()
    expect(setting(db, SPEECH_ASR_DEFAULT)).toBeUndefined()
  })
})
