import { NUVYN_INSTANCE_GENERATION_HEADER, NUVYN_LEGACY_INSTANCE_GENERATION } from '../../shared/technicalNamespace.js'
import { STORAGE_ENROLLMENT_APPLY } from '../../shared/dataIntegrity.js'
import { DATA_REPAIR_ATTACHMENT_PLAN_PATH } from '../../shared/dataIntegrity.js'
import { MIGRATION_OWNER_RESET_PATH, MIGRATION_OWNER_RESTORE_PATH, MIGRATION_RESTORE_STATUS_PATH, MIGRATION_SETUP_PATH, MIGRATION_SETUP_RESTORE_PATH } from '../../shared/instanceMigration.js'
import { NOTE_DELETE_ATTACHMENTS_HEADER } from '../../shared/noteApiProtocol.js'
import { LEDGER_IMPORT_BACKUP_PATH } from '../../shared/ledgerImport.js'
import { SPEECH_ASR_PATH } from '../../shared/speechProtocol.js'
import { getCookie } from 'hono/cookie'
import type { MiddlewareHandler } from 'hono'
import { checkCsrfHeaders, checkJsonContentType, isUnsafeMethod } from './csrf.js'
import { getAuthRuntime } from './runtime.js'
import { isAttachmentMaintenance, isBrowserResetControl, isBrowserRestoreConfirmation, isDataRepairPreparation, isNoteAttachmentCleanup, isOnlineExportControl } from '../migration/barrier.js'
import { selectSessionToken } from './session.js'

const PUBLIC_ENDPOINTS = new Set([
  'GET /api/health',
  `GET ${MIGRATION_RESTORE_STATUS_PATH}`,
  'GET /api/auth/status',
  'POST /api/auth/setup',
  `POST ${MIGRATION_SETUP_PATH}`,
  ...['GET', 'POST', 'PUT', 'DELETE'].map(method => `${method} ${MIGRATION_SETUP_RESTORE_PATH}`),
  'POST /api/auth/login',
  'POST /api/auth/logout',
])

function jsonError(c: any, status: number, error: string, code: string): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({ error, code }, status)
}

function isPublicEndpoint(method: string, path: string): boolean {
  return PUBLIC_ENDPOINTS.has(`${method.toUpperCase()} ${path}`)
}

function requestHasBody(request: Request): boolean {
  // HTTP/1.1 requests without Content-Length can still carry a body when
  // transfer-encoding is present. A non-null Fetch Request.body alone is not
  // reliable under Node/Hono adapters: bodyless DELETE requests may still be
  // represented by an empty stream.
  const contentLength = request.headers.get('content-length')
  if (contentLength !== null) {
    const length = Number(contentLength)
    if (Number.isFinite(length)) return length > 0
  }
  return request.headers.has('transfer-encoding')
}

const ORIGIN_REQUIRED_UPLOADS = new Set([
  LEDGER_IMPORT_BACKUP_PATH, SPEECH_ASR_PATH, MIGRATION_OWNER_RESTORE_PATH, DATA_REPAIR_ATTACHMENT_PLAN_PATH,
  '/api/note/images', '/api/note-import/preview', '/api/note-import/apply',
  '/api/note-import/bundle-preview', '/api/note-import/bundle-apply', '/api/note-folder-export/validate', '/api/note-bundle-export/validate',
])

function requiresJsonBody(method: string, path: string): boolean {
  // These exact authenticated upload endpoints intentionally carry binary or
  // multipart bodies. Every other body-bearing mutation stays JSON-only.
  return !(
    (method === 'PUT' && path === MIGRATION_OWNER_RESET_PATH)
    || (method === 'PUT' && /^\/api\/assets\/[^/]+$/.test(path))
    || (method === 'POST' && ORIGIN_REQUIRED_UPLOADS.has(path))
    || (method === 'POST' && (path === '/api/diary/attachments/stage' || path === STORAGE_ENROLLMENT_APPLY))
  )
}

/**
 * The single application authentication boundary. It intentionally owns no
 * domain behavior: route handlers remain responsible for their existing
 * validation and persistence semantics.
 */
export const authBoundary: MiddlewareHandler = async (c, next) => {
  const method = c.req.method.toUpperCase()
  const readOnlyAuth = isOnlineExportControl(method, c.req.path) || isBrowserRestoreConfirmation(method, c.req.path)
    || isBrowserResetControl(method, c.req.path) || isDataRepairPreparation(method, c.req.path)
    || isAttachmentMaintenance(method, c.req.path)
    || isNoteAttachmentCleanup(method, c.req.path, c.req.header(NOTE_DELETE_ATTACHMENTS_HEADER))
  const runtime = getAuthRuntime()
  if (runtime) c.header(NUVYN_INSTANCE_GENERATION_HEADER, runtime.instanceGeneration)
  if (isPublicEndpoint(method, c.req.path)) return next()

  // Set the protected response cache policy before the handler runs. Hono
  // merges context headers into handler responses, including errors.
  c.header('Cache-Control', 'no-store')

  if (!runtime) {
    return jsonError(c, 503, 'Authentication is temporarily unavailable.', 'auth-unavailable')
  }

  let status: ReturnType<NonNullable<ReturnType<typeof getAuthRuntime>>['service']['status']>
  let sessionToken: ReturnType<typeof selectSessionToken>
  try {
    sessionToken = selectSessionToken(getCookie(c), runtime.config)
    status = runtime.service.status(sessionToken)
  } catch {
    return jsonError(c, 503, 'Authentication is temporarily unavailable.', 'auth-unavailable')
  }
  if (!status.authenticated || !status.user) {
    // A revoked/expired/disabled session can still have a process-local
    // Diary capability until the next explicit lock. Remove that capability
    // as soon as the auth boundary observes the invalid session so a later
    // request cannot retain an otherwise stale DEK in server memory.
    const invalidSessionId = status.session?.session?.id
    if (!readOnlyAuth && invalidSessionId !== undefined) {
      await runtime.diaryAccess.invalidateAuthSession(invalidSessionId)
    }
    return jsonError(c, 401, 'Authentication required.', 'auth-session-required')
  }

  // Reuse the lookup result already produced by status(); maintenance must
  // never perform a second raw-token lookup. A valid status without its
  // session record is an internal consistency failure, not an invitation to
  // continue into the protected handler.
  if (!status.session || status.session.status !== 'valid' || !status.session.session) {
    return jsonError(c, 503, 'Authentication is temporarily unavailable.', 'auth-unavailable')
  }
  try {
    // Preview also reads the matching Exchange snapshot. Neither request may
    // touch last_seen_at or schedule pruning. Keep normal invalidation and CSRF.
    const exchangeRead = method === 'POST' && c.req.path === '/api/ledger/exchange-preview'
      || method === 'GET' && c.req.path === '/api/ledger/exchange-export'
    if (!readOnlyAuth && !exchangeRead) runtime.service.maintainAuthenticatedSession(status.session.session)
  } catch {
    return jsonError(c, 503, 'Authentication is temporarily unavailable.', 'auth-unavailable')
  }

  // Keep the context deliberately safe and minimal. Existing handlers do
  // not depend on it yet; it is the owner-identity seam for capability
  // binding. The session token itself never enters route context.
  c.set('authUser', { id: status.user.id, username: status.user.username })
  c.set('authSessionId', status.session.session.id)

  if (isUnsafeMethod(method)) {
    // A tab from the replaced instance can acquire a new cookie indirectly
    // when another tab signs in. Origin alone cannot prove generation.
    const header = c.req.header(NUVYN_INSTANCE_GENERATION_HEADER)
    const browser = c.req.header('Origin') !== undefined || c.req.header('Sec-Fetch-Site') !== undefined
    if ((browser && runtime.instanceGeneration !== NUVYN_LEGACY_INSTANCE_GENERATION || header !== undefined)
      && header !== runtime.instanceGeneration) {
      return jsonError(c, 409, 'This tab belongs to an older instance. Reload Nuvyn.', 'instance-generation-changed')
    }
    const csrf = checkCsrfHeaders(c.req.raw.headers, method, runtime.config)
    if (!csrf.ok) return jsonError(c, 403, csrf.message, csrf.code)

    if ((readOnlyAuth || method === 'POST' && ORIGIN_REQUIRED_UPLOADS.has(c.req.path))
      && !runtime.config.allowedOrigins.includes(c.req.raw.headers.get('origin') ?? '')) {
      return jsonError(c, 403, 'Request origin is required.', 'csrf-origin-mismatch')
    }

    // A body-bearing mutation must be JSON. Wire-level framing headers are
    // inspected without consuming the stream, so streaming handlers remain
    // intact.
    if (requestHasBody(c.req.raw) && requiresJsonBody(method, c.req.path)) {
      const content = checkJsonContentType(c.req.raw.headers)
      if (!content.ok) return jsonError(c, 415, content.message, content.code)
    }
  }

  return next()
}

export { PUBLIC_ENDPOINTS, isPublicEndpoint, requiresJsonBody }
