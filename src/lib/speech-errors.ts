// Presentation shared across voice settings, Note playback and Ledger recording.
const messages: Readonly<Record<string, string>> = {
  'speech-provider-credentials': 'settings.speech_test_credentials',
  'speech-provider-model': 'settings.speech_test_model',
  'speech-provider-voice': 'settings.speech_test_voice',
  'speech-provider-rate-limited': 'settings.speech_test_rate',
  'speech-provider-unavailable': 'settings.speech_provider_unavailable',
  'speech-provider-error': 'settings.speech_provider_error',
  'tts-invalid-audio': 'settings.speech_test_audio',
  'speech-provider-invalid-transcript': 'settings.speech_test_transcript',
  'ledger-voice-no-transcript': 'settings.speech_test_transcript',
  'speech-test-timeout': 'settings.speech_test_timeout',
  'tts-timeout': 'settings.speech_test_timeout',
  'ledger-voice-timeout': 'settings.speech_test_timeout',
}

export function speechProviderMessage(code?: string | null) {
  return code && Object.hasOwn(messages, code) ? messages[code] : undefined
}
