import { randomUUID } from 'node:crypto'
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
import { ENVELOPE_OVERHEAD_BYTES, MAX_ENVELOPE_BYTES } from './envelope.js'
import { canonicalDir, separateRoots } from './inventory.js'
import { exportDiagnostic, reportExportFailure, type ExportStage } from './exportDiagnostics.js'
import { MigrationError, requireMigration } from './errors.js'
import { acquireOnlineWorkspace } from './onlineWorkspace.js'
import { exportCapturedPackage } from './package.js'
import { captureLiveSnapshot } from './snapshot.js'
import { setupPackages } from './setupPackage.js'

const MAX_BODY = 8192
const REQUEST_TIMEOUT = 30_000
const EXPORT_TIMEOUT = 30 * 60_000
const DOWNLOAD_TIMEOUT = 15 * 60_000
const SAVE_WINDOW = 5 * 60_000
const CHUNK = 1024 * 1024

type ReadyExport = { size: number; take(request: AbortSignal): ReadableStream<Uint8Array> }
type ActiveExport = { id: string; session: number; user: number; stage: ExportStage; controller: AbortController;
  done: Promise<void>; ready?: ReadyExport }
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
  finish: () => Promise<void>, onError: (error: unknown) => void): ReadableStream<Uint8Array> {
  let position = 0
  let completion: Promise<void> | undefined
  let out: ReadableStreamDefaultController<Uint8Array>
  const release = () => completion ??= (async () => {
    signal.removeEventListener('abort', abort)
    try { await file.close() } finally { await finish() }
  })()
  const abort = () => {
    onError(signal.reason)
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
      } catch (error) {
        if (!signal.aborted) onError(error)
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

function downloadHeaders(size: number): Record<string, string> {
  return {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(size),
    'Content-Disposition': 'attachment; filename="nuvyn-instance.nuvyn"',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  }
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

  routes.get(ONLINE_EXPORT_PATH, async c => {
    const owned = active?.session === c.get('authSessionId') && active.user === c.get('authUser').id
    const id = c.req.header('X-Nuvyn-Export-Id')
    if (!id) {
      const stage = owned ? active?.stage : 'idle'
      const work = serving && deps.workDir()
      if (!work) return c.json({ enabled: false, stage })
      try {
        const directory = await canonicalDir(work)
        const source = deps.source()
        for (const root of [source.vault, source.data]) separateRoots(directory, await canonicalDir(root))
        return c.json({ enabled: true, stage })
      } catch (error) {
        // Capability checks never create storage or emit repeated diagnostic
        // logs. An actual export attempt gets the full job-linked diagnostic.
        return c.json({ enabled: false, stage, problem: exportDiagnostic('', 'preparing', error).code })
      }
    }
    const job = active
    const ready = job?.ready
    if (!owned || !job || job.id !== id || !ready || job.controller.signal.aborted) {
      return c.json({ code: 'migration-job-not-found', error: 'The prepared package is no longer available.' }, 404)
    }
    job.ready = undefined
    return c.body(ready.take(c.req.raw.signal), 200, downloadHeaders(ready.size))
  })

  routes.delete(ONLINE_EXPORT_PATH, c => {
    const id = c.req.header('X-Nuvyn-Export-Id')
    if (!active || (id && active.id !== id) || active.session !== c.get('authSessionId') || active.user !== c.get('authUser').id) {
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
      id: randomUUID(), session: c.get('authSessionId'), user: c.get('authUser').id, stage: 'preparing', controller: new AbortController(),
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
    let cleaning: Promise<void> | undefined
    const finish = () => cleaning ??= (async () => {
      job.stage = 'cleanup'
      clearInterval(monitor)
      try { await workspace?.clean() }
      catch (error) { reportExportFailure(job.id, 'cleanup', error) }
      finally {
        try { await workspace?.release() }
        catch (error) { reportExportFailure(job.id, 'cleanup', error) }
        finally {
          if (active === job) active = undefined
          resolveDone()
        }
      }
    })()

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
            () => { job.stage = 'verifying' }, () => { job.stage = 'encrypting' })
          return target
        } finally { pass.packagePassword.fill(0) }
      })()
      checkSession()
      jobSignal.throwIfAborted()
      file = await open(output, 'r')
      const stat = await file.stat()
      requireMigration(stat.isFile() && stat.nlink === 1
        && stat.size > ENVELOPE_OVERHEAD_BYTES && stat.size <= MAX_ENVELOPE_BYTES, 'migration-download-unavailable')
      checkSession()
      jobSignal.throwIfAborted()
      const handle = file
      const take = (downloadRequest: AbortSignal) => {
        job.stage = 'downloading'
        return openDownload(handle, stat.size, AbortSignal.any([
          job.controller.signal, downloadRequest, AbortSignal.timeout(DOWNLOAD_TIMEOUT),
        ]), canRead, finish, error => reportExportFailure(job.id, 'downloading', error))
      }
      if (c.req.header('X-Nuvyn-Export-Mode') === 'prepare') {
        const expiry = AbortSignal.any([job.controller.signal, AbortSignal.timeout(SAVE_WINDOW)])
        const discard = () => {
          job.ready = undefined
          void handle.close().catch(error => reportExportFailure(job.id, 'cleanup', error)).finally(finish)
        }
        expiry.addEventListener('abort', discard, { once: true })
        job.stage = 'ready'
        job.ready = { size: stat.size, take(downloadRequest) {
          expiry.removeEventListener('abort', discard)
          return take(downloadRequest)
        } }
        handedOff = true
        return c.json({ jobId: job.id, bytes: stat.size })
      }
      const response = c.body(take(client), 200, downloadHeaders(stat.size))
      handedOff = true
      return response
    } catch (error) {
      const reason = jobSignal.aborted ? jobSignal.reason : requestSignal.aborted ? requestSignal.reason : error
      const diagnostic = reportExportFailure(job.id, job.stage, reason)
      if (error instanceof AuthServiceError) {
        if (error.retryAfterMs) c.header('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
        return apiErrorResponse(c, new ApiRequestError(error.code, error.status, 'Owner re-authentication did not succeed.'),
          { code: 'migration-auth-failed', message: 'Owner re-authentication did not succeed.' })
      }
      if (reason instanceof DOMException && reason.name === 'TimeoutError') {
        return c.json({ jobId: job.id, code: 'migration-timeout', error: 'The export timed out.' }, 503)
      }
      if (client.aborted || reason instanceof DOMException && reason.name === 'AbortError') {
        return c.json({ jobId: job.id, code: 'migration-cancelled', error: 'The export was cancelled.' }, 409)
      }
      if (reason instanceof MigrationError) {
        if (reason.code === 'migration-session-ended') return c.json({ code: reason.code, error: 'Authentication required.' }, 401)
        return c.json({ jobId: job.id, code: reason.code, error: 'A consistent export could not be created.' }, 503)
      }
      if (error instanceof ApiRequestError) {
        return apiErrorResponse(c, error, { code: diagnostic.code, message: 'A consistent export could not be created.' })
      }
      return c.json({ jobId: job.id, code: diagnostic.code, error: 'A consistent export could not be created.' }, diagnostic.code === 'migration-export-failed' ? 500 : 503)
    } finally {
      if (!handedOff) {
        try { await file?.close() }
        catch (error) { reportExportFailure(job.id, 'cleanup', error) }
        finally { await finish() }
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
