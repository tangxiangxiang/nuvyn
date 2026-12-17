import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../db.js'
import { createAiProfile, activateAiProfile, deleteAiProfile } from '../ai/profiles.js'
import { deleteSpeechProfile, listSpeechProfiles, normalizeSpeechBaseURL, saveSpeechProfile, setSpeechDefault, setTtsConsent, speechOffer, speechRuntime } from '../speech/profiles.js'
import { DEFAULT_SPEECH_VOICE, isSpeechVoiceId, MINIMAX_VOICE_PRESETS, SPEECH_VOICE_IDS } from '../../shared/speechProtocol.js'
import { noteTtsCacheKey } from '../speech/cache.js'

const tts = { name: 'Reading', provider: 'minimax', baseURL: 'https://read.example.test/v1', apiKey: 'fixture-tts',
  ttsModel: 'test-tts', ttsVoice: 'test_voice', asrModel: null } as const
const asr = { name: 'Recording', provider: 'minimax', baseURL: 'http://127.0.0.1:4830/v1', apiKey: 'fixture-asr',
  ttsModel: null, ttsVoice: null, asrModel: 'test-asr' } as const
let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  applyMigrations(db)
  vi.stubEnv('NUVYN_MASTER_KEY', '5b'.repeat(32))
})
afterEach(() => { db.close(); vi.unstubAllEnvs() })

describe('Speech profile ownership', () => {
  it('keeps the MiniMax recommendation catalog independent of legacy enrollment', () => {
    const { male, female } = MINIMAX_VOICE_PRESETS
    expect(male).toHaveLength(7)
    expect(female).toHaveLength(7)
    const ids = new Set<string>([...male, ...female])
    expect(ids.size).toBe(14)
    expect(SPEECH_VOICE_IDS).toHaveLength(6)
    for (const legacy of SPEECH_VOICE_IDS) expect(ids.has(legacy)).toBe(true)
    expect(isSpeechVoiceId('male-qn-badao')).toBe(false)
    expect(DEFAULT_SPEECH_VOICE).toBe('audiobook_male_1')
  })

  it('selects independent defaults, does not reveal key material and survives changing the LLM', () => {
    const note = saveSpeechProfile(db, tts), recording = saveSpeechProfile(db, { ...asr, provider: 'openai' })
    const llm = createAiProfile(db, { name: 'LLM', provider: 'openai', apiKey: 'llm-fixture' })
    activateAiProfile(db, llm.id)
    expect(() => setSpeechDefault(db, 'tts', recording, null)).toThrow('speech-profile-unconfigured')
    setSpeechDefault(db, 'tts', note, null)
    setSpeechDefault(db, 'asr', recording, null)
    expect(() => speechRuntime(db, 'tts', note)).toThrow('tts-privacy-consent-required')
    setTtsConsent(db, note, true)
    expect(speechRuntime(db, 'tts', note).apiKey).toBe(tts.apiKey)
    expect(speechRuntime(db, 'asr', recording).apiKey).toBe(asr.apiKey)
    deleteAiProfile(db, llm.id, true)
    setSpeechDefault(db, 'tts', null, note.id)
    expect(() => speechOffer(db, 'tts')).toThrow('speech-profile-missing')
    expect(speechOffer(db, 'asr').profile.id).toBe(recording.id)
    expect(JSON.stringify(listSpeechProfiles(db))).not.toMatch(/fixture-(tts|asr)/)
  })

  it('refuses stale edits and uploads, requires new credentials at a new destination and invalidates revoked selections', () => {
    const original = saveSpeechProfile(db, { ...tts, asrModel: 'recognition' })
    setSpeechDefault(db, 'asr', original, null)
    setSpeechDefault(db, 'tts', original, null)
    setTtsConsent(db, original, true)
    const changed = { ...tts, asrModel: 'recognition', baseURL: 'https://new.example.test/v1', expectedVersion: original.version }
    expect(() => saveSpeechProfile(db, { ...changed, apiKey: undefined }, original.id)).toThrow('speech-destination-needs-key')
    const updated = saveSpeechProfile(db, changed, original.id)
    expect(updated.version).toBe(original.version + 1)
    expect(() => speechRuntime(db, 'asr', original)).toThrow('speech-profile-changed')
    expect(() => saveSpeechProfile(db, changed, original.id)).toThrow('speech-profile-changed')
    expect(() => speechRuntime(db, 'tts', updated)).toThrow('tts-privacy-consent-required')
    setTtsConsent(db, updated, true)
    setTtsConsent(db, updated, false)
    expect(() => speechRuntime(db, 'tts', updated)).toThrow('speech-profile-changed')
    const current = speechOffer(db, 'asr').profile
    expect(() => deleteSpeechProfile(db, current, false)).toThrow('speech-profile-active')
    deleteSpeechProfile(db, current, true)
    expect(listSpeechProfiles(db)).toMatchObject({ profiles: [], ttsProfileId: null, asrProfileId: null })
  })

  it('reports and revokes non-default grants, and clearing a key removes defaults and consent', () => {
    const reading = saveSpeechProfile(db, { ...tts, asrModel: 'recognition' })
    const other = saveSpeechProfile(db, { ...tts, name: 'Other' })
    setSpeechDefault(db, 'tts', other, null)
    setSpeechDefault(db, 'asr', reading, null)
    setTtsConsent(db, reading, true)
    expect(listSpeechProfiles(db).ttsConsentProfileIds).toEqual([reading.id])
    setTtsConsent(db, reading, false)
    expect(listSpeechProfiles(db).ttsConsentProfileIds).toEqual([])
    expect(() => speechRuntime(db, 'tts', reading)).toThrow('speech-profile-changed')
    const current = listSpeechProfiles(db).profiles.find(row => row.id === reading.id)!
    setTtsConsent(db, current, true)
    const cleared = saveSpeechProfile(db, { ...tts, apiKey: undefined, clearKey: true, asrModel: 'recognition',
      baseURL: 'https://new.example.test/v1', expectedVersion: current.version }, current.id)
    expect(cleared.configured).toBe(false)
    expect(listSpeechProfiles(db)).toMatchObject({ ttsProfileId: other.id, asrProfileId: null, ttsConsentProfileIds: [] })
    expect(() => speechRuntime(db, 'tts', cleared)).toThrow('speech-profile-unconfigured')
  })

  it('keeps protocol immutable and normalizes OpenAI-compatible roots without adding another v1', () => {
    const cfg = { ...tts, provider: 'openai' as const, baseURL: '' }
    const profile = saveSpeechProfile(db, cfg)
    expect(profile.baseURL).toBe('https://api.openai.com/v1')
    expect(() => normalizeSpeechBaseURL('https://svc.example/v1/audio/speech', 'openai')).toThrow('speech-base-url-invalid')
    expect(normalizeSpeechBaseURL('https://svc.example/custom/v1/', 'openai')).toBe('https://svc.example/custom/v1')
    expect(() => saveSpeechProfile(db, { ...tts, expectedVersion: profile.version }, profile.id)).toThrow('speech-provider-immutable')
  })

  it('isolates audio by profile, provider, destination and actual parameters', () => {
    const id = { profileId: 'a', profileVersion: 1, provider: 'minimax', baseURL: 'https://service.example.test' }
    const part = { model: 'a', voice: 'b', tone: ['word'] }
    const key = noteTtsCacheKey('text', part, id)
    expect(noteTtsCacheKey('text', part, id)).toBe(key)
    expect(noteTtsCacheKey('text', part, { ...id, profileVersion: 2 })).not.toBe(key)
    expect(noteTtsCacheKey('text', part, { ...id, profileId: 'b' })).not.toBe(key)
    expect(noteTtsCacheKey('text', part, { ...id, provider: 'different' })).not.toBe(key)
    expect(noteTtsCacheKey('text', part, { ...id, baseURL: 'https://else.example.test' })).not.toBe(key)
    expect(noteTtsCacheKey('text', { ...part, voice: 'a' }, id)).not.toBe(key)
  })

  it.each(['http://public.example.test', 'https://user:secret@example.test', 'file:///tmp/data', 'https://x.example/v1?secret=1', 'https://x.example/v1/t2a_v2', 'https://x.example/v1#fragment'])
  ('refuses unsafe or non-root provider addresses: %s', value => {
    expect(() => normalizeSpeechBaseURL(value)).toThrow('speech-base-url-invalid')
  })
})
