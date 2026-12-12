import { mkdir } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Hono } from 'hono'
import { MIGRATION_SETUP_PATH } from '../../shared/instanceMigration.js'
import { checkCsrfHeaders } from '../auth/csrf.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { AuthServiceError } from '../auth/service.js'
import { getDataDir } from '../db.js'
import { CONTENT_DIR } from '../paths.js'
import { ENVELOPE_OVERHEAD_BYTES, MAX_ENVELOPE_BYTES } from './envelope.js'
import { MigrationError, requireMigration } from './errors.js'
import { requireCapacity } from './inventory.js'
import { acquireOnlineWorkspace, getServingMigrationWorkspace, type MigrationWorkspace } from './onlineWorkspace.js'
import { exportDiagnostic } from './exportDiagnostics.js'
import { isPartialManifest, verifyPackage } from './package.js'

export function shortSecret(headers: Headers, key: string, max: number): string {
  const header = headers.get(key) ?? ''
  requireMigration(header.length <= max * 3, 'invalid-setup-package-request')
  let value: string
  try { value = decodeURIComponent(header) }
  catch { throw new MigrationError('invalid-setup-package-request') }
  requireMigration(Buffer.byteLength(value) <= max, 'invalid-setup-package-request')
  return value
}

export async function receivePackage(request: Request, job: string, size: number, signal: AbortSignal): Promise<string> {
  requireMigration(request.body && Number.isSafeInteger(size)
    && size > ENVELOPE_OVERHEAD_BYTES && size <= MAX_ENVELOPE_BYTES, 'invalid-package-size')
  const target = path.join(job, 'incoming.nuvyn')
  let received = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      callback(received > size ? new MigrationError('invalid-package-size') : null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(request.body), meter, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal })
  requireMigration(received === size, 'invalid-package-size')
  return target
}

export function createSetupPackageRoutes(deps: {
  workDir: () => MigrationWorkspace | undefined
  startDisabled?: boolean
  roots: () => { vault: string; data: string }
}) {
  const routes = new Hono()
  let checking: { controller: AbortController; done: Promise<void> } | undefined
  let serving = !deps.startDisabled
  routes.post(MIGRATION_SETUP_PATH, async c => {
    const fail = (code: string, status: 400 | 401 | 403 | 409 | 413 | 415 | 429 | 503) =>
      c.json({ code, error: 'Could not verify migration package.' }, status)
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    const auth = getAuthRuntime()
    if (!auth) return fail('auth-unavailable', 503)
    const request = c.req.raw
    const csrf = checkCsrfHeaders(request.headers, request.method, auth.config)
    if (!csrf.ok || !auth.config.allowedOrigins.includes(request.headers.get('origin') ?? '')) {
      return fail('csrf-origin-mismatch', 403)
    }
    try {
      if (auth.service.ownerExists()) return fail('already-initialized', 409)
      const workDir = deps.workDir()
      if (!serving || !workDir) return fail('migration-online-disabled', 503)
      if (request.headers.get('content-type') !== 'application/octet-stream') return fail('invalid-content-type', 415)
      auth.service.authorizeSetupPackage(shortSecret(request.headers, 'X-Nuvyn-Setup-Token', 256))
      if (checking) return fail('migration-job-busy', 409)
      const size = Number(request.headers.get('content-length'))
      if (!request.body || !Number.isSafeInteger(size) || size <= ENVELOPE_OVERHEAD_BYTES || size > MAX_ENVELOPE_BYTES) {
        return fail('invalid-package-size', 413)
      }
      const password = Buffer.from(shortSecret(request.headers, 'X-Nuvyn-Package-Password', 1024))
      const cancelled = new AbortController()
      let resolveDone!: () => void
      checking = { controller: cancelled, done: new Promise<void>(resolve => { resolveDone = resolve }) }
      const signal = AbortSignal.any([cancelled.signal, request.signal, AbortSignal.timeout(30 * 60_000)])
      const stillSetup = () => {
        try {
          if (getAuthRuntime() === auth && !auth.service.ownerExists()) return
        } catch { /* Uncertain auth state cannot authorize continued work. */ }
        cancelled.abort(new MigrationError('already-initialized'))
      }
      const monitor = setInterval(stillSetup, 1000)
      monitor.unref()
      let workspace: Awaited<ReturnType<typeof acquireOnlineWorkspace>> | undefined
      try {
        requireMigration(password.length >= 12, 'invalid-setup-package-request')
        try { workspace = await acquireOnlineWorkspace(workDir, deps.roots()) }
        catch (error) {
          const diagnostic = exportDiagnostic('', 'preparing', error)
          throw new MigrationError(diagnostic.code === 'insufficient-space' ? diagnostic.code : 'migration-workspace-unavailable')
        }
        await workspace.clean()
        await mkdir(workspace.job, { mode: 0o700 })
        await requireCapacity(workspace.job, 3 * size + 32 * 1024 ** 2)
        const target = await receivePackage(request, workspace.job, size, signal)
        const manifest = await verifyPackage(target, workspace.job, password, signal)
        stillSetup()
        signal.throwIfAborted()
        return c.json({
          result: 'package-verified',
          completeness: isPartialManifest(manifest) ? 'partial' : 'complete',
          pairing: manifest.pairing ? 'paired' : 'unpaired',
          ...(isPartialManifest(manifest) ? { integrity: manifest.integrity } : {}),
        })
      } finally {
        password.fill(0)
        clearInterval(monitor)
        try { await workspace?.clean() }
        finally {
          try { await workspace?.release() }
          finally { checking = undefined; resolveDone() }
        }
      }
    } catch (error) {
      if (error instanceof AuthServiceError) {
        if (error.retryAfterMs) c.header('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
        if (error.code === 'already-initialized') return fail(error.code, 409)
        if (error.code === 'bootstrap-invalid') return fail(error.code, 401)
        if (error.code === 'auth-rate-limited') return fail(error.code, 429)
      }
      if (error instanceof MigrationError) {
        if (error.code === 'already-initialized') return fail(error.code, 409)
        if (error.code === 'invalid-package-size') return fail(error.code, 413)
        if (error.code === 'invalid-setup-package-request') return fail(error.code, 400)
        if (error.code === 'package-authentication-failed') return fail(error.code, 400)
        if (error.code === 'insufficient-space') return fail(error.code, 503)
        if (error.code === 'migration-workspace-unavailable' || error.code === 'online-workspace-release-failed') return fail('migration-workspace-unavailable', 503)
        return fail('migration-package-invalid', 400)
      }
      return fail('migration-verify-failed', 503)
    }
  })
  return {
    routes,
    start() { serving = true },
    async stop() {
      serving = false
      const job = checking
      job?.controller.abort()
      await job?.done
    },
  }
}

export const setupPackages = createSetupPackageRoutes({
  startDisabled: true,
  workDir: getServingMigrationWorkspace,
  roots: () => ({ vault: CONTENT_DIR, data: getDataDir() }),
})

export default setupPackages.routes
