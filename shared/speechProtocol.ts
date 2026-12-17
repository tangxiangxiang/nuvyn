export const SPEECH_ASR_PATH = '/api/speech/asr/transcribe'

export const SPEECH_PROVIDERS = {
  minimax: { label: 'MiniMax', baseURL: 'https://api.minimaxi.com/v1', pronunciationDictionary: true },
  openai: { label: 'OpenAI Compatible', baseURL: 'https://api.openai.com/v1', pronunciationDictionary: false },
} as const
export type SpeechProvider = keyof typeof SPEECH_PROVIDERS
export function isSpeechProvider(value: unknown): value is SpeechProvider {
  return typeof value === 'string' && Object.hasOwn(SPEECH_PROVIDERS, value)
}

export type SpeechCapability = 'tts' | 'asr'

export interface SpeechProfile {
  id: string
  name: string
  provider: SpeechProvider
  baseURL: string
  configured: boolean
  ttsModel: string | null
  ttsVoice: string | null
  asrModel: string | null
  version: number
}

export interface SpeechSettings {
  ttsConsentProfileIds?: string[]
  profiles: SpeechProfile[]
  ttsProfileId: string | null
  asrProfileId: string | null
  migrationError?: string
  migrationConfirmation?: string
}

export interface SpeechProfileInput {
  name: string
  provider: SpeechProvider
  baseURL: string
  apiKey?: string
  clearKey?: boolean
  ttsModel: string | null
  ttsVoice: string | null
  asrModel: string | null
  expectedVersion?: number
}

export interface SpeechSelection {
  id: string
  version: number
}

export const MINIMAX_SPEECH_BASE_URL = SPEECH_PROVIDERS.minimax.baseURL
export const MINIMAX_TTS_MODEL = 'speech-2.8-turbo'
export const MINIMAX_ASR_MODEL = 'asr-1.0'

export const SPEECH_VOICE_IDS = ['audiobook_male_1', 'audiobook_female_1', 'male-qn-qingse', 'male-qn-jingying', 'female-shaonv', 'female-yujie'] as const
export type SpeechVoiceId = typeof SPEECH_VOICE_IDS[number]
export const DEFAULT_SPEECH_VOICE: SpeechVoiceId = 'audiobook_male_1'
export function isSpeechVoiceId(value: unknown): value is SpeechVoiceId {
  return SPEECH_VOICE_IDS.some((id) => id === value)
}

// UI recommendations only. SPEECH_VOICE_IDS is the legacy enrollment allowlist.
export const MINIMAX_VOICE_PRESETS = {
  male: ['male-qn-qingse', 'male-qn-jingying', 'male-qn-badao', 'male-qn-daxuesheng', 'presenter_male', 'audiobook_male_1', 'audiobook_male_2'],
  female: ['female-shaonv', 'female-yujie', 'female-chengshu', 'female-tianmei', 'presenter_female', 'audiobook_female_1', 'audiobook_female_2'],
} as const

export function normalizeSpeechVoiceId(value: unknown, provider: SpeechProvider): string | null {
  if (typeof value !== 'string' || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value)) return null
  const id = value.trim()
  if (!id || (provider === 'minimax' && !/^[A-Za-z0-9_-]+$/.test(id))) return null
  return id
}
