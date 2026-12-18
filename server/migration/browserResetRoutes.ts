import { Hono } from 'hono'
import { MIGRATION_OWNER_RESET_PATH } from '../../shared/instanceMigration.js'
import { checkCsrfHeaders } from '../auth/csrf.js'
import { ApiRequestError } from '../apiErrors.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { findSessionById } from '../auth/session.js'
import { AuthServiceError } from '../auth/service.js'
import { ResetStorageBlockers } from '../instanceReset/blockers.js'
import { handleInPlaceReset } from '../instanceReset/browser.js'
import { MigrationError, requireMigration } from './errors.js'

const routes = new Hono<{ Variables: { authSessionId: number; authUser: { id: number } } }>()
routes.on(['GET', 'POST', 'PUT'], MIGRATION_OWNER_RESET_PATH, async c => {
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  const auth = getAuthRuntime()
  const user = c.get('authUser')?.id
  const session = c.get('authSessionId')
  const request = c.req.raw
  const fail = (code: string, status: 400 | 401 | 403 | 409 | 413 | 415 | 429 | 503) =>
    c.json({ code, error: 'Could not prepare or apply the instance reset.' }, status)
  const valid = () => {
    if (!auth || getAuthRuntime() !== auth || !user || !session) return false
    const found = findSessionById(auth.db, session)
    return found.status === 'valid' && found.user?.id === user
  }
  try {
    requireMigration(auth && user && session && valid(), 'auth-session-required')
    if (request.method !== 'GET' && (!checkCsrfHeaders(request.headers, request.method, auth.config).ok
      || !auth.config.allowedOrigins.includes(request.headers.get('origin') ?? ''))) return fail('csrf-origin-mismatch', 403)
    const inPlace = await handleInPlaceReset(c, auth, { user, session })
    if (inPlace) return inPlace
    return request.method === 'GET'
      ? c.json({ available: false, code: 'reset-unsupported-storage' })
      : fail('reset-unsupported-storage', 409)
  } catch (error) {
    if (error instanceof ApiRequestError) return fail('reset-invalid-request', error.status === 413 ? 413 : error.status === 415 ? 415 : 400)
    if (error instanceof AuthServiceError) return c.json({ code: error.code, error: 'Reset authorization failed.' }, error.status)
    if (request.method === 'PUT' && error instanceof ResetStorageBlockers) {
      return c.json({ code: error.code, error: 'Could not prepare or apply the instance reset.',
        blocked: { count: error.count, paths: error.paths } }, 409)
    }
    if (error instanceof MigrationError) {
      if (request.method === 'GET' && error.code !== 'auth-session-required') return c.json({ available: false, code: error.code })
      return fail(error.code, error.code === 'auth-session-required' ? 401
        : error.code === 'reset-invalid-request' ? 400 : 409)
    }
    return fail('reset-failed', 503)
  }
})

export default routes
