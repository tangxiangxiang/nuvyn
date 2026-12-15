import { randomUUID } from 'node:crypto'
import { assertJsonContentType, readBoundedBody } from '../apiBody.js'
import type { AuthRuntime } from '../auth/runtime.js'
import { findSessionById } from '../auth/session.js'
import { instanceWriteBarrier } from '../migration/barrier.js'
import { MigrationError, requireMigration } from '../migration/errors.js'
import { MIGRATION_OWNER_RESET_PATH, MIGRATION_SETUP_RESTORE_PATH } from '../../shared/instanceMigration.js'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { deriveResetCapability, matchesResetCapability, prepareResetControl, RESET_HANDOFF_TTL } from './control.js'
import { persistResetAuthorization } from './authorization.js'
import { openResetJournal } from './journal.js'
import { resetControlPath } from './paths.js'

type Config = {
  vault: string; data: string; checkout: string; env: NodeJS.ProcessEnv
  result?: string
  availability(): Promise<void>
  restart(id: string): Promise<void>
}
type Owner = { user: number; session: number }
type Reservation = Owner & { id: string; expires: number; active: boolean }

const cookie = 'nuvyn-in-place-reset-receipt'
const reserveTtl = 120_000
let current: { config: Config; reservation?: Reservation } | undefined

/** Both launchers mount this only after normal boot has proved that its
 * storage layout can support a safe in-place reset. */
export function bindInPlaceReset(config: Config) {
  const binding = { config }
  current = binding
  return () => { if (current === binding) current = undefined }
}

export function inPlaceResetOutcome(id: string) {
  return id && current?.config.result === id ? 'reset' as const : undefined
}

function ownerStillValid(auth: AuthRuntime, owner: Owner) {
  const found = findSessionById(auth.db, owner.session)
  requireMigration(found.status === 'valid' && found.user?.id === owner.user
    && auth.db.prepare('SELECT owner_user_id FROM auth_instance WHERE id=1').pluck().get() === owner.user,
    'auth-session-required')
}

export async function handleInPlaceReset(c: Context, auth: AuthRuntime, owner: Owner) {
  const binding = current
  if (!binding) return
  const { config } = binding
  ownerStillValid(auth, owner)
  await config.availability()
  if (c.req.method === 'GET') return c.json({ available: true, mode: 'in-place' })
  assertJsonContentType(c.req.raw)
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(reserveTtl)])
  const cookieOptions = { httpOnly: true, sameSite: 'Strict' as const, secure: auth.config.cookie.secure,
    maxAge: RESET_HANDOFF_TTL / 1000 }
  if (c.req.method === 'POST') {
    const bytes = await readBoundedBody(c.req.raw, 4096, 'reset-invalid-request', 'Invalid reset request.', signal)
    let input: { ownerPassword?: unknown; confirmation?: unknown } | null = null
    try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
    catch { /* reject malformed JSON below */ }
    finally { bytes.fill(0) }
    requireMigration(input && Object.keys(input).length === 2 && input.confirmation === 'RESET'
      && typeof input.ownerPassword === 'string' && input.ownerPassword.length > 0
      && Buffer.byteLength(input.ownerPassword) <= 1024, 'reset-invalid-request')
    const password = input.ownerPassword
    const id = randomUUID()
    const proof = await instanceWriteBarrier.freeze(signal, async () => {
      instanceWriteBarrier.requireOpenAdmission()
      requireMigration(current === binding && (!binding.reservation || !binding.reservation.active
        && binding.reservation.expires < Date.now()), 'reset-in-progress')
      await auth.service.reauthenticateOwner(owner.user, owner.session, password, signal)
      const control = await prepareResetControl(config.data)
      ownerStillValid(auth, owner)
      const proof = await deriveResetCapability(control, id, 'receipt')
      binding.reservation = { ...owner, id, expires: Date.now() + reserveTtl, active: false }
      return proof
    })
    setCookie(c, cookie, proof, { ...cookieOptions, path: MIGRATION_OWNER_RESET_PATH })
    setCookie(c, cookie, proof, { ...cookieOptions, path: '/api/auth' })
    setCookie(c, cookie, proof, { ...cookieOptions, path: MIGRATION_SETUP_RESTORE_PATH })
    return c.json({ id, result: 'reset-prepared' }, 201)
  }
  requireMigration(c.req.method === 'PUT', 'reset-invalid-request')
  const id = c.req.header('X-Nuvyn-Reset-Id')
  const scope = binding.reservation
  const check = () => {
    ownerStillValid(auth, owner)
    requireMigration(current === binding && scope && scope === binding.reservation && scope.id === id
      && scope.user === owner.user && scope.session === owner.session && scope.expires >= Date.now(), 'reset-plan-stale')
  }
  check()
  requireMigration(scope && !scope.active, 'reset-in-progress')
  const expected = await deriveResetCapability(resetControlPath(config.data), scope.id, 'receipt')
  requireMigration(matchesResetCapability(expected, getCookie(c, cookie)), 'reset-plan-stale')
  if (c.req.header('X-Nuvyn-Reset-Cancel') === '1') {
    check()
    requireMigration(!scope.active, 'reset-in-progress')
    binding.reservation = undefined
    clearInPlaceSetupCookie(c, auth)
    deleteCookie(c, cookie, { ...cookieOptions, path: MIGRATION_OWNER_RESET_PATH })
    return c.body(null, 204)
  }
  await instanceWriteBarrier.freeze(signal, async () => {
    instanceWriteBarrier.requireOpenAdmission()
    check()
    requireMigration(!scope.active, 'reset-in-progress')
    scope.active = true
    try {
      await config.availability()
      await persistResetAuthorization(config, auth.db, { id: scope.id, owner: owner.user }, check, signal)
    } catch (error) {
      scope.active = false
      binding.reservation = undefined
      c.header('X-Nuvyn-Reset-Reservation', 'released')
      throw error
    }
    instanceWriteBarrier.closeAdmission()
  })
  try { await config.restart(scope.id) }
  catch (cause) { throw new MigrationError('reset-restart-required', { cause }) }
  return c.json({ id, result: 'reset-accepted' }, 202)
}

export async function inPlaceResetSetupToken(c: Context, auth: AuthRuntime, strictOrigin = false) {
  const control = current && resetControlPath(current.config.data)
  const handoff = getCookie(c, cookie)
  if (!control || !handoff || !auth.bootstrap.setupRequired
    || strictOrigin && !auth.config.allowedOrigins.includes(c.req.header('Origin') ?? '')) return
  const journal = await openResetJournal(control)
  if (!journal) return
  try {
    const row = journal.read()
    if (row?.phase !== 'completed') return
    const { authorizedAt } = JSON.parse(row.payload)
    if (!Number.isSafeInteger(authorizedAt) || authorizedAt > Date.now() || Date.now() > authorizedAt + RESET_HANDOFF_TTL) return
    if (!matchesResetCapability(await deriveResetCapability(control, row.id, 'receipt'), handoff)) return
    const token = await deriveResetCapability(control, row.id, 'setup')
    if (auth.bootstrap.verify(token)) return token
  } finally { journal.close() }
}

export function clearInPlaceSetupCookie(c: Context, auth: AuthRuntime) {
  deleteCookie(c, cookie, { path: MIGRATION_SETUP_RESTORE_PATH, secure: auth.config.cookie.secure, httpOnly: true, sameSite: 'Strict' })
  deleteCookie(c, cookie, { path: '/api/auth', secure: auth.config.cookie.secure, httpOnly: true, sameSite: 'Strict' })
}
