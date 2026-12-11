import { mkdir, open, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { Hono } from 'hono'
import { ApiRequestError, apiErrorResponse } from '../apiErrors.js'
import { assertJsonContentType, readBoundedBody } from '../apiBody.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { findSessionById } from '../auth/session.js'
import { AuthServiceError } from '../auth/service.js'
import { getDataDir, getDb } from '../db.js'
import { readCanonicalEnv } from '../env.js'
import { CONTENT_DIR } from '../paths.js'
import { instanceWriteBarrier, ONLINE_EXPORT_PATH } from './barrier.js'
import { MigrationError, requireMigration } from './errors.js'
import { acquireOnlineWorkspace } from './onlineWorkspace.js'
import { exportCapturedPackage } from './package.js'
import { captureLiveSnapshot } from './snapshot.js'
import { setupPackages } from './setupPackage.js'

const MAX_BODY = 8192
const REQUEST_TIMEOUT = 30_000
const EXPORT_TIMEOUT = 30 * 60_000
const DOWNLOAD_TIMEOUT = 15 * 60_000
const CHUNK = 1024 * 1024

type ExportStage = 'preparing' | 'quiescing' | 'snapshotting' | 'packaging' | 'verifying' | 'ready' | 'cancelling'
type ActiveExport = { session: number; user: number; stage: ExportStage; controller: AbortController; done: Promise<void> }
type Variables = { authSessionId: number; authUser: { id: number } }

async function readCredentials(request: Request, signal: AbortSignal) {
  assertJsonContentType(request)
  const bytes = await readBoundedBody(request, MAX_BODY, 'migration-request-too-large', 'Export request is too large.', signal)
  try {
    let value: unknown
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
    catch { throw new ApiRequestError('migration-invalid-request', 400, 'Invalid export request.') }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new ApiRequestError('migration-invalid-request', 400, 'Invalid export request.')
    }
    const { ownerPassword, packagePassword, externalWritersPaused, ...unknown } = value as Record<string, unknown>
    if (Object.keys(unknown).length || typeof ownerPassword !== 'string' || typeof packagePassword !== 'string'
      || [...packagePassword].length < 12 || Buffer.byteLength(packagePassword) > 1024 || ownerPassword === packagePassword) {
      throw new ApiRequestError('migration-invalid-request', 400, 'Use a distinct package password of at least 12 characters.')
    }
    if (externalWritersPaused !== true) {
      throw new ApiRequestError('migration-external-writers-not-paused', 400, 'Confirm that external storage writers are paused.')
    }
    return { ownerPassword, packagePassword: Buffer.from(packagePassword, 'utf8') }
  } finally { bytes.fill(0) }
}

function openDownload(file: FileHandle, size: number, signal: AbortSignal, authorize: () => boolean,
  finish: () => Promise<void>): ReadableStream<Uint8Array> {
  let position = 0
  let completion: Promise<void> | undefined
  let out: ReadableStreamDefaultController<Uint8Array>
  const release = () => completion ??= (async () => {
    signal.removeEventListener('abort', abort)
    try { await file.close() } finally { await finish() }
  })()
  const abort = () => {
    out.error(new Error('migration-download-aborted'))
    void release().catch(() => {})
  }
  return new ReadableStream({
    start(controller) {
      out = controller
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    },
    async pull(controller) {
      try {
        signal.throwIfAborted()
        if (!authorize()) throw new Error('migration-download-unauthorized')
        const length = Math.min(CHUNK, size - position)
        if (!length) {
          await release()
          controller.close()
          return
        }
        const { buffer, bytesRead } = await file.read(Buffer.allocUnsafe(length), 0, length, position)
        signal.throwIfAborted()
        if (!bytesRead || !authorize()) throw new Error('migration-download-interrupted')
        position += bytesRead
        controller.enqueue(buffer.subarray(0, bytesRead))
        if (position === size) {
          await release()
          controller.close()
        }
      } catch {
        try { await release() } finally { controller.error(new Error('migration-download-interrupted')) }
      }
    },
    cancel: release,
  })
}

type Dependencies = {
  source: () => { vault: string; data: string; masterKeyEnv: Pick<NodeJS.ProcessEnv, 'NUVYN_MASTER_KEY' | 'NUVYN_MASTER_KEY_FILE'> }
  workDir: () => string | undefined
  db: typeof getDb
  startDisabled?: boolean
}

export function createOnlineExportRoutes(deps: Dependencies) {
  const routes = new Hono<{ Variables: Variables }>()
  let active: ActiveExport | undefined
  let serving = !deps.startDisabled
  routes.use(ONLINE_EXPORT_PATH, async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    if (!getAuthRuntime() || !c.get('authSessionId') || !c.get('authUser')) {
      return c.json({ code: 'auth-session-required', error: 'Authentication required.' }, 401)
    }
    await next()
  })

  routes.get(ONLINE_EXPORT_PATH, c => {
    const owned = active?.session === c.get('authSessionId') && active.user === c.get('authUser').id
    return c.json({ enabled: serving && Boolean(deps.workDir()), stage: owned ? active?.stage : 'idle' })
  })

  routes.delete(ONLINE_EXPORT_PATH, c => {
    if (!active || active.session !== c.get('authSessionId') || active.user !== c.get('authUser').id) {
      return c.json({ code: 'migration-job-not-found', error: 'No export for this session.' }, 404)
    }
    active.stage = 'cancelling'
    active.controller.abort()
    return c.json({ stage: 'cancelling' }, 202)
  })

  routes.post(ONLINE_EXPORT_PATH, async c => {
    const workDir = deps.workDir()
    if (!serving || !workDir) return c.json({ code: 'migration-online-disabled', error: 'Online export is not configured.' }, 503)
    if (active) return c.json({ code: 'migration-job-busy', error: 'An export is already running.' }, 409)
    const auth = getAuthRuntime()!
    let resolveDone!: () => void
    const done = new Promise<void>(resolve => { resolveDone = resolve })
    const job: ActiveExport = {
      session: c.get('authSessionId'), user: c.get('authUser').id, stage: 'preparing', controller: new AbortController(),
      done,
    }
    active = job
    const client = c.req.raw.signal
    const jobSignal = AbortSignal.any([job.controller.signal, client, AbortSignal.timeout(EXPORT_TIMEOUT)])
    const requestSignal = AbortSignal.any([jobSignal, AbortSignal.timeout(REQUEST_TIMEOUT)])
    const canRead = () => {
      try {
        const session = findSessionById(auth.db, job.session)
        return getAuthRuntime() === auth && session.status === 'valid' && session.user?.id === job.user
      } catch { return false }
    }
    const checkSession = () => { if (!canRead()) job.controller.abort(new MigrationError('migration-session-ended')) }
    const monitor = setInterval(checkSession, 1000)
    monitor.unref()
    let workspace: Awaited<ReturnType<typeof acquireOnlineWorkspace>> | undefined
    let handedOff = false
    let file: FileHandle | undefined
    const finish = async () => {
      clearInterval(monitor)
      try { if (workspace) await workspace.clean() }
      catch { console.warn('[nuvyn] migration: could not remove online export workspace') }
      finally {
        try { await workspace?.release() }
        catch { console.warn('[nuvyn] migration: could not release online export workspace') }
        finally {
          if (active === job) active = undefined
          resolveDone()
        }
      }
    }

    try {
      const pass = await readCredentials(c.req.raw, requestSignal)
      const source = deps.source()
      const output = await (async () => {
        try {
          try { await auth.service.reauthenticateOwner(job.user, job.session, pass.ownerPassword, requestSignal) }
          finally { pass.ownerPassword = '' }
          jobSignal.throwIfAborted()
          workspace = await acquireOnlineWorkspace(workDir, source)
          await workspace.clean()
          await mkdir(workspace.job, { mode: 0o700 })
          const target = path.join(workspace.job, 'instance.nuvyn')
          job.stage = 'quiescing'
          await exportCapturedPackage({ workspace: workspace.job, output: target, password: pass.packagePassword, signal: jobSignal },
            source, dir => captureLiveSnapshot(source, deps.db(), dir, jobSignal,
              () => { job.stage = 'snapshotting' }, () => { job.stage = 'packaging' }),
            () => { job.stage = 'verifying' })
          return target
        } finally { pass.packagePassword.fill(0) }
      })()
      checkSession()
      jobSignal.throwIfAborted()
      file = await open(output, 'r')
      const stat = await file.stat()
      requireMigration(stat.isFile() && stat.nlink === 1, 'migration-download-unavailable')
      checkSession()
      jobSignal.throwIfAborted()
      job.stage = 'ready'
      const stream = openDownload(file, stat.size, AbortSignal.any([jobSignal, AbortSignal.timeout(DOWNLOAD_TIMEOUT)]), canRead, finish)
      const response = c.body(stream, 200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(stat.size),
        'Content-Disposition': 'attachment; filename="nuvyn-instance.nuvyn"',
        'X-Accel-Buffering': 'no',
      })
      handedOff = true
      return response
    } catch (error) {
      if (error instanceof AuthServiceError) {
        if (error.retryAfterMs) c.header('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
        return apiErrorResponse(c, new ApiRequestError(error.code, error.status, 'Owner re-authentication did not succeed.'),
          { code: 'migration-auth-failed', message: 'Owner re-authentication did not succeed.' })
      }
      const reason = jobSignal.aborted ? jobSignal.reason : requestSignal.aborted ? requestSignal.reason : error
      if (reason instanceof DOMException && reason.name === 'TimeoutError') {
        return c.json({ code: 'migration-timeout', error: 'The export timed out.' }, 503)
      }
      if (client.aborted || reason instanceof DOMException && reason.name === 'AbortError') {
        return c.json({ code: 'migration-cancelled', error: 'The export was cancelled.' }, 409)
      }
      if (reason instanceof MigrationError) {
        if (reason.code === 'migration-session-ended') return c.json({ code: reason.code, error: 'Authentication required.' }, 401)
        return c.json({ code: reason.code, error: 'A consistent export could not be created.' }, 503)
      }
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC') {
        return c.json({ code: 'insufficient-space', error: 'Not enough export storage.' }, 503)
      }
      return apiErrorResponse(c, error, { code: 'migration-export-failed', message: 'A consistent export could not be created.' })
    } finally {
      if (!handedOff) {
        try { await file?.close() } finally { await finish() }
      }
    }
  })
  return {
    routes,
    start() { serving = true },
    async stop() {
      serving = false
      const job = active
      job?.controller.abort()
      await job?.done
    },
  }
}

export const onlineExports = createOnlineExportRoutes({
  source: () => ({ vault: CONTENT_DIR, data: getDataDir(), masterKeyEnv: {
    NUVYN_MASTER_KEY: process.env.NUVYN_MASTER_KEY,
    NUVYN_MASTER_KEY_FILE: process.env.NUVYN_MASTER_KEY_FILE,
  } }),
  workDir: () => readCanonicalEnv(process.env, 'NUVYN_MIGRATION_WORK_DIR'),
  db: getDb,
  startDisabled: true,
})

/** Only the entry points that hold the source writer leases enable HTTP exports. */
export function startOnlineExportServing(): void {
  instanceWriteBarrier.start()
  onlineExports.start()
  setupPackages.start()
}

/** Call both for a direct server close and for a signal. Signal and close
 * handlers in a given server must share the returned drain promise. */
export async function stopOnlineExportServing(): Promise<void> {
  await Promise.all([onlineExports.stop(), setupPackages.stop()])
  await instanceWriteBarrier.stop(AbortSignal.timeout(20_000))
}

export default onlineExports.routes
