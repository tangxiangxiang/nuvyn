import { Hono, type Handler } from 'hono'
import { DATA_REPAIR_BACKUP_PATH, DATA_REPAIR_PLAN_PATH } from '../../shared/dataIntegrity.js'
import { assertJsonContentType, readBoundedBody } from '../apiBody.js'
import { ApiRequestError, apiErrorResponse } from '../apiErrors.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { AuthServiceError } from '../auth/service.js'
import { findSessionById } from '../auth/session.js'
import { MissingNoteRepairPreparation } from '../dataRepair.js'
import { getDataDir, getDb } from '../db.js'
import { MigrationError, requireMigration } from '../migration/errors.js'
import { getServingMigrationWorkspace } from '../migration/onlineWorkspace.js'
import { CONTENT_DIR } from '../paths.js'

type Env = { Variables: { authSessionId: number; authUser: { id: number } } }
const routes = new Hono<Env>()
const preparation = new MissingNoteRepairPreparation()
const invalidRequest = () => new ApiRequestError('data-repair-invalid-request', 400, 'Invalid repair preparation request.')

async function body(request: Request, signal: AbortSignal): Promise<Record<string, unknown>> {
  assertJsonContentType(request)
  const bytes = await readBoundedBody(request, 8192, 'data-repair-request-too-large', 'Repair request is too large.', signal)
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidRequest()
    return value as Record<string, unknown>
  } catch { throw invalidRequest() }
  finally { bytes.fill(0) }
}

const responseCodes = new Set([
  'data-repair-not-supported', 'data-repair-storage-unverified', 'data-repair-target-present',
  'data-repair-issue-not-found', 'data-repair-backup-too-large', 'data-repair-plan-limit',
  'data-repair-plan-not-found', 'data-repair-plan-stale', 'instance-maintenance-busy',
  'data-repair-backup-unavailable', 'insufficient-space', 'data-repair-cancelled',
])

const prepare: Handler<Env> = async c => {
  const auth = getAuthRuntime()
  const owner = { user: c.get('authUser')?.id, session: c.get('authSessionId') }
  const sessionValid = () => {
    if (!auth || getAuthRuntime() !== auth || !owner.user || !owner.session) return false
    const lookup = findSessionById(auth.db, owner.session)
    return lookup.status === 'valid' && lookup.user?.id === owner.user
  }
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(45_000)])
  c.header('Cache-Control', 'no-store')
  try {
    requireMigration(auth && sessionValid(), 'auth-session-required')
    const source = { vault: CONTENT_DIR, data: getDataDir(), db: getDb() }
    const input = await body(c.req.raw, signal)
    if (c.req.path === DATA_REPAIR_PLAN_PATH) {
      const { issueId, resource, ...extra } = input
      if (Object.keys(extra).length || typeof issueId !== 'string' || !/^[a-f0-9]{24}$/.test(issueId)
        || typeof resource !== 'string' || Buffer.byteLength(resource) > 1024) throw invalidRequest()
      const plan = await preparation.preview(source, owner, issueId, resource, signal)
      requireMigration(sessionValid(), 'auth-session-required')
      return c.json(plan)
    }
    const { planId, ownerPassword, backupPassword, confirmed, externalWritersPaused, ...extra } = input
    delete input.ownerPassword
    delete input.backupPassword
    if (Object.keys(extra).length || typeof planId !== 'string' || !/^[a-f0-9-]{36}$/.test(planId)
      || typeof ownerPassword !== 'string' || typeof backupPassword !== 'string' || ownerPassword === backupPassword
      || [...backupPassword].length < 12 || Buffer.byteLength(backupPassword) > 1024
      || confirmed !== true || externalWritersPaused !== true) throw invalidRequest()
    const workspace = getServingMigrationWorkspace()
    requireMigration(workspace, 'data-repair-backup-unavailable')
    const password = Buffer.from(backupPassword, 'utf8')
    try {
      const backup = await preparation.backup({ source, owner, planId, workspace, password, signal, sessionValid,
        authorize: () => auth.service.reauthenticateOwner(owner.user, owner.session, ownerPassword, signal) })
      requireMigration(sessionValid(), 'auth-session-required')
      return c.body(new Uint8Array(backup), 200, {
        'Content-Type': 'application/octet-stream', 'Content-Length': String(backup.length),
        'Content-Disposition': 'attachment; filename="nuvyn-note-repair-' + planId + '.nuvyn-repair"',
        'X-Content-Type-Options': 'nosniff',
      })
    } finally { password.fill(0) }
  } catch (error) {
    if (error instanceof AuthServiceError) {
      if (error.retryAfterMs) c.header('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
      return c.json({ code: error.code, error: error.message }, error.status)
    }
    if (error instanceof MigrationError) {
      if (error.code === 'auth-session-required') return c.json({ code: error.code, error: 'Authentication required.' }, 401)
      if (responseCodes.has(error.code)) return c.json({ code: error.code, error: 'Repair preparation could not be completed.' }, 409)
    }
    if (signal.aborted) return c.json({ code: 'data-repair-cancelled', error: 'Repair preparation was cancelled.' }, 409)
    return apiErrorResponse(c, error, { code: 'data-repair-failed', message: 'Repair preparation failed.' })
  }
}

routes.post(DATA_REPAIR_PLAN_PATH, prepare)
routes.post(DATA_REPAIR_BACKUP_PATH, prepare)

export default routes
