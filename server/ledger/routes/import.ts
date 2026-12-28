import Database from 'better-sqlite3'
import path from 'node:path'
import { mkdir } from 'node:fs/promises'
import { Hono } from 'hono'
import { getAuthRuntime } from '../../auth/runtime.js'
import { findSessionById } from '../../auth/session.js'
import { AuthServiceError } from '../../auth/service.js'
import { getDb, getDataDir } from '../../db.js'
import { CONTENT_DIR } from '../../paths.js'
import { DB_NAME } from '../../migration/database.js'
import { ENVELOPE_OVERHEAD_BYTES, MAX_ENVELOPE_BYTES } from '../../migration/envelope.js'
import { requireCapacity } from '../../migration/inventory.js'
import { acquireOnlineWorkspace, getServingMigrationWorkspace } from '../../migration/onlineWorkspace.js'
import { inspectStoragePairing } from '../../migration/pairing.js'
import { isPartialManifest, withVerifiedCandidate } from '../../migration/package.js'
import { receivePackage, shortSecret } from '../../migration/setupPackage.js'
import { MigrationError } from '../../migration/errors.js'
import { applyLedgerImport, issueLedgerBackupProof, readLedgerApply } from '../importApply.js'
import { previewLedgerImport, readLedgerImportChanges, withLedgerImportAdmission } from '../importPlanner.js'
import { LedgerError, isLedgerError, ledgerValidationError } from '../errors.js'
import { parseIdempotencyKey } from '../validation.js'
import { stableSerializeLedgerJson } from '../idempotency.js'
import { withLedgerErrors } from './shared.js'

type Variables = { authUser: { id: number }; authSessionId: number }
const instanceChanged = () => new LedgerError('ledger-exchange-instance-changed', 409, 'Ledger instance or owner session changed')

/** Ordinary request lease remains active for the whole upload/verification
 * and apply. No nested global freeze and no restore/cutover operation. */
export function createLedgerImportRoutes(deps = {
  db: getDb, vault: () => CONTENT_DIR, data: getDataDir, workspace: getServingMigrationWorkspace,
}) {
  const routes = new Hono<{ Variables: Variables }>()
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  function context(user: number, session: number) {
    const runtime = getAuthRuntime()
    const db = deps.db()
    const vault = deps.vault(), data = deps.data()
    if (!runtime || runtime.db !== db || !user || !session) throw instanceChanged()
    const owner = { user, session, generation: runtime.instanceGeneration }
    const check = () => {
      if (!db.open || getAuthRuntime() !== runtime || runtime.instanceGeneration !== owner.generation
        || deps.db() !== db || deps.vault() !== vault || deps.data() !== data) throw instanceChanged()
      const lookup = findSessionById(runtime.db, session)
      if (lookup.status !== 'valid' || lookup.user?.id !== user) throw instanceChanged()
    }
    const checkPairing = async () => {
      check()
      if ((await inspectStoragePairing(db, vault)).state !== 'paired') throw new LedgerError('ledger-exchange-backup-invalid', 409, 'Storage pairing is not verified')
      check()
    }
    return { runtime, db, owner, check, checkPairing, vault, data }
  }

  routes.post('/exchange-preview', c => withLedgerErrors(c, async () => {
    const state = context(c.get('authUser')?.id, c.get('authSessionId'))
    const request = c.req.raw
    const changeSet = await readLedgerImportChanges(request)
    state.check()
    const { json } = await previewLedgerImport(state.db, changeSet, request.signal)
    state.check()
    // Send exactly the complete JSON already checked against previewBytes.
    return c.body(json, 200, { 'Content-Type': 'application/json; charset=UTF-8' })
  }))

  routes.post('/exchange-backup-verify', c => withLedgerErrors(c, async () => {
    const state = context(c.get('authUser')?.id, c.get('authSessionId'))
    const request = c.req.raw
    if (request.headers.get('content-type') !== 'application/octet-stream' || request.headers.get('x-nuvyn-backup-saved') !== 'true')
      throw ledgerValidationError('Select the independently saved complete instance backup')
    const length = request.headers.get('content-length') ?? request.headers.get('x-nuvyn-package-size') ?? ''
    const size = Number(length)
    if (!/^\d+$/.test(length) || !Number.isSafeInteger(size) || size <= ENVELOPE_OVERHEAD_BYTES || size > MAX_ENVELOPE_BYTES)
      throw new LedgerError('ledger-exchange-limit', 413, 'Invalid saved package size')
    const work = deps.workspace()
    if (!work) throw new LedgerError('ledger-exchange-backup-unavailable', 503, 'Private migration staging is unavailable')
    return withLedgerImportAdmission(async () => {
      const revoked = new AbortController()
      const signal = AbortSignal.any([request.signal, revoked.signal, AbortSignal.timeout(30 * 60_000)])
      const monitor = setInterval(() => {
        try { state.check() } catch { revoked.abort(instanceChanged()) }
      }, 1000)
      monitor.unref()
      let password: Buffer | undefined
      let verifying = false
      let workspace: Awaited<ReturnType<typeof acquireOnlineWorkspace>> | undefined
      let proof: ReturnType<typeof issueLedgerBackupProof>
      try {
        await state.checkPairing()
        const ownerPassword = shortSecret(request.headers, 'x-nuvyn-owner-password', 1024)
        const packagePassword = shortSecret(request.headers, 'x-nuvyn-package-password', 1024)
        password = Buffer.from(packagePassword, 'utf8')
        if (password.length < 12 || packagePassword === ownerPassword) throw ledgerValidationError('Independent package password required')
        await state.runtime.service.reauthenticateOwner(state.owner.user, state.owner.session, ownerPassword, signal)
        state.check()
        workspace = await acquireOnlineWorkspace(work, { vault: state.vault, data: state.data })
        await workspace.clean()
        await mkdir(workspace.job, { mode: 0o700 })
        await requireCapacity(workspace.job, 3 * size + 32 * 1024 ** 2)
        const filename = await receivePackage(request, workspace.job, size, signal)
        verifying = true
        proof = await withVerifiedCandidate(filename, workspace.job, password, signal, async (root, manifest) => {
          if (isPartialManifest(manifest)) throw new LedgerError('ledger-exchange-backup-invalid', 409, 'A complete instance backup is required')
          await state.checkPairing()
          signal.throwIfAborted()
          const candidate = new Database(path.join(root, 'data', DB_NAME), { readonly: true, fileMustExist: true })
          try {
            candidate.pragma('trusted_schema = OFF')
            return issueLedgerBackupProof(state.db, candidate, state.owner, manifest.packageId)
          } finally { candidate.close() }
        })
      } catch (error) {
        if (isLedgerError(error)) throw error
        if (error instanceof AuthServiceError) {
          if (error.retryAfterMs) c.header('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
          return c.json({ code: error.code, error: 'Owner reauthentication failed' }, error.status)
        }
        if (revoked.signal.aborted) throw instanceChanged()
        if (signal.aborted) throw new LedgerError('ledger-exchange-cancelled', 409, 'Backup verification cancelled')
        if (error instanceof MigrationError && (verifying && error.code !== 'insufficient-space'
          || ['invalid-package-size', 'invalid-setup-package-request', 'package-authentication-failed', 'invalid-package-password-length'].includes(error.code)))
          throw new LedgerError('ledger-exchange-backup-invalid', 409, 'Saved backup authentication or integrity verification failed')
        throw new LedgerError('ledger-exchange-backup-unavailable', 503, 'Saved backup could not be verified')
      } finally {
        clearInterval(monitor)
        password?.fill(0)
        try { await workspace?.clean() } finally { await workspace?.release() }
      }
      // Cleanup is asynchronous too. Never publish after losing the session.
      state.check()
      if (signal.aborted) throw new LedgerError('ledger-exchange-cancelled', 409, 'Backup verification cancelled')
      return c.json(proof)
    })
  }))
  routes.post('/exchange-apply', c => withLedgerErrors(c, async () => {
    const state = context(c.get('authUser')?.id, c.get('authSessionId'))
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'))
    const input = await readLedgerApply(c.req.raw)
    await state.checkPairing()
    const result = await applyLedgerImport(state.db, input, key, {
      owner: state.owner, signal: c.req.raw.signal, checkInstance: state.check, checkBeforeWrite: state.checkPairing,
    })
    return c.body(stableSerializeLedgerJson(result), 201, { 'Content-Type': 'application/json; charset=UTF-8' })
  }))
  return routes
}
