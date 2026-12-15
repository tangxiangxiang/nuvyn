import { Hono, type Handler } from 'hono'
import { applyCleanup, backupCleanup, planCleanup } from '../dataCleanup.js'
import { matchesReview } from './dataIntegrity.js'
import { CLEANUP_MAX_ROWS, CLEANUP_PLAN, CLEANUP_BACKUP, CLEANUP_APPLY, DATA_REPAIR_ATTACHMENT_PLAN_PATH, DATA_REPAIR_ATTACHMENT_BACKUP_PATH, DATA_REPAIR_ATTACHMENT_APPLY_PATH, DATA_REPAIR_APPLY_PATH, DATA_REPAIR_BACKUP_PATH, DATA_REPAIR_CANDIDATES_PATH, DATA_REPAIR_MAX_BACKUP_BYTES, DATA_REPAIR_PLAN_PATH } from '../../shared/dataIntegrity.js'
import { assertJsonContentType, readBoundedBody } from '../apiBody.js'
import { ApiRequestError, apiErrorResponse } from '../apiErrors.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { AuthServiceError } from '../auth/service.js'
import { findSessionById } from '../auth/session.js'
import { AttachmentRebindPreparation } from '../dataRepairAttachment.js'
import { MissingNoteRepairPreparation } from '../dataRepair.js'
import { getDataDir, getDb } from '../db.js'
import { MigrationError, requireMigration } from '../migration/errors.js'
import { receivePackage, shortSecret } from '../migration/setupPackage.js'
import { requireCapacity } from '../migration/inventory.js'
import { MAX_ENVELOPE_BYTES, ENVELOPE_OVERHEAD_BYTES } from '../migration/envelope.js'
import { getServingMigrationWorkspace } from '../migration/onlineWorkspace.js'
import { CONTENT_DIR } from '../paths.js'

type Env = { Variables: { authSessionId: number; authUser: { id: number } } }
const routes = new Hono<Env>()
const preparation = new MissingNoteRepairPreparation()
const rebind = new AttachmentRebindPreparation()
const invalidRequest = () => new ApiRequestError('data-repair-invalid-request', 400, 'Invalid repair preparation request.')

async function body(request: Request, signal: AbortSignal): Promise<Record<string, unknown>> {
  assertJsonContentType(request)
  const max = [CLEANUP_PLAN, CLEANUP_APPLY, DATA_REPAIR_APPLY_PATH, DATA_REPAIR_ATTACHMENT_APPLY_PATH].includes(new URL(request.url).pathname) ? Math.ceil(DATA_REPAIR_MAX_BACKUP_BYTES * 4 / 3) + 8192 : 8192
  const bytes = await readBoundedBody(request, max, 'data-repair-request-too-large', 'Repair request is too large.', signal)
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
  'data-repair-source-unverified', 'data-repair-source-not-previewed', 'data-repair-backup-mismatch',
  'data-repair-attachment-conflict', 'data-repair-attachment-trash-conflict', 'data-repair-attachment-unverifiable',
  'data-repair-attachment-references-unverified', 'data-repair-attachment-verification-failed',
  'invalid-package-size', 'invalid-setup-package-request', 'package-authentication-failed', 'invalid-package-password-length',
  'pending-cross-store-operation', 'storage-pairing-package-mismatch',
  'data-repair-parent-missing', 'data-repair-recovery-pending', 'data-repair-restore-verification-failed',
])

const prepare: Handler<Env> = async c => {
  const auth = getAuthRuntime()
  const owner = { user: c.get('authUser')?.id, session: c.get('authSessionId') }
  const sessionValid = () => {
    if (!auth || getAuthRuntime() !== auth || !owner.user || !owner.session) return false
    const lookup = findSessionById(auth.db, owner.session)
    return lookup.status === 'valid' && lookup.user?.id === owner.user
  }
  const uploading = c.req.path === DATA_REPAIR_ATTACHMENT_PLAN_PATH
  const cleanup = [CLEANUP_PLAN, CLEANUP_BACKUP, CLEANUP_APPLY].includes(c.req.path)
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(uploading || cleanup ? 5 * 60_000 : 45_000)])
  c.header('Cache-Control', 'no-store')
  try {
    requireMigration(auth && sessionValid(), 'auth-session-required')
    const source = { vault: CONTENT_DIR, data: getDataDir(), db: getDb() }
    if (uploading) {
      const headers = c.req.raw.headers
      if (headers.get('content-type') !== 'application/octet-stream') throw invalidRequest()
      const ownerPassword = shortSecret(headers, 'x-nuvyn-owner-password', 1024)
      const resource = shortSecret(headers, 'x-nuvyn-attachment-path', 1024)
      const issueId = headers.get('x-nuvyn-issue-id') ?? ''
      const trustedDigest = headers.get('x-nuvyn-trusted-package-sha256') ?? ''
      const sizeValue = headers.get('content-length') ?? headers.get('x-nuvyn-package-size') ?? ''
      const size = Number(sizeValue)
      if (!ownerPassword || !/^[a-f0-9]{24}$/.test(issueId) || !/^[a-f0-9]{64}$/.test(trustedDigest)
        || headers.get('x-nuvyn-trusted-historical-source') !== 'true'
        || !/^\d+$/.test(sizeValue) || !Number.isSafeInteger(size) || size <= ENVELOPE_OVERHEAD_BYTES || size > MAX_ENVELOPE_BYTES)
        throw invalidRequest()
      const workspace = getServingMigrationWorkspace()
      requireMigration(workspace, 'data-repair-backup-unavailable')
      await auth.service.reauthenticateOwner(owner.user, owner.session, ownerPassword, signal)
      const password = Buffer.from(shortSecret(headers, 'x-nuvyn-package-password', 1024))
      try {
        return c.json(await rebind.preview({ source, owner, signal, sessionValid, workspace, issueId, resource, trustedDigest, password,
          receive: async job => {
            await requireCapacity(job, 3 * size + 32 * 1024 ** 2)
            return receivePackage(c.req.raw, job, size, signal)
          } }))
      } finally { password.fill(0) }
    }
    const input = await body(c.req.raw, signal)
    if (c.req.path === CLEANUP_PLAN) {
      const { reviewId, ids } = input
      if (Object.keys(input).length !== 2 || typeof reviewId !== 'string' || !Array.isArray(ids)
        || !ids.length || ids.length > CLEANUP_MAX_ROWS || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) throw invalidRequest()
      requireMigration(matchesReview(owner.session, reviewId, ids), 'data-repair-plan-stale')
      return c.json(await planCleanup({ source, owner, signal, sessionValid }, ids))
    }
    if (c.req.path === DATA_REPAIR_PLAN_PATH) {
      const { issueId, resource, ...extra } = input
      if (Object.keys(extra).length || typeof issueId !== 'string' || !/^[a-f0-9]{24}$/.test(issueId)
        || typeof resource !== 'string' || Buffer.byteLength(resource) > 1024) throw invalidRequest()
      const plan = await preparation.preview(source, owner, issueId, resource, signal)
      requireMigration(sessionValid(), 'auth-session-required')
      return c.json(plan)
    }
    const { planId, ownerPassword, backupPassword, confirmed, externalWritersPaused, commitSha, savedBackup, backupSaved, ...extra } = input
    if (typeof planId !== 'string' || !/^[a-f0-9-]{36}$/.test(planId)) throw invalidRequest()
    const scope = { source, owner, planId, signal, sessionValid }
    if (c.req.path === DATA_REPAIR_CANDIDATES_PATH) {
      if (Object.keys(input).length !== 1) throw invalidRequest()
      return c.json({ candidates: await preparation.candidates(scope) })
    }
    delete input.ownerPassword
    delete input.backupPassword
    if (Object.keys(extra).length || typeof ownerPassword !== 'string' || Buffer.byteLength(ownerPassword) > 1024
      || commitSha !== undefined && (typeof commitSha !== 'string' || !/^[a-f0-9]{40}$/.test(commitSha))
      || confirmed !== true || externalWritersPaused !== true) throw invalidRequest()
    const workspace = getServingMigrationWorkspace()
    requireMigration(workspace, 'data-repair-backup-unavailable')
    const authorize = () => auth.service.reauthenticateOwner(owner.user, owner.session, ownerPassword, signal)
    const applyingAttachment = c.req.path === DATA_REPAIR_ATTACHMENT_APPLY_PATH
    const applyingCleanup = c.req.path === CLEANUP_APPLY
    const backingAttachment = c.req.path === DATA_REPAIR_ATTACHMENT_BACKUP_PATH
    if ((cleanup || applyingAttachment || backingAttachment) && commitSha !== undefined) throw invalidRequest()
    if (c.req.path === DATA_REPAIR_APPLY_PATH || applyingAttachment || applyingCleanup) {
      if (backupSaved !== true || backupPassword !== undefined || (c.req.path === DATA_REPAIR_APPLY_PATH && !commitSha) || typeof savedBackup !== 'string'
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(savedBackup) || savedBackup.length % 4 !== 0) throw invalidRequest()
      const backup = Buffer.from(savedBackup, 'base64')
      requireMigration(backup.toString('base64') === savedBackup, 'data-repair-backup-mismatch')
      if (applyingCleanup) return c.json(await applyCleanup({ ...scope, backup, authorize }))
      if (applyingAttachment) return c.json(await rebind.apply({ ...scope, backup, authorize }))
      if (!commitSha) throw invalidRequest()
      return c.json(await preparation.restore({ ...scope, workspace, backup, commitSha, authorize }))
    }
    if (backupSaved !== undefined || savedBackup !== undefined || typeof backupPassword !== 'string'
      || ownerPassword === backupPassword || [...backupPassword].length < 12 || Buffer.byteLength(backupPassword) > 1024) throw invalidRequest()
    const password = Buffer.from(backupPassword, 'utf8')
    try {
      const backup = cleanup ? await backupCleanup({ ...scope, workspace, password, authorize }) : backingAttachment
        ? await rebind.backup({ ...scope, workspace, password, authorize })
        : await preparation.backup({ ...scope, workspace, password, commitSha, authorize })
      requireMigration(sessionValid(), 'auth-session-required')
      return c.body(new Uint8Array(backup), 200, {
        'Content-Type': 'application/octet-stream', 'Content-Length': String(backup.length),
        'Content-Disposition': 'attachment; filename="nuvyn-' + (cleanup ? 'cleanup-' : backingAttachment ? 'attachment-rebind-' : 'note-repair-') + planId + '.nuvyn-repair"',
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
routes.post(DATA_REPAIR_CANDIDATES_PATH, prepare)
routes.post(DATA_REPAIR_APPLY_PATH, prepare)

routes.post(DATA_REPAIR_ATTACHMENT_PLAN_PATH, prepare)
routes.post(DATA_REPAIR_ATTACHMENT_BACKUP_PATH, prepare)
routes.post(DATA_REPAIR_ATTACHMENT_APPLY_PATH, prepare)

routes.post(CLEANUP_PLAN, prepare)
routes.post(CLEANUP_BACKUP, prepare)
routes.post(CLEANUP_APPLY, prepare)

export default routes
