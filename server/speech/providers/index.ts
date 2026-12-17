import type { SpeechPronunciationEntry } from '../../../shared/speechPronunciations.js'
import type { SpeechProvider } from '../../../shared/speechProtocol.js'
import { transcribeMiniMaxAudio } from './minimaxAsr.js'
import { miniMaxTtsOptions, synthesizeMiniMaxSpeech } from './minimaxTts.js'
import { openAiTtsOptions, synthesizeOpenAiSpeech, transcribeOpenAiAudio } from './openai.js'

type Runtime = { baseURL: string; apiKey: string }
function prepareSynthesis<T>(
  options: (model: string, voice: string, entries: readonly SpeechPronunciationEntry[]) => T,
  synthesize: (runtime: Runtime, text: string, signal: AbortSignal, request: typeof fetch, parameters: T) => Promise<Uint8Array>,
) {
  return (model: string, voice: string, entries: readonly SpeechPronunciationEntry[]) => {
    const parameters = options(model, voice, entries)
    return { parameters, generate: (runtime: Runtime, text: string, signal: AbortSignal) =>
      synthesize(runtime, text, signal, fetch, parameters) }
  }
}

export const speechProviders = {
  minimax: {
    prepareSynthesis: prepareSynthesis(miniMaxTtsOptions, synthesizeMiniMaxSpeech),
    transcribe: transcribeMiniMaxAudio,
  },
  openai: {
    prepareSynthesis: prepareSynthesis(openAiTtsOptions, synthesizeOpenAiSpeech),
    transcribe: transcribeOpenAiAudio,
  },
} satisfies Record<SpeechProvider, unknown>
