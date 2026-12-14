import type { ServerResponse } from 'node:http'
import { Hono } from 'hono'
import { MIGRATION_OWNER_RESET_PATH } from '../../shared/instanceMigration.js'
import { assertJsonContentType, readBoundedBody } from '../apiBody.js'
import { checkCsrfHeaders } from '../auth/csrf.js'
import { ApiRequestError } from '../apiErrors.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { findSessionById } from '../auth/session.js'
import { AuthServiceError } from '../auth/service.js'
import { servingMasterKeySource } from '../storageLayout.js'
import { BrowserResetPreparation } from './browserResetPreparation.js'
import { handleInPlaceReset } from '../instanceReset/browser.js'
import { handleDevelopmentBrowserReset } from './devResetBrowser.js'
import { cutoverJournalExists } from './cutoverJournal.js'
import { checkBrowserRestorePaths } from './cutover.js'
import { MigrationError, requireMigration } from './errors.js'
import { inspectStoragePairing } from './pairing.js'
import { readRange } from './readRange.js'
import { requireResetSetupToken } from './resetCandidate.js'
import { shortSecret } from './setupPackage.js'

type Configuration = { target: { vault: string; data: string; control: string }; workDir: string;
  env: NodeJS.ProcessEnv; restart: () => void }
type RouteEnv = { Variables: { authSessionId: number; authUser: { id: number } }; Bindings: { outgoing?: ServerResponse } }

function restartAfterResponse(response: ServerResponse | undefined, restart: () => void) {
  const run = () => {
    response?.off('finish', run)
    response?.off('close', run)
    setImmediate(restart)
  }
  if (!response || response.writableFinished || response.destroyed) run()
  else {
    response.once('finish', run)
    response.once('close', run)
  }
}

function validSecret(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024
}

/** The route is only configured by the managed, supervised production runtime. */
export function createBrowserResetRoutes(getConfiguration: () => Configuration | undefined) {
  const service = new BrowserResetPreparation()
  const routes = new Hono<RouteEnv>()
  routes.on(['GET', 'POST', 'PUT', 'DELETE'], MIGRATION_OWNER_RESET_PATH, async c => {
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    const auth = getAuthRuntime()
    const user = c.get('authUser')?.id
    const session = c.get('authSessionId')
    const request = c.req.raw
    const deps = getConfiguration()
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
      if (!deps) {
        const development = await handleDevelopmentBrowserReset(c, auth, { user, session })
        if (development) return development
      }
      requireMigration(deps, 'reset-unsupported-storage')
      requireResetSetupToken(deps.env)
      const { target, env } = deps
      if (request.method === 'GET') {
        await checkBrowserRestorePaths(target, deps.workDir)
        requireMigration(!await cutoverJournalExists(target.control), 'cutover-control-already-used')
        requireMigration((await inspectStoragePairing(auth.db, target.vault)).state === 'paired', 'storage-pairing-required')
        return c.json({ available: true })
      }
      const owner = { user, session }
      const id = request.headers.get('X-Nuvyn-Reset-Id') ?? ''
      if (request.method === 'DELETE') {
        await service.cancel(owner, id)
        return c.body(null, 204)
      }
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15 * 60_000)])
      const source = { ...target, db: auth.db, ...servingMasterKeySource(target, env) }
      const common = { source, owner, sessionValid: valid, signal, env }
      if (request.method === 'PUT') {
        const saved = request.body
        const password = shortSecret(request.headers, 'X-Nuvyn-Owner-Password', 1024)
        requireMigration(saved && validSecret(password) && request.headers.get('Content-Type') === 'application/octet-stream',
          'reset-invalid-request')
        try {
          const accepted = await service.confirm({ ...common, id, saved,
            authorize: () => auth.service.reauthenticateOwner(user, session, password, signal),
            text: request.headers.get('X-Nuvyn-Reset-Confirmation') ?? '',
            confirmed: request.headers.get('X-Nuvyn-Reset-Acknowledged') === 'true',
            backupSaved: request.headers.get('X-Nuvyn-Backup-Saved') === 'true',
            externalWritersPaused: request.headers.get('X-Nuvyn-External-Writers-Paused') === 'true',
          })
          restartAfterResponse(c.env?.outgoing, deps.restart)
          return c.json({ result: 'reset-accepted', id: accepted.id }, 202)
        } catch (error) {
          if (error instanceof MigrationError && error.code === 'reset-restart-required') {
            restartAfterResponse(c.env?.outgoing, deps.restart)
          }
          throw error
        }
      }

      assertJsonContentType(request)
      const bytes = await readBoundedBody(request, 8192, 'reset-invalid-request', 'Invalid reset request.', signal)
      let input: { ownerPassword?: unknown; packagePassword?: unknown; externalWritersPaused?: unknown } | null
      try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
      catch { throw new MigrationError('reset-invalid-request') }
      finally { bytes.fill(0) }
      requireMigration(input && Object.keys(input).length === 3 && validSecret(input.ownerPassword)
        && validSecret(input.packagePassword) && [...input.packagePassword].length >= 12
        && input.packagePassword !== input.ownerPassword && input.externalWritersPaused === true, 'reset-invalid-request')
      const credentials = input
      const password = Buffer.from(input.packagePassword)
      credentials.packagePassword = ''
      let writer: WritableStreamDefaultWriter<Uint8Array> | undefined
      let removeAbort: (() => void) | undefined
      return await new Promise<Response>((ready, failed) => {
        void service.prepare({ ...common, workDir: deps.workDir, password, externalWritersPaused: true,
          authorize: async () => {
            try { await auth.service.reauthenticateOwner(user, session, String(credentials.ownerPassword), signal) }
            finally { credentials.ownerPassword = '' }
          },
        }, async (file, info) => {
          const stream = new TransformStream<Uint8Array>()
          const output = stream.writable.getWriter()
          writer = output
          const abort = () => { void output.abort(info.signal.reason).catch(() => {}) }
          info.signal.addEventListener('abort', abort, { once: true })
          removeAbort = () => info.signal.removeEventListener('abort', abort)
          info.signal.throwIfAborted()
          ready(c.body(stream.readable, 200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(info.bytes),
            'Content-Disposition': 'attachment; filename="nuvyn-before-reset.nuvyn"',
            'X-Nuvyn-Reset-Id': info.id,
            'X-Nuvyn-Reset-Expires': String(info.expiresAt),
            'X-Accel-Buffering': 'no',
          }))
          for await (const chunk of readRange(file, 0, info.bytes, info.signal, 'reset-backup-changed')) {
            requireMigration(valid(), 'auth-session-required')
            await output.write(new Uint8Array(chunk))
          }
        }).then(async () => { await writer?.close() }, async error => {
          if (writer) await writer.abort(error).catch(() => {})
          else failed(error)
        }).catch(() => {}).finally(() => {
          credentials.ownerPassword = ''
          password.fill(0)
          removeAbort?.()
          writer?.releaseLock()
        })
      })
    } catch (error) {
      if (error instanceof ApiRequestError) return fail('reset-invalid-request', error.status === 413 ? 413 : error.status === 415 ? 415 : 400)
      if (error instanceof AuthServiceError) return c.json({ code: error.code, error: 'Reset authorization failed.' }, error.status)
      if (error instanceof MigrationError) {
        if (request.method === 'GET' && error.code !== 'auth-session-required') return c.json({ available: false, code: error.code })
        return fail(error.code, error.code === 'auth-session-required' ? 401
          : error.code === 'reset-invalid-request' ? 400 : 409)
      }
      return fail('reset-failed', 503)
    }
  })
  return { routes, stop: () => service.stop() }
}

let productionConfiguration: Configuration | undefined
const production = createBrowserResetRoutes(() => productionConfiguration)

export function startBrowserReset(configuration: Configuration): void { productionConfiguration = configuration }
export async function stopBrowserReset(): Promise<void> {
  productionConfiguration = undefined
  await production.stop()
}
export default production.routes
