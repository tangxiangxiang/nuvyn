export const NOTE_TTS_LIMITS = {
  requestChars: 800,
  requestBodyBytes: 8 * 1024,
  responseHexChars: 8 * 1024 * 1024,
  requestTimeoutMs: 45_000,
  requestsPerMinute: 60,
  concurrencyPerUser: 1,
} as const

export class NoteTtsError extends Error {
  readonly code: string
  readonly status: number
  readonly retryAfterSeconds?: number

  constructor(code: string, message: string, status: number, retryAfterSeconds?: number) {
    super(message)
    this.name = 'NoteTtsError'
    this.code = code
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export const TTS_AUDIO_MAX_BYTES = NOTE_TTS_LIMITS.responseHexChars / 2
