import { transcribeMiniMaxAudio } from './minimaxAsr.js'
import { miniMaxTtsOptions, synthesizeMiniMaxSpeech } from './minimaxTts.js'

export const speechProviders = {
  minimax: {
    synthesisOptions: miniMaxTtsOptions,
    synthesize: synthesizeMiniMaxSpeech,
    transcribe: transcribeMiniMaxAudio,
  },
} as const
