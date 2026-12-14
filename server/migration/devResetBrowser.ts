import type { Context } from 'hono'
import { MIGRATION_OWNER_RESET_PATH } from '../../shared/instanceMigration.js'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { verifySupervisorWriter } from '../vaultWriterOwnership.js'
import type { AuthRuntime } from '../auth/runtime.js'
import { selectSessionToken } from '../auth/session.js'
import { assertJsonContentType, readBoundedBody } from '../apiBody.js'
import { signalArmedDevelopmentReset } from '../devSupervisorLifecycle.js'
import {
  armDevelopmentBrowserReset, assertDevelopmentResetReady, authorizeBrowserResetSetup, cancelUnarmedDevelopmentBrowserReset, developmentResetBrowserReceipt,
  DEV_RESET_HANDOFF_COOKIE, DEV_RESET_HANDOFF_MAX_AGE, prepareDevelopmentReset, type BrowserResetOutcome,
  type DevelopmentResetProfile,
} from './devReset.js'
import { MigrationError, requireMigration } from './errors.js'

type Configuration = { profile: DevelopmentResetProfile; supervisor: string; outcome?: BrowserResetOutcome }
type Owner = { user: number; session: number }
let configured: Configuration | undefined

export function bindDevelopmentBrowserReset(profile: DevelopmentResetProfile, supervisor: string, outcome?: BrowserResetOutcome) {
  const value = { profile, supervisor, outcome }
  configured = value
  return () => { if (configured === value) configured = undefined }
}

export function developmentResetOutcome(id: string) {
  return configured?.outcome?.id === id && configured.outcome.browser ? configured.outcome.outcome : undefined
}

export async function developmentSetupToken(c: Context, runtime: AuthRuntime, strictOrigin = false) {
  const configuration = configured
  if (!configuration || !runtime.bootstrap.setupRequired) return
  if (strictOrigin && !runtime.config.allowedOrigins.includes(c.req.header('Origin') ?? '')) return
  const value = await authorizeBrowserResetSetup(configuration.profile, configuration.outcome, getCookie(c, DEV_RESET_HANDOFF_COOKIE))
  return value && runtime.bootstrap.verify(value) ? value : undefined
}

export function clearDevelopmentSetupCookie(c: Context, runtime: AuthRuntime) {
  deleteCookie(c, DEV_RESET_HANDOFF_COOKIE, { path: '/api/auth', httpOnly: true, secure: runtime.config.cookie.secure, sameSite: 'Strict' })
}

/** Called under the existing Owner/origin guard on the single reset route. */
export async function handleDevelopmentBrowserReset(c: Context, runtime: AuthRuntime, owner: Owner): Promise<Response | undefined> {
  const configuration = configured
  if (!configuration) return
  const { profile, supervisor } = configuration
  await verifySupervisorWriter(profile.control, process.ppid, supervisor)
  const method = c.req.method
  if (method === 'GET') {
    const storage = profile.env.NUVYN_DEV_ADOPTED_ROOT === profile.root ? profile.roots : undefined
    try { await assertDevelopmentResetReady(profile, runtime.db) }
    catch (error) {
      if (!storage || !(error instanceof MigrationError)) throw error
      return c.json({ available: false, code: error.code, mode: 'development', storage })
    }
    return c.json({ available: true, mode: 'development', ...(storage ? { storage } : {}) })
  }
  assertJsonContentType(c.req.raw)
  if (method === 'PUT') {
    const id = c.req.header('X-Nuvyn-Reset-Id') ?? ''
    const receipt = getCookie(c, DEV_RESET_HANDOFF_COOKIE)
    if (c.req.header('X-Nuvyn-Reset-Cancel') === '1') {
      await cancelUnarmedDevelopmentBrowserReset(profile, runtime.db, supervisor, id, receipt, owner.user, owner.session)
      clearDevelopmentSetupCookie(c, runtime)
      deleteCookie(c, DEV_RESET_HANDOFF_COOKIE, { path: MIGRATION_OWNER_RESET_PATH, httpOnly: true,
        secure: runtime.config.cookie.secure, sameSite: 'Strict' })
      return c.body(null, 204)
    }
    await armDevelopmentBrowserReset(profile, runtime.db, supervisor, id, receipt, owner.user, owner.session)
    // The browser proved it already holds the cookie. A dropped 202 cannot
    // interrupt authorization delivery; the supervisor still waits for exit.
    await signalArmedDevelopmentReset(id)
    return c.json({ id, result: 'reset-accepted' }, 202)
  }
  requireMigration(method === 'POST', 'reset-invalid-request')
  await assertDevelopmentResetReady(profile, runtime.db)
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(120_000)])
  const bytes = await readBoundedBody(c.req.raw, 4096, 'reset-invalid-request', 'Invalid reset request.', signal)
  let input: { ownerPassword?: unknown; confirmation?: unknown; externalWritersPaused?: unknown } | null = null
  try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { /* Validation below refuses malformed JSON. */ }
  finally { bytes.fill(0) }
  requireMigration(input && Object.keys(input).length === 3 && typeof input.ownerPassword === 'string'
    && input.ownerPassword.length > 0 && Buffer.byteLength(input.ownerPassword) <= 1024
    && input.confirmation === 'RESET' && input.externalWritersPaused === true, 'reset-invalid-request')
  const sessionToken = selectSessionToken(getCookie(c), runtime.config)
  requireMigration(sessionToken, 'auth-session-required')
  const id = await prepareDevelopmentReset(profile, supervisor, runtime.db, runtime.service,
    { sessionToken, password: input.ownerPassword, confirmation: 'RESET', externalWritersPaused: true }, signal, 'browser')
  const receipt = await developmentResetBrowserReceipt(profile, id)
  const options = { httpOnly: true, sameSite: 'Strict' as const, secure: runtime.config.cookie.secure }
  setCookie(c, DEV_RESET_HANDOFF_COOKIE, receipt, { ...options, path: MIGRATION_OWNER_RESET_PATH, maxAge: 15 * 60 })
  setCookie(c, DEV_RESET_HANDOFF_COOKIE, receipt, { ...options, path: '/api/auth', maxAge: DEV_RESET_HANDOFF_MAX_AGE })
  return c.json({ id, result: 'reset-prepared' }, 201)
}
