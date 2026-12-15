import { persistResetAuthorization } from '../instanceReset/authorization.js'
import type { ResetRuntimeScope } from '../instanceReset/runtime.js'
import { resetControlPath } from '../instanceReset/paths.js'
import { checkInstallCapacity, loadLocalRestore, preflightLocalRestore, reserveLocalRestore, stageLocalRestore } from './inPlaceRestore.js'
import { isPartialManifest } from './package.js'
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { Hono } from 'hono'
import { MIGRATION_OWNER_RESTORE_PATH, MIGRATION_RESTORE_STATUS_PATH, MIGRATION_SETUP_RESTORE_PATH } from '../../shared/instanceMigration.js'
import { inPlaceResetOutcome, inPlaceResetSetupToken } from '../instanceReset/browser.js'
import { readBoundedBody } from '../apiBody.js'
import { checkCsrfHeaders } from '../auth/csrf.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { AuthServiceError } from '../auth/service.js'
import { findSessionById } from '../auth/session.js'
import { confirmBrowserRestore, reserveBrowserRestore, retainedCutover, stageBrowserRestore, type BrowserRestoreResult } from './browserRestoreCandidate.js'
import { checkBrowserRestorePaths } from './cutover.js'
import { ENVELOPE_OVERHEAD_BYTES, MAX_ENVELOPE_BYTES } from './envelope.js'
import { MigrationError, requireMigration } from './errors.js'
import { exportDiagnostic } from './exportDiagnostics.js'
import { instanceWriteBarrier } from './barrier.js'
import { requireCapacity } from './inventory.js'
import type { RestoreKeyEnvironment } from './restore.js'
import { receivePackage, shortSecret } from './setupPackage.js'

type Variables = { authSessionId: number; authUser: { id: number } }
type RestoreConfiguration = { vault: string; data: string; control: string }
type Deps = ({ local?: false; workDir: string; target: RestoreConfiguration; targetKeyEnv: RestoreKeyEnvironment }
  | { local: true; target: ResetRuntimeScope }) & { restart: (id: string) => void }
type Job = {
  id: string; identity: string; state: 'uploading' | 'ready' | 'confirming' | 'confirmed'
  completeness?: 'complete' | 'partial'
  cancel: AbortController; reserved?: Awaited<ReturnType<typeof reserveBrowserRestore>>
  local?: Awaited<ReturnType<typeof reserveLocalRestore>>
  digest?: string
  packageId?: string; timer?: NodeJS.Timeout; done?: Promise<void>
}

let configuration: Deps | undefined
let current: Job | undefined
let latestResult: BrowserRestoreResult | undefined

export function browserRestoreInProgress() {
  return current !== undefined
}

export function startBrowserRestore(deps: Deps, result?: BrowserRestoreResult) {
  configuration = deps
  latestResult = result
}

async function finish(job: Job, remove: boolean) {
  clearInterval(job.timer)
  const workspace = job.local ?? job.reserved?.workspace
  try { if (remove) await workspace?.clean() }
  finally {
    try { await workspace?.release() }
    finally { if (current === job) current = undefined }
  }
}

export async function stopBrowserRestore() {
  configuration = undefined
  const job = current
  if (!job) return
  if (job.state !== 'confirmed') job.cancel.abort()
  if (job.state === 'ready') await finish(job, true)
  else await job.done
}

const routes = new Hono<{ Variables: Variables; Bindings: { outgoing?: ServerResponse } }>()

// Status carries only the outcome of an unguessable upload ID, no owner,
// manifest, paths, data, or capability to operate the instance.
routes.get(MIGRATION_RESTORE_STATUS_PATH, c => {
  c.header('Cache-Control', 'no-store')
  const id = c.req.header('X-Nuvyn-Restore-Id') ?? ''
  const result = latestResult?.id === id ? latestResult.outcome : inPlaceResetOutcome(id)
  return result ? c.json({ result }) : c.body(null, 404)
})

for (const route of [MIGRATION_SETUP_RESTORE_PATH, MIGRATION_OWNER_RESTORE_PATH]) {
  const fresh = route === MIGRATION_SETUP_RESTORE_PATH
  routes.get(route, async c => {
    c.header('Cache-Control', 'no-store')
    const deps = configuration
    const auth = getAuthRuntime()
    if (!deps || !auth || (fresh && auth.service.ownerExists())) return c.json({ enabled: false })
    if (deps.local) return c.json({ enabled: true, retainedRollback: false })
    try {
      const retainedRollback = await retainedCutover(deps.target)
      if (!retainedRollback) await checkBrowserRestorePaths(deps.target, deps.workDir)
      return c.json({ enabled: !retainedRollback, retainedRollback })
    } catch (error) {
      const { code, systemCode } = exportDiagnostic('', 'preparing', error)
      console.warn('[nuvyn] restore unavailable', { code, systemCode })
      return c.json({ enabled: false, retainedRollback: false })
    }
  })

  routes.on(['POST', 'PUT', 'DELETE'], route, async c => {
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    const fail = (code: string, status: 400 | 401 | 403 | 409 | 413 | 415 | 429 | 503) =>
      c.json({ code, error: 'Could not prepare or apply the migration package.' }, status)
    const deps = configuration
    const auth = getAuthRuntime()
    if (!deps || !auth) return fail('migration-online-disabled', 503)
    const request = c.req.raw
    if (!checkCsrfHeaders(request.headers, request.method, auth.config).ok
      || !auth.config.allowedOrigins.includes(request.headers.get('origin') ?? '')) return fail('csrf-origin-mismatch', 403)
    const session = c.get('authSessionId')
    const user = c.get('authUser')?.id
    const identity = fresh ? 'setup' : `${user}:${session}`
    function authorized() {
      if (getAuthRuntime() !== auth) return false
      if (fresh) return !auth!.service.ownerExists()
      const currentSession = findSessionById(auth!.db, session)
      return currentSession.status === 'valid' && currentSession.user?.id === user
    }

    let validatingPackage = false
    try {
      requireMigration(authorized(), fresh ? 'already-initialized' : 'auth-session-required')
      if (fresh) {
        const supplied = shortSecret(request.headers, 'X-Nuvyn-Setup-Token', 256)
        auth.service.authorizeSetupPackage(supplied || await inPlaceResetSetupToken(c, auth, true))
      }
      if (request.method !== 'POST') {
        const job = current
        if (job?.state === 'confirmed' && job.identity === identity && job.id === request.headers.get('X-Nuvyn-Restore-Id')) {
          return fail('reset-forward-recovery-required', 409)
        }
        if (!job || job.identity !== identity || job.id !== request.headers.get('X-Nuvyn-Restore-Id') || job.state !== 'ready') {
          return fail('migration-job-not-found', 409)
        }
        if (request.method === 'PUT' && job.completeness === 'partial') {
          return fail('partial-package-not-restorable', 409)
        }
        job.state = 'confirming' // Reserve synchronously before any awaits.
        let resolveDone!: () => void
        job.done = new Promise(resolve => { resolveDone = resolve })
        let confirmed = false
        try {
          if (request.method === 'DELETE') {
            await finish(job, true)
            return c.body(null, 204)
          }
          if (request.headers.get('content-type') !== 'application/json') return fail('invalid-content-type', 415)
          const signal = AbortSignal.any([request.signal, job.cancel.signal, AbortSignal.timeout(deps.local ? 180_000 : 30_000)])
          const bytes = await readBoundedBody(request, 8192, 'migration-invalid-request', 'Invalid request.', signal)
          try {
            const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
            requireMigration(value?.confirmReplacement === true && value?.externalWritersPaused === true
              && Object.keys(value).every(k => ['confirmReplacement', 'externalWritersPaused', 'ownerPassword'].includes(k)),
            'migration-invalid-request')
            try { if (!fresh) await auth.service.reauthenticateOwner(user!, session, value.ownerPassword, signal) }
            finally { value.ownerPassword = '' }
          } finally { bytes.fill(0) }
          await instanceWriteBarrier.freeze(signal, async () => {
            instanceWriteBarrier.requireOpenAdmission()
            requireMigration(authorized(), fresh ? 'already-initialized' : 'auth-session-required')
            if (deps.local) {
              requireMigration(job.digest && job.local, 'restore-confirmation-invalid')
              const staged = await loadLocalRestore({ ...deps.target, control: resetControlPath(deps.target.data) },
                job.id, job.digest, signal)
              await checkInstallCapacity(deps.target, staged.manifest)
              await persistResetAuthorization(deps.target, auth.db, {
                id: job.id, owner: fresh ? 0 : user!, restore: { mode: fresh ? 'setup' : 'owner', digest: job.digest },
              }, () => requireMigration(authorized() && current === job && configuration === deps, 'auth-session-required'), signal)
            } else await confirmBrowserRestore(job.reserved!.workspace, deps.target, job.reserved!.generations, job.id, job.packageId!, signal)
            job.state = 'confirmed'
            confirmed = true
            instanceWriteBarrier.closeAdmission()
          })
          // Hand off only after the final response is flushed or the client
          // disconnects. Neither a keep-alive socket nor a lost browser
          // connection may stall an already confirmed replacement.
          const response = c.env?.outgoing
          const restart = () => {
            response?.off('finish', restart).off('close', restart)
            setImmediate(() => deps.restart(job.id))
          }
          if (!response || response.writableFinished || response.destroyed) restart()
          else {
            response.once('finish', restart)
            response.once('close', restart)
          }
          c.header('Connection', 'close')
          await finish(job, false)
          return c.json({ result: 'restore-accepted' }, 202)
        } finally {
          try {
            if (!confirmed && current === job) {
              if (job.cancel.signal.aborted) await finish(job, true)
              else job.state = 'ready'
            }
          } finally { resolveDone() }
        }
      }

      if (request.headers.get('content-type') !== 'application/octet-stream') return fail('invalid-content-type', 415)
      const size = Number(request.headers.get('content-length'))
      if (!request.body || !Number.isSafeInteger(size) || size <= ENVELOPE_OVERHEAD_BYTES || size > MAX_ENVELOPE_BYTES) {
        return fail('invalid-package-size', 413)
      }
      if (current) return fail('migration-job-busy', 409)
      const password = Buffer.from(shortSecret(request.headers, 'X-Nuvyn-Package-Password', 1024))
      let resolveDone!: () => void
      const job: Job = {
        id: randomUUID(), identity, state: 'uploading', cancel: new AbortController(),
        done: new Promise(resolve => { resolveDone = resolve }),
      }
      current = job
      let ready = false
      const expire = () => {
        job.cancel.abort()
        if (job.state === 'ready') {
          job.state = 'confirming'
          job.done = finish(job, true).catch(() => console.warn('[nuvyn] migration: restore workspace cleanup failed'))
        }
      }
      const check = () => {
        try { if (authorized()) return } catch { /* No authorizing session remains. */ }
        expire()
      }
      job.timer = setInterval(check, 1000)
      job.timer.unref()
      const signal = AbortSignal.any([job.cancel.signal, request.signal, AbortSignal.timeout(30 * 60_000)])
      try {
        requireMigration(password.length >= 12, 'migration-invalid-request')
        if (deps.local) job.local = await reserveLocalRestore(deps.target, job.id)
        else job.reserved = await reserveBrowserRestore(deps.workDir, deps.target)
        const dir = job.local?.job ?? job.reserved!.workspace.job
        await requireCapacity(dir, 3 * size + 32 * 1024 ** 2)
        const filename = await receivePackage(request, dir, size, signal)
        validatingPackage = true
        const manifest = await (async () => {
          if (!deps.local) return stageBrowserRestore(job.reserved!.workspace, filename, password, deps.target, deps.targetKeyEnv, signal)
          const candidate = await stageLocalRestore(dir, filename, password, deps.target.env, signal)
          validatingPackage = false
          if (!isPartialManifest(candidate.manifest)) {
            requireMigration(candidate.manifest.pairing, 'storage-pairing-required')
            await preflightLocalRestore(deps.target, job.id, candidate.digest, deps.target.env, signal)
          }
          job.digest = candidate.digest
          return candidate.manifest
        })()
        validatingPackage = false
        check()
        signal.throwIfAborted()
        job.packageId = manifest.packageId
        job.completeness = isPartialManifest(manifest) ? 'partial' : 'complete'
        job.state = 'ready'
        ready = true
        const deadline = Date.now() + 10 * 60_000
        clearInterval(job.timer)
        job.timer = setInterval(() => { if (Date.now() >= deadline) expire(); else check() }, 1000)
        job.timer.unref()
        return c.json({
          id: job.id,
          result: 'package-verified',
          snapshotAt: manifest.snapshotAt,
          schemaVersion: manifest.schemaVersion,
          completeness: isPartialManifest(manifest) ? 'partial' : 'complete',
          ...(deps.local ? { inPlace: true } : {}),
          pairing: manifest.pairing ? 'paired' : 'unpaired',
          ...(isPartialManifest(manifest) ? { integrity: manifest.integrity } : {}),
        })
      } finally {
        password.fill(0)
        try { if (!ready) await finish(job, true) }
        finally { resolveDone() }
      }
    } catch (error) {
      if (error instanceof AuthServiceError) {
        if (error.retryAfterMs) c.header('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
        if (error.status !== 500) return fail(error.code, error.status)
      }
      const { type, code, systemCode, stack } = exportDiagnostic('', validatingPackage ? 'verifying' : 'preparing', error)
      console.warn('[nuvyn] migration-restore', { type, code, systemCode, stack })
      if (systemCode === 'EBUSY' || systemCode === 'SQLITE_BUSY' || systemCode === 'SQLITE_LOCKED') return fail('reset-windows-handle-unavailable', 503)
      if (systemCode === 'ENOTSUP' || systemCode === 'EOPNOTSUPP' || systemCode === 'EXDEV') return fail('reset-filesystem-unsupported', 503)
      if (code === 'migration-permission-denied' || code === 'migration-workspace-unavailable' || code === 'insufficient-space') return fail(code, 503)
      if (error instanceof MigrationError) {
        switch (error.code) {
          case 'reset-in-progress': case 'reset-forward-recovery-required': return fail('reset-forward-recovery-required', 409)
          case 'reset-storage-owner-unverified': case 'reset-storage-unsafe-path': case 'reset-storage-nested-mount':
          case 'reset-storage-content-changed': case 'reset-storage-identity-changed': case 'reset-source-changed':
          case 'reset-source-identity-invalid': case 'source-changed': case 'restore-confirmation-invalid':
          case 'restore-staged-content-changed': case 'restore-target-not-empty': case 'reset-storage-unrecognized-entry':
          case 'already-initialized': case 'instance-maintenance-busy': case 'migration-job-busy': case 'cutover-control-already-used': case 'restore-target-changed':
            return fail(error.code, 409)
          case 'auth-session-required': return fail(error.code, 401)
          case 'invalid-package-size': return fail(error.code, 413)
          case 'reset-windows-filesystem-unverified': case 'reset-windows-handle-unavailable': case 'reset-filesystem-unsupported':
          case 'dev-reset-windows-acl-unverified': case 'reset-control-unverified': case 'unsafe-online-workspace':
          case 'cutover-directory-not-private': case 'cutover-target-not-owned': case 'cutover-target-not-renameable':
          case 'restore-target-master-key-mismatch': case 'cutover-filesystem-unsupported': return fail(error.code, 503)
          case 'package-authentication-failed': case 'migration-invalid-request': case 'invalid-setup-package-request':
            return fail(error.code, 400)
          case 'partial-package-not-restorable': case 'storage-pairing-required': return fail(error.code, 409)
          case 'storage-pairing-package-mismatch': case 'storage-pairing-mismatched':
          case 'storage-pairing-incomplete': case 'storage-pairing-unverified': return fail(error.code, 400)
          default: return validatingPackage ? fail('migration-package-invalid', 400) : fail('migration-restore-failed', 503)
        }
      }
      if (error instanceof SyntaxError) return fail('migration-invalid-request', 400)
      return fail('migration-restore-failed', 503)
    }
  })
}

export default routes
