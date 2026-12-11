import { Hono } from 'hono'
import { DATA_INTEGRITY_PATH } from '../../shared/dataIntegrity.js'
import { findSessionById } from '../auth/session.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { getDataDir, getDb } from '../db.js'
import { instanceWriteBarrier } from '../migration/barrier.js'
import { CONTENT_DIR } from '../paths.js'
import { scanDataIntegrityExclusive } from '../dataIntegrity.js'

const routes = new Hono<{ Variables: { authSessionId: number } }>()

routes.post(DATA_INTEGRITY_PATH, async c => {
  c.header('Cache-Control', 'no-store')
  const auth = getAuthRuntime()
  const sessionId = c.get('authSessionId')
  if (!auth || !sessionId || findSessionById(auth.db, sessionId).status !== 'valid') {
    return c.json({ error: 'Authentication required.', code: 'auth-session-required' }, 401)
  }
  const vault = CONTENT_DIR
  const data = getDataDir()
  const controller = new AbortController()
  const abort = () => controller.abort()
  c.req.raw.signal.addEventListener('abort', abort, { once: true })
  if (c.req.raw.signal.aborted) abort()
  try {
    const report = await instanceWriteBarrier.freeze(AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]), () => scanDataIntegrityExclusive({
      db: getDb(), vault, data, masterKeyEnv: {
        NUVYN_MASTER_KEY: process.env.NUVYN_MASTER_KEY,
        NUVYN_MASTER_KEY_FILE: process.env.NUVYN_MASTER_KEY_FILE,
      }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
    }))
    if (CONTENT_DIR !== vault || getDataDir() !== data || findSessionById(auth.db, sessionId).status !== 'valid') {
      return c.json({ error: 'Integrity check became stale.', code: 'data-integrity-stale' }, 409)
    }
    return c.json(report)
  } catch (error) {
    if (controller.signal.aborted) return c.json({ error: 'Integrity check was cancelled.', code: 'data-integrity-cancelled' }, 409)
    if ((error as { code?: string })?.code === 'data-integrity-busy') {
      return c.json({ error: 'An integrity check is already running.', code: 'data-integrity-busy' }, 409)
    }
    if ((error as { code?: string })?.code === 'instance-maintenance-busy') {
      return c.json({ error: 'Instance is busy with a storage operation.', code: 'instance-maintenance-busy' }, 409)
    }
    return c.json({ error: 'Integrity check failed.', code: (error as { code?: string })?.code ?? 'data-integrity-failed' }, 500)
  } finally {
    c.req.raw.signal.removeEventListener('abort', abort)
  }
})

export default routes
