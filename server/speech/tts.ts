import { NOTE_TTS_LIMITS, NoteTtsError } from './ttsLimits.js'

type UserTtsWindow = { active: number; requests: number[] }
const userWindows = new Map<string, UserTtsWindow>()

/** Process-local limiter: one active synthesis and a bounded request rate per authenticated user. */
export function acquireNoteTtsSlot(userId: string, now = Date.now()): () => void {
  let window = userWindows.get(userId)
  if (!window) {
    window = { active: 0, requests: [] }
    userWindows.set(userId, window)
  }
  window.requests = window.requests.filter((at) => now - at < 60_000)
  if (window.active >= NOTE_TTS_LIMITS.concurrencyPerUser) {
    throw new NoteTtsError('tts-concurrency-limit', 'Another speech request is already running', 429, 2)
  }
  if (window.requests.length >= NOTE_TTS_LIMITS.requestsPerMinute) {
    const retryAfter = Math.max(1, Math.ceil((window.requests[0]! + 60_000 - now) / 1000))
    throw new NoteTtsError('tts-rate-limit', 'Speech request limit reached', 429, retryAfter)
  }
  window.active += 1
  window.requests.push(now)
  let released = false
  return () => {
    if (released) return
    released = true
    const current = userWindows.get(userId)
    if (current) {
      current.active = Math.max(0, current.active - 1)
      current.requests = current.requests.filter((at) => Date.now() - at < 60_000)
      if (!current.active && !current.requests.length) userWindows.delete(userId)
    }
  }
}

export function resetNoteTtsLimitsForTesting(): void {
  userWindows.clear()
}

export function validateNoteSpeechText(text: string): void {
  const textLength = [...text].length
  if (textLength === 0 || !text.trim()) throw new NoteTtsError('tts-empty-text', 'Text is empty', 400)
  if (textLength > NOTE_TTS_LIMITS.requestChars) {
    throw new NoteTtsError('tts-text-too-long', 'Speech segment exceeds 800 Unicode characters', 413)
  }
}
