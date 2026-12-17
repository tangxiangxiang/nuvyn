import { authFetch } from './auth-session'
import type { SpeechCapability, SpeechProfile, SpeechProfileInput, SpeechSelection, SpeechSettings } from '../../shared/speechProtocol'

async function requireOk(response: Response): Promise<Response> {
  if (response.ok) return response
  const body = await response.json().catch(() => ({})) as { code?: unknown }
  throw Object.assign(new Error('Speech service request failed'), { status: response.status, code: typeof body.code === 'string' ? body.code : 'speech-operation-failed' })
}
async function request<T>(path: string, signal?: AbortSignal, method = 'GET', body?: unknown): Promise<T> {
  const response = await authFetch('/api/speech' + path, {
    method, signal, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  return (await requireOk(response)).json() as Promise<T>
}

export const listSpeechProfiles = (signal?: AbortSignal) => request<SpeechSettings>('/profiles', signal)
export const skipLegacySpeechEnrollment = (expected: string, signal?: AbortSignal) =>
  request<SpeechSettings>('/legacy-enrollment/skip', signal, 'POST', { confirm: true, expected })
export const saveSpeechProfile = (id: string | null, input: SpeechProfileInput, signal?: AbortSignal) =>
  request<SpeechProfile>(id ? '/profiles/' + encodeURIComponent(id) : '/profiles', signal, id ? 'PUT' : 'POST', input)
export const deleteSpeechProfile = (selection: SpeechSelection, disableDefaults: boolean, signal?: AbortSignal) =>
  request<{ deleted: true }>('/profiles/' + encodeURIComponent(selection.id), signal, 'DELETE', { version: selection.version, disableDefaults })
export const setSpeechDefault = (capability: SpeechCapability, selection: SpeechSelection | null, expectedId: string | null, signal?: AbortSignal) =>
  request<SpeechSettings>('/settings/' + capability, signal, 'PUT', { selection, expectedId })
export const speechOffer = (capability: SpeechCapability, signal?: AbortSignal) =>
  request<{ profile: SpeechProfile; consent?: boolean }>('/offer/' + capability, signal)
export const setTtsConsent = (selection: SpeechSelection, consent: boolean, signal?: AbortSignal) =>
  request<{ consent: boolean }>('/tts/consent', signal, 'PUT', { selection, consent })

export const checkTtsSelection = (selection: SpeechSelection, signal: AbortSignal) =>
  request<{ ready: true }>('/tts/check', signal, 'POST', { selection })

export async function synthesizeSpeech(text: string, selection: SpeechSelection, signal: AbortSignal): Promise<Blob> {
  const response = await requireOk(await authFetch('/api/speech/tts/synthesize', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, selection }),
  }))
  return requireMp3(response)
}

async function requireMp3(response: Response): Promise<Blob> {
  const blob = await response.blob()
  if (!blob.size || blob.type && blob.type !== 'audio/mpeg') {
    throw Object.assign(new Error('Speech response contained no playable audio'), { code: 'tts-invalid-audio' })
  }
  return blob
}

export const testSpeechProfile = (capability: SpeechCapability, selection: SpeechSelection, signal: AbortSignal) =>
  request<{ ready: true }>('/profiles/test/' + capability, signal, 'POST', { selection, confirm: true })

export async function previewSpeechProfile(selection: SpeechSelection, preview: 'zh' | 'en', signal: AbortSignal, voiceId?: string) {
  return requireMp3(await requireOk(await authFetch('/api/speech/profiles/test/tts', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selection, confirm: true, preview, voiceId }),
  })))
}

export type { SpeechPronunciationEntry } from '../../shared/speechPronunciations'
type Pronunciation = import('../../shared/speechPronunciations').SpeechPronunciationEntry
export const getSpeechPronunciations = (signal?: AbortSignal) => request<Pronunciation[]>('/pronunciations', signal)
export const saveSpeechPronunciations = (entries: Pronunciation[], signal?: AbortSignal) =>
  request<Pronunciation[]>('/pronunciations', signal, 'PUT', entries)
export const resetSpeechPronunciations = (signal?: AbortSignal) => request<Pronunciation[]>('/pronunciations/reset', signal, 'POST')

export type NoteSpeechCacheUsage = { bytes: number; limitBytes: number }
export const getNoteSpeechCacheUsage = (signal?: AbortSignal) => request<NoteSpeechCacheUsage>('/cache', signal)
export const clearNoteSpeechCache = (signal?: AbortSignal) => request<NoteSpeechCacheUsage>('/cache', signal, 'DELETE')
