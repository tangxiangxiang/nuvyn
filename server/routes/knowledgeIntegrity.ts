import { instanceWriteBarrier } from '../migration/barrier.js'
import { Hono } from 'hono'
import { stream } from 'hono/streaming'
import type { IntegrityScanEvent } from '../../shared/knowledgeIntegrity.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { findSessionById } from '../auth/session.js'
import { scanKnowledgeIntegrity } from '../knowledgeIntegrity.js'
import { CONTENT_DIR } from '../paths.js'
import { metadataDb } from './shared.js'

const routes = new Hono<{ Variables: { authSessionId: number } }>()
const activeVaults = new Set<string>()

routes.post('/api/note/knowledge-integrity', (c) => {
  c.header('Cache-Control', 'no-store')
  const auth = getAuthRuntime()
  const sessionId = c.get('authSessionId')
  if (!auth || !sessionId || findSessionById(auth.db, sessionId).status !== 'valid') {
    return c.json({ error: 'Authentication required.', code: 'auth-session-required' }, 401)
  }

  const root = CONTENT_DIR
  if (activeVaults.has(root)) return c.json({ error: 'A scan is already running.' }, 409)
  activeVaults.add(root)
  c.header('Content-Type', 'application/x-ndjson; charset=utf-8')
  c.header('X-Accel-Buffering', 'no')
  return stream(c, (out) => instanceWriteBarrier.track(async () => {
    const cancel = new AbortController()
    const abort = () => cancel.abort()
    out.onAbort(abort)
    c.req.raw.signal.addEventListener('abort', abort, { once: true })
    if (c.req.raw.signal.aborted) abort()
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(120_000)])
    const write = (event: IntegrityScanEvent) => out.writeln(JSON.stringify(event))
    const revalidate = () => {
      if (root !== CONTENT_DIR || findSessionById(auth.db, sessionId).status !== 'valid') abort()
      signal.throwIfAborted()
    }
    try {
      const report = await scanKnowledgeIntegrity({
        root, db: metadataDb(), signal,
        async progress(processed, total, phase) {
          revalidate()
          await write({ type: 'progress', processed, total, phase })
        },
      })
      revalidate()
      await write({ type: 'report', report })
    } catch {
      if (!cancel.signal.aborted) await write({ type: 'failed' })
    } finally {
      c.req.raw.signal.removeEventListener('abort', abort)
      activeVaults.delete(root)
    }
  }))
})

export default routes
