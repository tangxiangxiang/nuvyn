import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import type { SpeechCapability, SpeechProfile, SpeechProfileInput, SpeechProvider, SpeechSelection, SpeechSettings } from '../../shared/speechProtocol.js'
import { decryptApiKey, encryptApiKey } from '../ai/keyEncryption.js'
import { resolveExistingMasterKey, resolveOrCreateMasterKey } from '../ai/settings.js'
import { enrollLegacySpeech, SPEECH_ASR_DEFAULT, SPEECH_TTS_DEFAULT, ttsConsentKey } from './legacyEnrollment.js'
import { isSpeechProvider, normalizeSpeechVoiceId, SPEECH_PROVIDERS } from '../../shared/speechProtocol.js'

type Row = { id: string; name: string; provider: SpeechProvider; base_url: string; encrypted_api_key: string; tts_model: string | null; tts_voice: string | null; asr_model: string | null; version: number }

export class SpeechError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status = 400) {
    super(code)
    this.code = code
    this.status = status
  }
}
const activeKey = (capability: SpeechCapability) => capability === 'tts' ? SPEECH_TTS_DEFAULT : SPEECH_ASR_DEFAULT
const readSetting = (db: Database, key: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(key) as string | undefined) || null
const putSetting = (db: Database, key: string, value: string) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
const isCapable = (row: Row, capability: SpeechCapability) => Boolean(row.encrypted_api_key && (capability === 'tts' ? row.tts_model : row.asr_model))
const rows = (db: Database) => db.prepare('SELECT * FROM speech_profiles ORDER BY created_at, id').all() as Row[]
const toProfile = (r: Row): SpeechProfile => ({
  id: r.id, name: r.name, provider: r.provider, baseURL: r.base_url, configured: Boolean(r.encrypted_api_key),
  ttsModel: r.tts_model, ttsVoice: r.tts_voice, asrModel: r.asr_model, version: r.version,
})

function requireRow(db: Database, id: string, version?: number) {
  const row = db.prepare('SELECT * FROM speech_profiles WHERE id = ?').get(id) as Row | undefined
  if (!row || version !== undefined && row.version !== version) throw new SpeechError('speech-profile-changed', 409)
  return row
}

export function normalizeSpeechBaseURL(value: string, provider: SpeechProvider = 'minimax'): string {
  try {
    const root = value.trim() || SPEECH_PROVIDERS[provider].baseURL
    const url = new URL(root)
    if (url.href.length > 2048 || url.username || url.password || /[?#]/.test(root)
      || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
      throw new Error('invalid destination')
    }
    url.pathname = url.pathname.replace(/\/+$/, '')
    const audioEndpoint = provider === 'openai' ? /\/audio\/(speech|transcriptions)$/i : /\/(t2a_v2|speech_to_text)$/i
    if (audioEndpoint.test(url.pathname)) throw new Error('only API roots')
    return url.href.replace(/\/+$/, '')
  } catch { throw new SpeechError('speech-base-url-invalid') }
}

function runtimeProfile(row: Row) {
  // A restored or edited database does not grant permission to send a key to
  // a different or noncanonical destination.
  if (normalizeSpeechBaseURL(row.base_url, row.provider) !== row.base_url) {
    throw new SpeechError('speech-base-url-invalid')
  }
  return { ...toProfile(row), apiKey: unwrap(row) }
}

function unwrap(row: Row): string {
  const key = resolveExistingMasterKey()
  if (!key) throw new SpeechError('master-key-required', 503)
  try { return decryptApiKey(row.encrypted_api_key, key) }
  catch { throw new SpeechError('master-key-invalid', 503) }
  finally { key.fill(0) }
}

export function listSpeechProfiles(db: Database): SpeechSettings {
  const enrollment = enrollLegacySpeech(db)
  const profiles = rows(db)
  return {
    ttsConsentProfileIds: profiles.filter(p => readSetting(db, ttsConsentKey(p.id)) === p.base_url).map(p => p.id),
    profiles: profiles.map(toProfile), ttsProfileId: readSetting(db, SPEECH_TTS_DEFAULT),
    asrProfileId: readSetting(db, SPEECH_ASR_DEFAULT),
    ...(enrollment.status === 'blocked' ? { migrationError: enrollment.code, migrationConfirmation: enrollment.confirmation } : {}),
  }
}

export function saveSpeechProfile(db: Database, input: SpeechProfileInput, id?: string): SpeechProfile {
  if (!input || typeof input !== 'object' || !isSpeechProvider(input.provider) || typeof input.name !== 'string'
    || !input.name.trim() || input.name.length > 100 || typeof input.baseURL !== 'string'
    || (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || input.apiKey.length > 256 || /[\r\n]/.test(input.apiKey)))
    || (input.clearKey !== undefined && typeof input.clearKey !== 'boolean')
    || (input.clearKey === true && input.apiKey?.trim())
    || (id && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion! <= 0))) throw new SpeechError('speech-profile-invalid')
  const model = (value: unknown): string | null => {
    if (value === null) return value
    if (typeof value !== 'string' || !value.trim() || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value)) throw new SpeechError('speech-profile-invalid')
    return value.trim()
  }
  const ttsModel = model(input.ttsModel)
  const ttsVoice = normalizeSpeechVoiceId(input.ttsVoice, input.provider)
  const asrModel = model(input.asrModel)
  if (Boolean(ttsModel) !== Boolean(ttsVoice) || (input.ttsVoice !== null && !ttsVoice)) throw new SpeechError('speech-profile-invalid')
  const baseURL = normalizeSpeechBaseURL(input.baseURL, input.provider)
  return db.transaction(() => {
    const previous = id ? requireRow(db, id, input.expectedVersion) : undefined
    if (previous && previous.provider !== input.provider) throw new SpeechError('speech-provider-immutable', 409)
    const addressChanged = Boolean(previous && baseURL !== previous.base_url)
    let ciphertext = input.clearKey ? '' : previous?.encrypted_api_key ?? ''
    if (addressChanged && ciphertext && !input.apiKey?.trim()) throw new SpeechError('speech-destination-needs-key', 409)
    if (input.apiKey?.trim()) {
      const key = resolveOrCreateMasterKey(db)
      try { ciphertext = encryptApiKey(input.apiKey.trim(), key) } finally { key.fill(0) }
    }
    const now = Date.now()
    const profileId = id ?? randomUUID()
    if (id && previous) {
      db.prepare(`UPDATE speech_profiles SET name=?, encrypted_api_key=?, base_url=?, tts_model=?, tts_voice=?, asr_model=?, version=version+1, updated_at=? WHERE id=?`)
        .run(input.name.trim(), ciphertext, baseURL, ttsModel, ttsVoice, asrModel, now, id)
      if (addressChanged || !ciphertext) putSetting(db, ttsConsentKey(id), '')
      if ((!ttsModel || !ciphertext) && readSetting(db, SPEECH_TTS_DEFAULT) === id) putSetting(db, SPEECH_TTS_DEFAULT, '')
      if ((!asrModel || !ciphertext) && readSetting(db, SPEECH_ASR_DEFAULT) === id) putSetting(db, SPEECH_ASR_DEFAULT, '')
    } else {
      db.prepare(`INSERT INTO speech_profiles (id,name,provider,encrypted_api_key,base_url,tts_model,tts_voice,asr_model,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(profileId, input.name.trim(), input.provider, ciphertext, baseURL, ttsModel, ttsVoice, asrModel, now, now)
    }
    return toProfile(requireRow(db, profileId))
  }).immediate()
}

export function deleteSpeechProfile(db: Database, selection: SpeechSelection, disableDefaults: boolean) {
  db.transaction(() => {
    requireRow(db, selection.id, selection.version)
    const defaults = [SPEECH_TTS_DEFAULT, SPEECH_ASR_DEFAULT].filter(key => readSetting(db, key) === selection.id)
    if (defaults.length && !disableDefaults) throw new SpeechError('speech-profile-active', 409)
    for (const key of defaults) putSetting(db, key, '')
    db.prepare('DELETE FROM settings WHERE key = ?').run(ttsConsentKey(selection.id))
    db.prepare('DELETE FROM speech_profiles WHERE id = ?').run(selection.id)
  }).immediate()
}

export function setSpeechDefault(db: Database, capability: SpeechCapability, selection: SpeechSelection | null, expectedId: string | null) {
  db.transaction(() => {
    if (readSetting(db, activeKey(capability)) !== expectedId) throw new SpeechError('speech-default-changed', 409)
    if (selection) {
      const row = requireRow(db, selection.id, selection.version)
      if (!isCapable(row, capability)) throw new SpeechError('speech-profile-unconfigured', 409)
      unwrap(row)
    }
    putSetting(db, activeKey(capability), selection?.id ?? '')
  }).immediate()
}

export function setTtsConsent(db: Database, selection: SpeechSelection, consent: boolean) {
  db.transaction(() => {
    const row = requireRow(db, selection.id, selection.version)
    if (consent && !isCapable(row, 'tts')) throw new SpeechError('speech-profile-unconfigured', 409)
    if (!consent && readSetting(db, ttsConsentKey(row.id)) !== null) {
      db.prepare('UPDATE speech_profiles SET version = version + 1, updated_at = ? WHERE id = ?').run(Date.now(), row.id)
    }
    putSetting(db, ttsConsentKey(row.id), consent ? row.base_url : '')
  }).immediate()
}

export function speechOffer(db: Database, capability: SpeechCapability) {
  const enrollment = enrollLegacySpeech(db)
  const id = readSetting(db, activeKey(capability))
  if (!id) throw new SpeechError(enrollment.status === 'blocked' ? enrollment.code : 'speech-profile-missing', 503)
  const row = requireRow(db, id)
  if (!isCapable(row, capability)) throw new SpeechError('speech-profile-unconfigured', 503)
  return { profile: toProfile(row), ...(capability === 'tts' ? { consent: readSetting(db, ttsConsentKey(row.id)) === row.base_url } : {}) }
}

export function speechRuntime(db: Database, capability: SpeechCapability, selection: SpeechSelection) {
  // ASR requires the same default that was disclosed before recording upload.
  // TTS can continue on a previously selected profile unless it was changed or revoked.
  if (capability === 'asr' && selection.id !== readSetting(db, SPEECH_ASR_DEFAULT)) throw new SpeechError('speech-profile-changed', 409)
  const row = requireRow(db, selection.id, selection.version)
  if (!isCapable(row, capability)) throw new SpeechError('speech-profile-unconfigured', 503)
  if (capability === 'tts' && readSetting(db, ttsConsentKey(row.id)) !== row.base_url) throw new SpeechError('tts-privacy-consent-required', 403)
  return runtimeProfile(row)
}

/** A connection test may send only the fixed probe, never user content. */
export function speechProbeRuntime(db: Database, capability: SpeechCapability, selection: SpeechSelection) {
  const row = requireRow(db, selection.id, selection.version)
  if (!isCapable(row, capability)) throw new SpeechError('speech-profile-unconfigured', 409)
  return runtimeProfile(row)
}
