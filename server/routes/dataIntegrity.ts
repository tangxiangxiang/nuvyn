import { randomUUID } from 'node:crypto'
import { Hono, type Handler } from 'hono'
import { DATA_CLEANUP_PREVIEW_PATH, DATA_INTEGRITY_PATH } from '../../shared/dataIntegrity.js'
import { findSessionById } from '../auth/session.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { getDataDir, getDb } from '../db.js'
import { instanceWriteBarrier } from '../migration/barrier.js'
import { CONTENT_DIR } from '../paths.js'
import { scanDataIntegrityExclusive } from '../dataIntegrity.js'
import { captureHistoricalCleanupReview, historicalCleanupPage } from '../dataCleanupPreview.js'

type Env = { Variables: { authSessionId: number } }
const routes = new Hono<Env>()

// Keep a bounded, session-owned, read-only snapshot for pagination. Every
// apply must independently revalidate current evidence; this is not authority.
const REVIEW_TTL_MS = 5 * 60_000
let review: {
  id: string; sessionId: number; auth: ReturnType<typeof getAuthRuntime>
  vault: string; data: string; expiresAt: number
  result: Awaited<ReturnType<typeof captureHistoricalCleanupReview>>
} | undefined

export function matchesReview(sessionId: number, id: string, ids: string[]) {
  if (!review || review.id !== id || review.sessionId !== sessionId || review.auth !== getAuthRuntime()
    || review.vault !== CONTENT_DIR || review.data !== getDataDir() || performance.now() >= review.expiresAt) return false
  const available = new Set([...review.result.foreignImages.items, ...review.result.missingNotes.items].map(row => row.selection))
  return ids.every(key => available.has(key))
}

const inspect: Handler<Env> = async c => {
  c.header('Cache-Control', 'no-store')
  const auth = getAuthRuntime()
  const sessionId = c.get('authSessionId')
  if (!auth || !sessionId || findSessionById(auth.db, sessionId).status !== 'valid') {
    return c.json({ error: 'Authentication required.', code: 'auth-session-required' }, 401)
  }
  const cleanup = c.req.path === DATA_CLEANUP_PREVIEW_PATH
  const pageParam = c.req.query('page') ?? '1'
  const reviewId = c.req.query('review')
  if (cleanup && (!/^[1-9][0-9]{0,6}$/.test(pageParam) || (!reviewId && pageParam !== '1'))) {
    return c.json({ error: 'Invalid preview page.', code: 'data-cleanup-invalid-page' }, 400)
  }
  const vault = CONTENT_DIR
  const data = getDataDir()
  if (cleanup && reviewId) {
    if (review && performance.now() >= review.expiresAt) review = undefined
    if (!review || review.id !== reviewId || review.sessionId !== sessionId || review.auth !== auth
      || review.vault !== vault || review.data !== data) {
      return c.json({ error: 'Cleanup review expired.', code: 'data-cleanup-review-expired' }, 409)
    }
    const page = historicalCleanupPage(review.result, review.id, Number(pageParam))
    return page ? c.json(page) : c.json({ error: 'Invalid preview page.', code: 'data-cleanup-invalid-page' }, 400)
  }
  const controller = new AbortController()
  const abort = () => controller.abort()
  c.req.raw.signal.addEventListener('abort', abort, { once: true })
  if (c.req.raw.signal.aborted) abort()
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])
    const result = await instanceWriteBarrier.freeze(signal, async () => {
      const db = getDb()
      const report = await scanDataIntegrityExclusive({
        db, vault, data, masterKeyEnv: {
          NUVYN_MASTER_KEY: process.env.NUVYN_MASTER_KEY,
          NUVYN_MASTER_KEY_FILE: process.env.NUVYN_MASTER_KEY_FILE,
        }, signal,
      })
      return cleanup ? { review: await captureHistoricalCleanupReview(db, vault, report, signal) } : { report }
    })
    if (controller.signal.aborted || getAuthRuntime() !== auth || CONTENT_DIR !== vault || getDataDir() !== data
      || findSessionById(auth.db, sessionId).status !== 'valid') {
      return c.json({ error: 'Integrity check became stale.', code: 'data-integrity-stale' }, 409)
    }
    if (result.review) {
      review = { id: randomUUID(), sessionId, auth, vault, data,
        expiresAt: performance.now() + REVIEW_TTL_MS, result: result.review }
      return c.json(historicalCleanupPage(review.result, review.id, 1))
    }
    return c.json(result.report)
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
}

routes.post(DATA_INTEGRITY_PATH, inspect)
routes.post(DATA_CLEANUP_PREVIEW_PATH, inspect)

export default routes
