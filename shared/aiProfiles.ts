export type AiProvider = 'anthropic' | 'openai'

export const AI_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type AiReasoningEffort = typeof AI_REASONING_EFFORTS[number]

export function isAiReasoningEffort(value: unknown): value is AiReasoningEffort {
  return AI_REASONING_EFFORTS.some(effort => effort === value)
}

export interface AiModelCapabilities {
  contextWindowTokens: number
  maxOutputTokens: number
}

export const AI_MODEL_CAPABILITY_LIMITS = {
  contextWindowTokens: { min: 16_384, max: 4_000_000 },
  maxOutputTokens: { min: 256, max: 262_144 },
} as const

export interface AiProfile {
  id: string
  name: string
  provider: AiProvider
  baseURL: string
  model: string
  configured: boolean
  maskedKey: string
  createdAt: number
  updatedAt: number
  reasoningEffort?: AiReasoningEffort
  credentialError?: string
  modelCapabilities?: Partial<AiModelCapabilities>
}

export interface AiProfileList {
  profiles: AiProfile[]
  activeProfileId: string | null
  migrationError?: string
}

export interface AiSpeechSettings {
  profileId: string | null
  privacyConsent: boolean
  voiceId: SpeechVoiceId
}

export const SPEECH_VOICE_IDS = ['audiobook_male_1', 'audiobook_female_1', 'male-qn-qingse', 'male-qn-jingying', 'female-shaonv', 'female-yujie'] as const
export type SpeechVoiceId = typeof SPEECH_VOICE_IDS[number]
export const DEFAULT_SPEECH_VOICE: SpeechVoiceId = 'audiobook_male_1'
export function isSpeechVoiceId(value: unknown): value is SpeechVoiceId {
  return SPEECH_VOICE_IDS.some((id) => id === value)
}

export interface AiProfileInput {
  name?: string
  provider?: AiProvider
  apiKey?: string
  clearKey?: boolean
  reasoningEffort?: AiReasoningEffort | null
  baseURL?: string
  model?: string
  contextWindowTokens?: number | null
  maxOutputTokens?: number | null
  /** Explicit consent to reuse this profile's key with a different protocol. */
  confirmProviderChange?: boolean
}
