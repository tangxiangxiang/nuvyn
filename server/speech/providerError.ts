export class SpeechProviderError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number) {
    super(code)
    this.code = code
    this.status = status
  }
}

export function speechHttpError(status: number): SpeechProviderError {
  if (status === 401 || status === 403) return new SpeechProviderError('speech-provider-credentials', 502)
  if (status === 429) return new SpeechProviderError('speech-provider-rate-limited', 429)
  if (status >= 500) return new SpeechProviderError('speech-provider-unavailable', 502)
  return new SpeechProviderError('speech-provider-error', 502)
}

// https://platform.minimax.io/docs/api-reference/errorcode
export function miniMaxBusinessError(code: unknown, capability: 'tts' | 'asr'): SpeechProviderError {
  if (code === 1004 || code === 2049) return speechHttpError(401)
  if (code === 1002 || code === 1045 || code === 2045) return speechHttpError(429)
  if (code === 1024 || code === 1033) return speechHttpError(502)
  if (code === 1001) return new SpeechProviderError(capability === 'tts' ? 'tts-timeout' : 'ledger-voice-timeout', 504)
  if (code === 2022) return new SpeechProviderError('speech-provider-model', 502)
  if (capability === 'tts' && (code === 20132 || code === 2042 || code === 2043)) {
    return new SpeechProviderError('speech-provider-voice', 502)
  }
  return speechHttpError(400)
}
