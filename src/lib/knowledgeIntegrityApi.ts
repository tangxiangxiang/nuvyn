import type { IntegrityScanEvent } from '../../shared/knowledgeIntegrity'
import { authFetch } from './auth-session'

/** The response contains only progress and one report. Aborting the fetch also
 * closes the stream, which cancels the server-side scan. */
export async function scanKnowledgeIntegrity(
  signal: AbortSignal,
  progress: (event: Extract<IntegrityScanEvent, { type: 'progress' }>) => void,
) {
  const response = await authFetch('/api/note/knowledge-integrity', { method: 'POST', signal })
  if (response.status === 409) throw new Error('scan-busy')
  if (!response.ok || !response.body) throw new Error('scan-failed')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  try {
    let buffer = ''
    while (true) {
      const next = await reader.read()
      signal.throwIfAborted()
      if (next.done) throw new Error('scan-failed')
      buffer += next.value
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const frame = JSON.parse(buffer.slice(0, newline)) as IntegrityScanEvent
        buffer = buffer.slice(newline + 1)
        if (frame.type === 'report') return frame.report
        if (frame.type === 'failed') throw new Error('scan-failed')
        if (frame.type === 'progress') progress(frame)
        newline = buffer.indexOf('\n')
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
