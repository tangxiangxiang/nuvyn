import path from 'node:path'
import { Hono } from 'hono'
import { STORAGE_ENROLLMENT_STATUS, STORAGE_ENROLLMENT_BACKUP, STORAGE_ENROLLMENT_APPLY,
  type StorageEnrollmentStatus } from '../../shared/dataIntegrity.js'
import { assertJsonContentType, readBoundedBody } from '../apiBody.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { AuthServiceError } from '../auth/service.js'
import { findSessionById } from '../auth/session.js'
import { getDataDir, getDb } from '../db.js'
import { DB_NAME } from '../migration/database.js'
import { MigrationError, requireMigration } from '../migration/errors.js'
import { getServingMigrationWorkspace } from '../migration/onlineWorkspace.js'
import { OwnerEnrollmentPreparation } from '../migration/ownerEnrollment.js'
import { inspectStoragePairing } from '../migration/pairing.js'
import { shortSecret } from '../migration/setupPackage.js'
import { readRange } from '../migration/readRange.js'
import { CONTENT_DIR } from '../paths.js'

function bodyShape(value: unknown): value is {
  ownerPassword: string; backupPassword: string; confirmed: true; externalWritersPaused: true
} {
  if (!value || typeof value !== 'object') return false
  const input = value as Record<string, unknown>
  return Object.keys(input).length === 4 && validPassword(input.ownerPassword)
    && validPassword(input.backupPassword) && [...input.backupPassword].length >= 12
    && input.ownerPassword !== input.backupPassword && input.confirmed === true && input.externalWritersPaused === true
}

function validPassword(input: unknown): input is string {
  return typeof input === 'string' && input.length > 0 && Buffer.byteLength(input) <= 1024
}

type Env = { Variables: { authSessionId: number; authUser: { id: number } } }
export function createOwnerEnrollmentRoutes(deps = {
  vault: () => CONTENT_DIR, data: getDataDir, db: getDb, workspace: getServingMigrationWorkspace,
}) {
  const routes = new Hono<Env>()
  const service = new OwnerEnrollmentPreparation()
  routes.on('POST', [STORAGE_ENROLLMENT_STATUS, STORAGE_ENROLLMENT_BACKUP, STORAGE_ENROLLMENT_APPLY], async c => {
    const auth = getAuthRuntime()
    const user = c.get('authUser')?.id, session = c.get('authSessionId')
    const workspace = deps.workspace()
    const vault = deps.vault(), data = deps.data()
    const sessionValid = () => {
      if (!auth || getAuthRuntime() !== auth || deps.vault() !== vault || deps.data() !== data) return false
      const found = findSessionById(auth.db, session)
      return found.status === 'valid' && found.user?.id === user
    }
    c.header('Cache-Control', 'no-store')
    try {
      requireMigration(auth && user && session && sessionValid(), 'auth-session-required')
      const db = deps.db()
      if (c.req.path === STORAGE_ENROLLMENT_STATUS) {
        const state = await inspectStoragePairing(db, vault)
        requireMigration(sessionValid(), 'auth-session-required')
        return c.json({ state: state.state, origin: state.identity?.origin, available: Boolean(workspace),
          vault, database: path.join(data, DB_NAME),
        } satisfies StorageEnrollmentStatus)
      }
      // This workspace is enabled only after startup acquired the Vault and Data writer leases.
      requireMigration(workspace, 'storage-enrollment-unavailable')
      const owner = { user, session }
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(15 * 60_000)])
      const source = { db, vault, data, masterKeyEnv: {
        NUVYN_MASTER_KEY: process.env.NUVYN_MASTER_KEY, NUVYN_MASTER_KEY_FILE: process.env.NUVYN_MASTER_KEY_FILE,
      } }
      const scope = { source, workspace, owner, sessionValid, signal }
      if (c.req.path === STORAGE_ENROLLMENT_APPLY) {
        const id = c.req.header('X-Nuvyn-Enrollment-Id') ?? ''
        const ownerPassword = shortSecret(c.req.raw.headers, 'X-Nuvyn-Owner-Password', 1024)
        const saved = c.req.raw.body
        requireMigration(c.req.header('Content-Type') === 'application/octet-stream'
          && /^[a-f0-9-]{36}$/.test(id) && validPassword(ownerPassword) && saved, 'storage-enrollment-invalid-request')
        return c.json(await service.apply({ ...scope, id, saved,
          backupSaved: c.req.header('X-Nuvyn-Backup-Saved') === 'true',
          confirmed: c.req.header('X-Nuvyn-Enrollment-Confirmed') === 'true',
          externalWritersPaused: c.req.header('X-Nuvyn-External-Writers-Paused') === 'true',
          authorize: () => auth.service.reauthenticateOwner(user, session, ownerPassword, signal),
        }))
      }
      assertJsonContentType(c.req.raw)
      const raw = await readBoundedBody(c.req.raw, 8192, 'storage-enrollment-invalid-request', 'Invalid enrollment request.', signal)
      let input: unknown
      try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) }
      catch { throw new MigrationError('storage-enrollment-invalid-request') }
      finally { raw.fill(0) }
      requireMigration(bodyShape(input), 'storage-enrollment-invalid-request')
      const credentials = input
      const password = Buffer.from(credentials.backupPassword)
      credentials.backupPassword = ''
      let writer: WritableStreamDefaultWriter<Uint8Array> | undefined
      const abort = () => { void writer?.abort(signal.reason).catch(() => {}) }
      // The service owns the private descriptor until the last byte has been
      // pulled, and the plan is installed before the response reaches EOF.
      return await new Promise<Response>((ready, failed) => {
        void service.prepare({ ...scope, password, confirmed: credentials.confirmed,
          externalWritersPaused: credentials.externalWritersPaused,
          authorize: async () => {
            try { await auth.service.reauthenticateOwner(user, session, credentials.ownerPassword, signal) }
            finally { credentials.ownerPassword = '' }
          },
        }, async (file, info) => {
          const stream = new TransformStream<Uint8Array>()
          const destination = stream.writable.getWriter()
          writer = destination
          signal.addEventListener('abort', abort, { once: true })
          ready(c.body(stream.readable, 200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(info.bytes),
            'Content-Disposition': 'attachment; filename="nuvyn-pre-enrollment.nuvyn-enrollment-backup"',
            'X-Nuvyn-Enrollment-Id': info.id,
            'X-Nuvyn-Enrollment-Expires': String(info.expiresAt),
            'X-Content-Type-Options': 'nosniff',
            'X-Accel-Buffering': 'no',
          }))
          for await (const chunk of readRange(file, 0, info.bytes, signal, 'storage-enrollment-backup-changed')) {
            requireMigration(sessionValid(), 'auth-session-required')
            await destination.write(new Uint8Array(chunk))
          }
        }).then(async () => { await writer?.close() }, async error => {
          if (writer) await writer.abort(error).catch(() => {})
          else failed(error)
        }).catch(() => {}).finally(() => {
          credentials.ownerPassword = ''
          password.fill(0)
          signal.removeEventListener('abort', abort)
          writer?.releaseLock()
        })
      })
    } catch (error) {
      if (error instanceof AuthServiceError) return c.json({ code: error.code, error: 'Enrollment authorization failed.' }, error.status)
      if (error instanceof MigrationError) {
        const status = error.code === 'auth-session-required' ? 401 : error.code === 'storage-enrollment-invalid-request' ? 400 : 409
        return c.json({ code: error.code, error: 'Storage enrollment could not complete.' }, status)
      }
      return c.json({ code: 'storage-enrollment-failed', error: 'Storage enrollment could not complete.' }, 503)
    }
  })
  return routes
}

export default createOwnerEnrollmentRoutes()
