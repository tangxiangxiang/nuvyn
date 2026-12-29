import { enrollStoragePairing } from '../migration/pairing.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadAuthConfig } from '../auth/config.js'
import { authBoundary } from '../auth/middleware.js'
import { hashPassword } from '../auth/password.js'
import { createAuthRuntime, installAuthRuntimeForTesting, resetAuthRuntimeForTesting } from '../auth/runtime.js'
import { createSession } from '../auth/session.js'
import { applyMigrations, LATEST_SCHEMA_VERSION } from '../db.js'
import { InstanceWriteBarrier, instanceWriteBarrier, instanceWriteBoundary, ONLINE_EXPORT_PATH } from '../migration/barrier.js'
import {
  acquireOnlineWorkspace, checkOnlineWorkspace, DEFAULT_MIGRATION_WORKSPACE, recoverOnlineWorkspace, selectMigrationWorkspace,
} from '../migration/onlineWorkspace.js'
import { MIGRATION_PREFLIGHT_PATH, MIGRATION_SETUP_PATH } from '../../shared/instanceMigration.js'
import { createSetupPackageRoutes } from '../migration/setupPackage.js'
import * as packages from '../migration/package.js'
import * as envelope from '../migration/envelope.js'
import * as snapshot from '../migration/snapshot.js'
import * as workspace from '../migration/onlineWorkspace.js'
import { withVerifiedCandidate } from '../migration/package.js'
import { createLedgerImportRoutes } from '../ledger/routes/import.js'
import { createLedgerService } from '../ledger/service.js'
import { parseAccountCreateRequest, parseCategoryCreateRequest, parseTransactionCreateRequest } from '../ledger/validation.js'
import { checkDatabase } from '../migration/database.js'
import * as inventory from '../migration/inventory.js'
import { MigrationError } from '../migration/errors.js'
import { createLedgerExchangeSnapshot } from '../ledger/exchange.js'
import { createLedgerImportPlan } from '../ledger/importPlanner.js'
import type { LedgerExchangeChangeSet } from '../../shared/ledgerExchange.js'
import { createOnlineExportRoutes } from '../migration/routes.js'

function deferred() {
  let resolve!: () => void
  return { promise: new Promise<void>(done => { resolve = done }), resolve: () => resolve() }
}

const healthySignal = new AbortController().signal

describe('instance write barrier', () => {
  it('rejects a second maintenance commit after shutdown admission closes but still drains', async () => {
    const barrier = new InstanceWriteBarrier()
    await barrier.freeze(healthySignal, async () => {
      barrier.requireOpenAdmission()
      barrier.closeAdmission()
    })
    await expect(barrier.freeze(healthySignal, async () => barrier.requireOpenAdmission()))
      .rejects.toThrow('instance-maintenance-busy')
    await expect(barrier.stop(healthySignal)).resolves.toBeUndefined()
  })

  it('drains admitted continuations, including producer work after the route has returned', async () => {
    const barrier = new InstanceWriteBarrier()
    const request = barrier.enterRequest()!
    const canStart = deferred()
    const finishWriter = deferred()
    const copying = deferred()
    const finishCopy = deferred()
    let wrote = false
    const producer = barrier.run(request, () => barrier.track(async () => {
      await canStart.promise
      let nestedRan = false
      await barrier.track(async () => { nestedRan = true })
      expect(nestedRan).toBe(true)
      await finishWriter.promise
      wrote = true
    }))
    request.release() // the response callback or socket lifetime is not the producer's
    const capture = barrier.freeze(healthySignal, async () => {
      expect(wrote).toBe(true)
      copying.resolve()
      await finishCopy.promise
    })
    expect(barrier.enterRequest()).toBeNull()
    expect(await barrier.track(() => { throw new Error('background sweep entered') })).toBeUndefined()
    canStart.resolve()
    finishWriter.resolve()
    await producer
    await copying.promise
    expect(barrier.enterRequest()).toBeNull()
    finishCopy.resolve()
    await capture
    expect(await barrier.track(() => 'resumed')).toBe('resumed')
  })

  it('rejects recursive freezes, duplicate freezes and releases on failures and cancellation', async () => {
    const barrier = new InstanceWriteBarrier()
    await barrier.track(async () => expect(barrier.freeze(healthySignal, async () => {}))
      .rejects.toThrow('instance-maintenance-reentry'))
    const request = barrier.enterRequest()!
    const cancelled = new AbortController()
    const freeze = barrier.freeze(cancelled.signal, async () => { throw new Error('should not snapshot') })
    await expect(barrier.freeze(healthySignal, async () => {})).rejects.toThrow('instance-maintenance-busy')
    cancelled.abort()
    await expect(freeze).rejects.toMatchObject({ name: 'AbortError' })
    request.release()
    await expect(barrier.freeze(healthySignal, async () => { throw new Error('I/O failed') })).rejects.toThrow('I/O failed')
    expect(await barrier.track(() => true)).toBe(true)
  })
})

const origin = 'http://127.0.0.1:5173'
const ownerPassword = 'synthetic-owner-passphrase'
const packagePassword = 'synthetic-export-passphrase'
let ownerPasswordHash: string
let emptyDatabaseBytes: Buffer
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  try {
    for (const action of cleanup.splice(0).reverse()) await action()
  } finally { resetAuthRuntimeForTesting() }
})

describe('migration workspace selection', () => {
  async function workFixture() {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nuvyn-workspace-test-')))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const source = { vault: path.join(root, 'vault'), data: path.join(root, 'data'), control: path.join(root, 'control') }
    await Promise.all(Object.values(source).map(folder => mkdir(folder, { mode: 0o700 })))
    return { root, source, selected: selectMigrationWorkspace({}, { projectRoot: root, control: source.control })! }
  }

  it('provisions a private default once and recovers only its recorded job', async () => {
    const { root, source, selected } = await workFixture()
    expect(selectMigrationWorkspace({})).toBeUndefined() // production needs a mounted path
    expect(selected.directory).toBe(path.join(root, DEFAULT_MIGRATION_WORKSPACE))
    await expect(checkOnlineWorkspace(selected, source)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(selected.directory)).rejects.toMatchObject({ code: 'ENOENT' })
    await recoverOnlineWorkspace(selected, source)
    expect(await checkOnlineWorkspace(selected, source)).toBe(selected.directory)
    if (process.platform !== 'win32') expect((await lstat(selected.directory)).mode & 0o777).toBe(0o700)
    const workspace = await acquireOnlineWorkspace(selected, source)
    await mkdir(workspace.job, { mode: 0o700 })
    await writeFile(path.join(workspace.job, 'partial'), 'isolated interrupted export')
    await workspace.release()
    const other = path.join(selected.directory, 'keep')
    await writeFile(other, 'untouched')
    await recoverOnlineWorkspace(selected, source)
    await expect(lstat(workspace.job)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(other, 'utf8')).toBe('untouched')
  })

  it('never creates an invalid override or falls back to the default', async () => {
    const { root, source, selected } = await workFixture()
    const missing = path.join(root, 'missing')
    const custom = selectMigrationWorkspace({ NUVYN_MIGRATION_WORK_DIR: missing }, { projectRoot: root })!
    expect(custom).toMatchObject({ directory: missing, automatic: false })
    await recoverOnlineWorkspace(custom, source)
    await expect(checkOnlineWorkspace(custom, source)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(selected.directory)).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(missing, 'not a directory')
    await expect(checkOnlineWorkspace(custom, source)).rejects.toMatchObject({ code: 'unsafe-online-workspace' })
    await rm(missing)
    await mkdir(missing, { mode: 0o700 })
    expect(await checkOnlineWorkspace(custom, source)).toBe(missing)
  })

  it('rejects both directions of root overlap, including restore control', async () => {
    const { root, source } = await workFixture()
    for (const directory of [root, source.vault, source.data, path.join(source.control, 'workspace')]) {
      const selected = selectMigrationWorkspace({ NUVYN_MIGRATION_WORK_DIR: directory }, { control: source.control })!
      await expect(checkOnlineWorkspace(selected, source)).rejects.toMatchObject({ code: 'overlapping-storage' })
    }
  })

  it('does not adopt unmarked defaults or symbolic links to another root', async () => {
    const { source, selected } = await workFixture()
    await mkdir(selected.directory, { mode: 0o700 })
    const other = path.join(selected.directory, 'existing')
    await writeFile(other, 'not ours')
    await recoverOnlineWorkspace(selected, source)
    expect(await readdir(selected.directory)).toEqual(['existing'])
    await rm(other)
    await rmdir(selected.directory)
    await symlink(source.vault, selected.directory, process.platform === 'win32' ? 'junction' : 'dir')
    await recoverOnlineWorkspace(selected, source)
    await expect(checkOnlineWorkspace(selected, source)).rejects.toMatchObject({ code: 'unsafe-online-workspace' })
    expect(await readdir(source.vault)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('rejects directories with unsafe or missing POSIX permissions', async () => {
    const { root, source } = await workFixture()
    const work = path.join(root, 'work')
    await mkdir(work, { mode: 0o700 })
    for (const mode of [0o777, 0o500]) {
      await chmod(work, mode)
      await expect(checkOnlineWorkspace(work, source)).rejects.toMatchObject({ code: 'unsafe-online-workspace' })
    }
    await chmod(work, 0o700)
    expect(await checkOnlineWorkspace(work, source)).toBe(work)
  })
})

/** Report where a slow CI export stopped without changing its work or deadline. */
function traceExportOnFailure(onTestFailed: (callback: () => void) => void) {
  const start = performance.now()
  const events: string[] = []
  const mark = (event: string) => events.push(`${Math.round(performance.now() - start)}ms ${event}`)
  function trace<Args extends unknown[], Result>(name: string, run: (...args: Args) => Promise<Result>) {
    return async (...args: Args) => {
      mark(`${name} started`)
      try { return await run(...args) }
      finally { mark(`${name} settled`) }
    }
  }
  const acquireOnlineWorkspace = trace('reserve workspace', workspace.acquireOnlineWorkspace)
  const captureLiveSnapshot = trace('snapshot', snapshot.captureLiveSnapshot)
  const encryptArchive = trace('encrypt', envelope.encryptArchive)
  const authenticateArchive = trace('authenticate archive', envelope.authenticateArchive)
  const exportCapturedPackage = trace('build and publish', packages.exportCapturedPackage)
  const spies = [
    vi.spyOn(workspace, 'acquireOnlineWorkspace').mockImplementation(acquireOnlineWorkspace),
    vi.spyOn(snapshot, 'captureLiveSnapshot').mockImplementation(captureLiveSnapshot),
    vi.spyOn(envelope, 'encryptArchive').mockImplementation(encryptArchive),
    vi.spyOn(envelope, 'authenticateArchive').mockImplementation(authenticateArchive),
    vi.spyOn(packages, 'exportCapturedPackage').mockImplementation(exportCapturedPackage),
  ]
  cleanup.push(() => { for (const spy of spies) spy.mockRestore() })
  onTestFailed(() => { console.error('[migration test timing]', events.join('; ')) })
  return mark
}

async function fixture(overrides: { sourceOverride?: () => void; unpaired?: boolean } = {}, disposers = cleanup) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-online-test-'))
  disposers.push(() => rm(dir, { recursive: true, force: true }))
  const subs = { vault: path.join(dir, 'vault'), data: path.join(dir, 'data'), work: path.join(dir, 'work') }
  await Promise.all(Object.values(subs).map(x => mkdir(x, { mode: 0o700 })))
  await mkdir(path.join(subs.vault, 'inbox'))
  await writeFile(path.join(subs.vault, 'inbox/online.md'), '# Synthetic live note')
  const filename = path.join(subs.data, 'nuvyn.db')
  await writeFile(filename, emptyDatabaseBytes, { mode: 0o600 })
  const db = new Database(filename, { fileMustExist: true })
  disposers.push(() => { db.close() })
  db.pragma('foreign_keys = ON')
  db.pragma('journal_mode = WAL')
  db.pragma('wal_autocheckpoint = 0')
  if (!overrides.unpaired) {
    const ownership = await acquireInstanceWriterOwnership(subs.vault, subs.data)
    try { await enrollStoragePairing(db, subs.vault, subs.data, 'new-instance') }
    finally { await ownership.release() }
  }
  const [write, other] = db.transaction(() => {
    db.prepare("INSERT INTO users(id,username,username_normalized,password_hash,created_at,updated_at) VALUES(1,'owner','owner',?,1,1)")
      .run(ownerPasswordHash)
    db.exec('INSERT INTO auth_instance VALUES(1,1,1,1)')
    return [createSession(db, 1), createSession(db, 1)] as const
  })()
  const runtime = createAuthRuntime({ db, config: loadAuthConfig({ NUVYN_PUBLIC_ORIGIN: origin }), env: {}, logger() {} })
  installAuthRuntimeForTesting(runtime)
  const app = new Hono()
  const online = createOnlineExportRoutes({ source: () => { overrides.sourceOverride?.(); return { ...subs, masterKeyEnv: {} } }, workDir: () => subs.work, db: () => db })
  disposers.push(() => online.stop())
  app.use('/api/*', instanceWriteBoundary)
  app.use('/api/*', authBoundary)
  app.route('/', online.routes)
  app.get('/api/health', c => c.json({ ok: true }))
  app.get('/api/test-side-effect', c => {
    db.prepare("INSERT INTO settings VALUES('get-mutated', 'yes')").run()
    return c.json({ ok: true })
  })
  const cookie = (session: typeof write) => runtime.config.cookie.name + '=' + session.rawToken
  const api = (method: string, options: { signal?: AbortSignal; origin?: string | null; session?: typeof write | null; data?: Record<string, unknown>; prepare?: boolean; id?: string } = {}) => {
    const headers = new Headers()
    if (options.prepare) headers.set('X-Nuvyn-Export-Mode', 'prepare')
    if (options.id) headers.set('X-Nuvyn-Export-Id', options.id)
    if (options.origin !== null) headers.set('Origin', options.origin ?? origin)
    if (options.session !== null) headers.set('Cookie', cookie(options.session ?? write))
    let body: string | undefined
    if (method === 'POST') {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(options.data ?? { ownerPassword, packagePassword, externalWritersPaused: true })
      headers.set('Content-Length', String(Buffer.byteLength(body)))
    }
    return app.request(origin + ONLINE_EXPORT_PATH, { method, headers, body, signal: options.signal })
  }
  return { ...subs, app, api, db, write, other, cookie, stop: online.stop }
}

describe('online migration API', () => {
  // The real route still verifies the password every time. Only the fixture's
  // repeated generation of that same synthetic credential is redundant.
  beforeAll(async () => {
    ownerPasswordHash = await hashPassword(ownerPassword)
    // Reuse only the pristine, migrated schema. Each test opens its own real
    // file, enables WAL and commits fresh sessions and its scenario data.
    const template = new Database(':memory:')
    try {
      template.pragma('foreign_keys = ON')
      template.transaction(() => applyMigrations(template))()
      emptyDatabaseBytes = template.serialize()
    } finally { template.close() }
  })

  it('verifies a separately saved encrypted instance backup then atomically applies and restores the original Ledger', async () => {
    const f = await fixture()
    f.app.route('/api/ledger', createLedgerImportRoutes({
      db: () => f.db, vault: () => f.vault, data: () => f.data,
      workspace: () => ({ directory: f.work, automatic: false }),
    }))
    const now = Date.now()
    const service = createLedgerService(f.db, undefined, { now: () => now })
    service.createSettings({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }, 'apply-settings')
    const account = JSON.parse(service.createAccount({ name: 'Original account', type: 'bank', nature: 'asset',
      currency: 'CNY', openingDate: '2020-01-01', openingBalanceMinor: 100000, note: '' }, 'apply-account').responseBodyJson)
    const loan = JSON.parse(service.createAccount(parseAccountCreateRequest({ name: 'Synthetic loan', type: 'loan', nature: 'liability',
      currency: 'CNY', openingDate: '2020-01-01', openingBalanceMinor: 20000 }), 'apply-loan').responseBodyJson)
    const salary = JSON.parse(service.createCategory(parseCategoryCreateRequest({ kind: 'income', name: 'Synthetic salary' }), 'apply-salary').responseBodyJson)
    const expense = JSON.parse(service.createCategory(parseCategoryCreateRequest({ kind: 'expense', name: 'Synthetic expense' }), 'apply-expense').responseBodyJson)
    const make = (key: string, fields: Record<string, unknown>) => JSON.parse(service.createTransaction(parseTransactionCreateRequest({ occurredAt: now - 1000, ...fields }), key).responseBodyJson)
    const income = make('salary', { type: 'income', accountId: account.id, categoryId: salary.id, amountMinor: 8000, grossAmountMinor: 10000,
      deductions: [{ id: 'tax', name: 'Tax', amountMinor: 2000 }] })
    const repayment = make('repayment', { type: 'transfer', transferKind: 'repayment', fromAccountId: account.id, toAccountId: loan.id, amountMinor: 5000, feeMinor: 123, interestExcludedFromBudget: true })
    const phone = make('phone', { type: 'expense', accountId: account.id, categoryId: expense.id, amountMinor: 400000, excludedFromBudget: true })
    expect(phone.excludedFromBudget).toBe(true)
    const recycled = make('recycled', { type: 'expense', accountId: account.id, categoryId: expense.id, amountMinor: 100 })
    service.deleteTransaction(recycled.id, { expectedVersion: recycled.version })
    const project = randomUUID()
    f.db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES (?,?,?,?)').run(project,'Synthetic linked project', now, now)
    f.db.prepare("INSERT INTO project_references(project_id,kind,target_id,created_at) VALUES (?,'ledger',?,?)").run(project, income.id, now)
    f.db.prepare("INSERT INTO ledger_budget_cycle_config(ledger_id,start_day) VALUES (1,20)").run()
    f.db.prepare("INSERT INTO ledger_budget_amounts(cycle_start,kind,amount_minor) VALUES ('2026-12-20','default',300000)").run()
    const baseline = createLedgerExchangeSnapshot(f.db, { now: () => now })
    const changeSet: LedgerExchangeChangeSet = { format: 'nuvyn-ledger-changeset', version: 1,
      baseline: { fingerprint: baseline.fingerprint, sourceLedgerId: baseline.state.sourceLedgerId },
      changes: [{ kind: 'account', id: account.id, expectedVersion: account.version, name: 'Renamed account' },
        { kind: 'transaction', id: phone.id, expectedVersion: phone.version, fields: { note: 'Device', payee: 'Shop', location: 'Store' } }], categoryMappings: [] }
    const plan = createLedgerImportPlan(f.db, changeSet, { now: () => now })
    const exported = await f.api('POST')
    expect(exported.status, exported.status === 200 ? '' : await exported.clone().text()).toBe(200)
    const saved = Buffer.from(await exported.arrayBuffer())
    const output = path.join(path.dirname(f.work), 'owner-saved.nuvyn')
    await writeFile(output, saved, { mode: 0o600 })
    const verify = (body: Buffer, overrides: Record<string, string> = {}) => f.app.request(origin + '/api/ledger/exchange-backup-verify', {
      method: 'POST', body: new Uint8Array(body), headers: { Origin: origin, Cookie: f.cookie(f.write),
        'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length), 'x-nuvyn-backup-saved': 'true',
        'x-nuvyn-owner-password': encodeURIComponent(ownerPassword), 'x-nuvyn-package-password': encodeURIComponent(packagePassword), ...overrides },
    })
    const apply = (body: unknown, key: string, cookie = f.cookie(f.write)) => {
      const text = JSON.stringify(body)
      return f.app.request(origin + '/api/ledger/exchange-apply', { method: 'POST', body: text,
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)), 'Idempotency-Key': key } })
    }
    expect((await verify(saved, { Cookie: '' })).status).toBe(401)
    expect((await verify(saved, { Origin: 'https://other.invalid' })).status).toBe(403)
    expect((await verify(saved, { 'x-nuvyn-backup-saved': 'false' })).status).toBe(400)
    const corrupted = Buffer.from(saved); corrupted[corrupted.length - 1]! ^= 1
    expect((await verify(corrupted)).status).not.toBe(200)
    const capacity = vi.spyOn(inventory, 'requireCapacity').mockRejectedValueOnce(new MigrationError('insufficient-space'))
    try { expect((await verify(saved)).status).toBe(503) } finally { capacity.mockRestore() }
    expect(createLedgerExchangeSnapshot(f.db).fingerprint).toBe(baseline.fingerprint)
    const verified = await verify(saved)
    expect(verified.status, await verified.clone().text()).toBe(200)
    const firstProof = await verified.json()
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1', 'active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
    const reverified = await verify(await readFile(output))
    expect(reverified.status, await reverified.clone().text()).toBe(200)
    const proof = await reverified.json()
    expect(proof.backupId).toBe(firstProof.backupId)
    expect(proof.expiresAt).toBeGreaterThan(firstProof.expiresAt)
    const input = { changeSet, confirmed: true, confirmedChangeSetFingerprint: plan.changeSetFingerprint,
      confirmedPlanFingerprint: plan.planFingerprint, asOf: plan.asOf, backup: proof }
    expect((await apply(input, 'foreign-session', f.cookie(f.other))).status).toBe(409)
    expect(createLedgerExchangeSnapshot(f.db).fingerprint).toBe(baseline.fingerprint)
    const applied = await apply(input, 'actual-apply')
    expect(applied.status, await applied.clone().text()).toBe(201)
    const originalResponse = await applied.text()
    const result = JSON.parse(originalResponse)
    expect(result).toMatchObject({ status: 'applied', reconciliationPassed: true, backupId: proof.backupId, changed: { accounts: 1 } })
    expect(service.getTransaction(phone.id)).toMatchObject({ excludedFromBudget: true, note: 'Device' })
    expect(service.getTransaction(repayment.id)).toMatchObject({ interestExcludedFromBudget: true })
    const replayed = await apply(input, 'actual-apply')
    expect(replayed.status).toBe(201)
    expect(await replayed.text()).toBe(originalResponse)
    expect((await apply(input, 'new-key')).status).toBe(409)
    expect(createLedgerExchangeSnapshot(f.db).fingerprint).toBe(result.resultFingerprint)
    const stage = path.join(path.dirname(f.work), 'independent-restore')
    await mkdir(stage, { mode: 0o700 })
    const restored = await packages.stageRestorePackage(output, stage, Buffer.from(packagePassword), healthySignal, {})
    const candidate = new Database(path.join(restored.directory, 'data', 'nuvyn.db'), { readonly: true })
    try { expect(createLedgerExchangeSnapshot(candidate, { now: () => now })).toEqual(baseline); expect(checkDatabase(candidate)).toBe(LATEST_SCHEMA_VERSION) }
    finally { candidate.close() }
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1', 'active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
  }, 30_000)

  it('requires the current owner session, exact Origin, independent secret and re-authentication', async () => {
    const f = await fixture()
    expect((await f.api('POST', { session: null })).status).toBe(401)
    expect((await f.api('POST', { origin: 'https://different.invalid' })).status).toBe(403)
    expect((await f.api('POST', { origin: null })).status).toBe(403)
    expect((await f.api('POST', { data: { ownerPassword, packagePassword: ownerPassword, externalWritersPaused: true } })).status).toBe(400)
    expect((await f.api('POST', { data: { ownerPassword, packagePassword, externalWritersPaused: false } })).status).toBe(400)
    expect((await f.api('POST', { data: { ownerPassword: 'wrong-fixture-password', packagePassword, externalWritersPaused: true } })).status).toBe(401)
    expect((await f.api('POST', { data: { ownerPassword, packagePassword: 'x'.repeat(9000) } })).status).toBe(413)
    expect(await (await f.api('GET')).json()).toEqual({ enabled: true, stage: 'idle' })
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['unpaired', 'mismatched'] as const)('blocks complete online export for %s storage', async pairing => {
    const f = await fixture({ unpaired: pairing === 'unpaired' })
    if (pairing === 'mismatched') {
      await writeFile(path.join(f.vault, '.nuvyn/storage-identity.json'),
        JSON.stringify({ id: '11223344-1122-3344-5566-123456789abc', origin: 'new-instance' }))
    }
    const result = await f.app.request(origin + MIGRATION_PREFLIGHT_PATH, { method: 'POST', headers: {
      Origin: origin, Cookie: f.cookie(f.write),
    } })
    expect(result.status, await result.clone().text()).toBe(200)
    expect(await result.json()).toMatchObject({ pairing, completeExportAvailable: false, partialExportAvailable: false })
    const response = await f.api('POST', { data: { ownerPassword, packagePassword, externalWritersPaused: true } })
    expect(response.ok).toBe(false)
    expect(await response.json()).toMatchObject({ code: pairing === 'unpaired' ? 'storage-pairing-required' : 'storage-pairing-mismatched' })
  })

  it('preflights read-only and binds partial export approval to the exact missing Note set', async () => {
    const f = await fixture()
    f.db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run('missing-note-id', 'inbox/missing', 'Missing', 1, 1)
    const changesBefore = f.db.prepare('SELECT total_changes() AS changes').get()
    const response = await f.app.request(origin + MIGRATION_PREFLIGHT_PATH, { method: 'POST', headers: {
      Origin: origin, Cookie: f.cookie(f.write),
    } })
    expect(response.status, await response.clone().text()).toBe(200)
    const result = await response.json() as {
      report: { complete: boolean; issues: Array<{ id: string; domain: string; code: string }> }
      completeExportAvailable: boolean
      partialExportAvailable: boolean
      partialIssueIds: string[]
    }
    const missing = result.report.issues.filter(issue => issue.domain === 'note' && issue.code === 'document-file-missing')
    expect(result.report.complete).toBe(true)
    expect(missing).toHaveLength(1)
    expect(result.completeExportAvailable).toBe(false)
    expect(result.partialExportAvailable).toBe(true)
    expect(result.partialIssueIds).toEqual(missing.map(issue => issue.id))
    expect(f.db.prepare('SELECT total_changes() AS changes').get()).toEqual(changesBefore)
    expect(f.db.prepare("SELECT count(*) FROM documents WHERE id='missing-note-id'").pluck().get()).toBe(1)
  })

  it('reports an unreadable Board asset without confirming an otherwise eligible partial export', async () => {
    const f = await fixture()
    const id = randomUUID()
    const bytes = Buffer.from('asset')
    const filename = path.join(f.data, 'assets', id)
    await mkdir(path.dirname(filename), { recursive: true })
    await writeFile(filename, bytes)
    f.db.prepare('INSERT INTO assets(id,mime_type,byte_size,sha256,storage_key,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, 'image/png', bytes.length, createHash('sha256').update(bytes).digest('hex'), id, 1)
    f.db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run('missing-note-id', 'inbox/missing', 'Missing', 1, 1)
    const open = fs.open.bind(fs)
    const access = vi.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
      if (file === filename) throw Object.assign(new Error('fixture access denied'), { code: 'EACCES' })
      return open(file, flags, mode)
    })
    try {
      const response = await f.app.request(origin + MIGRATION_PREFLIGHT_PATH, { method: 'POST', headers: {
        Origin: origin, Cookie: f.cookie(f.write),
      } })
      expect(response.status, await response.clone().text()).toBe(200)
      const result = await response.json()
      expect(result).toMatchObject({
        completeExportAvailable: false,
        partialExportAvailable: false,
        partialIssueIds: [],
      })
      expect(result.report.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'document-file-missing', severity: 'missing-data' }),
        expect.objectContaining({ code: 'board-asset-unverifiable', resource: `asset/${id}`, severity: 'critical' }),
      ]))
      expect(result.report.issues).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'board-asset-missing' })]))
    } finally {
      access.mockRestore()
    }
  })

  it.skipIf(process.platform === 'win32')('blocks both complete and partial preflight when a registered Note resolves through a symlink', async () => {
    const f = await fixture()
    f.db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run('linked-note-id', 'inbox/linked', 'Linked', 1, 1)
    const outside = path.join(f.work, 'outside.md')
    await writeFile(outside, '# Outside')
    await symlink(outside, path.join(f.vault, 'inbox/linked.md'))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const response = await f.app.request(origin + MIGRATION_PREFLIGHT_PATH, { method: 'POST', headers: {
        Origin: origin, Cookie: f.cookie(f.write),
      } })
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ code: 'migration-preflight-failed' })
      const event = warning.mock.calls.find(([label]) => label === '[nuvyn] migration-export')
      expect(event).toBeDefined()
      expect(JSON.parse(event![1])).toMatchObject({ stage: 'preflight', code: 'unsupported-file-type' })
      expect(event![1]).not.toContain(outside)
    } finally { warning.mockRestore() }
    expect(await readFile(outside, 'utf8')).toBe('# Outside')
    expect(f.db.prepare('SELECT COUNT(*) FROM documents WHERE id=?').pluck().get('linked-note-id')).toBe(1)
  })

  it('captures committed WAL via the live connection, reopens writes before download, and revokes only the copied sessions', async ({ onTestFailed }) => {
    const mark = traceExportOnFailure(onTestFailed)
    const f = await fixture()
    mark('fixture ready')
    f.db.prepare("INSERT INTO settings VALUES('wal-only', 'ready')").run()
    const sourceBefore = createHash('sha256').update(await readFile(path.join(f.data, 'nuvyn.db'))).digest('hex')
    expect((await lstat(path.join(f.data, 'nuvyn.db-wal'))).size).toBeGreaterThan(32)

    const response = await f.api('POST')
    expect(response.status, await (response.status === 200 ? Promise.resolve('ok') : response.clone().text())).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-disposition')).toContain('attachment;')
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes.length).toBe(Number(response.headers.get('content-length')))
    expect(bytes.includes(Buffer.from('Synthetic live note'))).toBe(false)
    expect(f.db.open).toBe(true)
    expect(f.db.prepare('SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL').pluck().get()).toBe(2)
    expect(createHash('sha256').update(await readFile(path.join(f.data, 'nuvyn.db'))).digest('hex')).toBe(sourceBefore)
    expect((await f.app.request(origin + '/api/test-side-effect', { headers: { Cookie: f.cookie(f.write) } })).status).toBe(200)

    const output = path.join(f.work, 'result.nuvyn')
    await writeFile(output, bytes)
    await withVerifiedCandidate(output, f.work, Buffer.from(packagePassword), healthySignal, async (candidate, manifest) => {
      expect(manifest.entries.some(e => e.name === 'vault/inbox/online.md')).toBe(true)
      expect(manifest.entries.some(e => e.name.endsWith('-wal'))).toBe(false)
      const copy = new Database(path.join(candidate, 'data/nuvyn.db'), { readonly: true, fileMustExist: true })
      try {
        expect(copy.prepare("SELECT value FROM settings WHERE key='wal-only'").pluck().get()).toBe('ready')
        expect(copy.prepare("SELECT 1 FROM settings WHERE key='get-mutated'").get()).toBeUndefined()
        expect(copy.prepare('SELECT count(*) FROM auth_sessions WHERE revoked_at IS NOT NULL').pluck().get()).toBe(2)
      } finally { copy.close() }
    })
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('prepares only a verified nonempty package, binds download to the same session, and consumes it once', async ({ onTestFailed }) => {
    const mark = traceExportOnFailure(onTestFailed)
    const f = await fixture()
    mark('fixture ready')
    const response = await f.api('POST', { prepare: true })
    expect(response.status).toBe(200)
    const { jobId, bytes } = await response.json()
    expect(bytes).toBeGreaterThan(52)
    expect((await f.api('GET', { id: jobId, session: f.other })).status).toBe(404)
    expect((await f.api('DELETE', { id: 'other-id' })).status).toBe(404)
    const download = await f.api('GET', { id: jobId })
    expect(download.status).toBe(200)
    expect(Number(download.headers.get('Content-Length'))).toBe(bytes)
    expect((await download.arrayBuffer()).byteLength).toBe(bytes)
    expect((await f.api('GET', { id: jobId })).status).toBe(404)
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reproduces the unavailable work directory, reports sanitized diagnostics and can export after it is created', async ({ onTestFailed }) => {
    const mark = traceExportOnFailure(onTestFailed)
    const f = await fixture()
    mark('fixture ready')
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await rm(f.work, { recursive: true })
      f.db.prepare("INSERT INTO settings VALUES('fixture-data', 'synthetic')").run()
      const before = await readFile(path.join(f.vault, 'inbox/online.md'), 'utf8')
      const response = await f.api('POST', { prepare: true })
      expect(response.status).toBe(503)
      const error = await response.json()
      expect(error).toMatchObject({ code: 'migration-workspace-unavailable', jobId: expect.any(String) })
      expect(JSON.parse(String(spy.mock.calls[0]?.[1]))).toMatchObject({
        stage: 'preparing', systemCode: 'ENOENT', jobId: error.jobId,
      })
      expect(JSON.stringify(spy.mock.calls)).not.toContain(f.work)
      expect(await readFile(path.join(f.vault, 'inbox/online.md'), 'utf8')).toBe(before)
      expect(f.db.prepare("SELECT value FROM settings WHERE key='fixture-data'").pluck().get()).toBe('synthetic')
      await mkdir(f.work, { mode: 0o700 })
      const retry = await f.api('POST', { prepare: true })
      expect(retry.status).toBe(200)
      const { jobId } = await retry.json()
      expect((await f.api('DELETE', { id: jobId })).status).toBe(202)
      await f.stop()
      await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { spy.mockRestore() }
  })

  it('does not disclose arbitrary exception text in the response or diagnostic', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const f = await fixture({ sourceOverride() { throw new Error('synthetic-secret-NeverLog /fake/path') } })
      const response = await f.api('POST')
      expect(response.status).toBe(500)
      const payload = await response.text()
      expect(JSON.parse(payload)).toMatchObject({ code: 'migration-export-failed' })
      expect(payload).not.toContain('NeverLog')
      expect(JSON.parse(String(warning.mock.calls[0]?.[1]))).toMatchObject({ type: 'Error', stage: 'preparing' })
      expect(JSON.stringify(warning.mock.calls)).not.toMatch(/NeverLog|\/fake\/path/)
    } finally { warning.mockRestore() }
  })

  describe('an authentic online export streamed into Setup', () => {
    const sourceCleanup: typeof cleanup = []
    let bytes: ArrayBuffer
    let sourceNote: string
    let beforeNote: string

    // Reuse bytes from one real authenticated HTTP export. Each test below
    // has an independent target, workspace, auth runtime and request.
    beforeAll(async () => {
      const source = await fixture({}, sourceCleanup)
      sourceNote = path.join(source.vault, 'inbox/online.md')
      beforeNote = await readFile(sourceNote, 'utf8')
      try {
        const exported = await source.api('POST')
        expect(exported.status).toBe(200)
        bytes = await exported.arrayBuffer()
        expect(bytes.byteLength).toBeGreaterThan(0)
      } finally { resetAuthRuntimeForTesting() }
    })
    afterAll(async () => {
      for (const action of sourceCleanup.splice(0).reverse()) await action()
    })

    async function setupTarget() {
      const directory = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-setup-test-'))
      cleanup.push(() => rm(directory, { recursive: true, force: true }))
      const target = { vault: path.join(directory, 'blank-vault'), data: path.join(directory, 'blank-data') }
      const privateWork = path.join(directory, 'setup-private')
      await Promise.all([...Object.values(target), privateWork].map(dir => mkdir(dir, { mode: 0o700 })))
      const targetFilename = path.join(target.data, 'nuvyn.db')
      await writeFile(targetFilename, emptyDatabaseBytes, { mode: 0o600 })
      const db = new Database(targetFilename, { fileMustExist: true })
      cleanup.push(() => db.close())
      const bootstrapToken = 'synthetic-target-bootstrap-token-0123456789'
      const runtime = createAuthRuntime({ db, config: loadAuthConfig({ NUVYN_PUBLIC_ORIGIN: origin }),
        env: { NUVYN_SETUP_TOKEN: bootstrapToken }, logger() {} })
      installAuthRuntimeForTesting(runtime)
      const setup = createSetupPackageRoutes({ workDir: () => privateWork, roots: () => target })
      cleanup.push(() => setup.stop())
      const app = new Hono()
      app.use('/api/*', instanceWriteBoundary)
      app.use('/api/*', authBoundary)
      app.route('/', setup.routes)
      const send = ({ token = bootstrapToken, requestOrigin = origin, packageBytes = bytes } = {}) =>
        app.request(origin + MIGRATION_SETUP_PATH, { method: 'POST', body: packageBytes,
          headers: { origin: requestOrigin, 'content-type': 'application/octet-stream',
            'content-length': String(packageBytes.byteLength),
            'x-nuvyn-setup-token': encodeURIComponent(token), 'x-nuvyn-package-password': encodeURIComponent(packagePassword) } })
      return { db, runtime, send, target, privateWork }
    }

    it('verifies the complete package without importing into the running target', async () => {
      const { db, runtime, send, target, privateWork } = await setupTarget()
      const result = await send()
      expect(result.status, result.status === 200 ? 'verified' : await result.clone().text()).toBe(200)
      expect(await result.json()).toEqual({ result: 'package-verified', completeness: 'complete', pairing: 'paired' })
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(result.headers.get('set-cookie')).toBeNull()
      expect(runtime.service.ownerExists()).toBe(false)
      expect(await readdir(target.vault)).toEqual([])
      expect(await readFile(sourceNote, 'utf8')).toBe(beforeNote)
      await expect(lstat(path.join(privateWork, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
      db.prepare("INSERT INTO users(id,username,username_normalized,password_hash,created_at,updated_at) VALUES(1,'owner','owner',?,1,1)")
        .run(ownerPasswordHash)
      db.exec('INSERT INTO auth_instance VALUES(1,1,1,1)')
      expect((await send()).status).toBe(409)
    })

    it('rejects invalid Origin, setup token and truncated uploads', async () => {
      const { send } = await setupTarget()
      expect((await send({ requestOrigin: 'https://other.invalid' })).status).toBe(403)
      expect((await send({ token: 'invalid' })).status).toBe(401)
      const short = await send({ packageBytes: bytes.slice(0, 12) })
      expect(short.status).toBe(413)
      expect(await short.json()).toMatchObject({ code: 'invalid-package-size' })
    })
  })

  it('rejects write-producing GETs during draining, restricts cancellation to the creating session, and reopens writes', async () => {
    const f = await fixture()
    const admitted = instanceWriteBarrier.enterRequest()!
    cleanup.push(admitted.release)
    const exportRequest = f.api('POST')
    // Avoid sleeps: probe the real admission boundary while the deliberate
    // writer lease prevents the export from completing.
    let settled = false
    void exportRequest.then(() => { settled = true }, () => { settled = true })
    for (;;) {
      if (settled) throw new Error('export did not wait for the writer')
      const probe = instanceWriteBarrier.enterRequest()
      if (!probe) break
      probe.release()
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    expect((await f.app.request(origin + '/api/health')).status).toBe(200)
    const blocked = await f.app.request(origin + '/api/test-side-effect', { headers: { Cookie: f.cookie(f.write) } })
    expect(blocked.status).toBe(503)
    expect((await blocked.json()).code).toBe('instance-maintenance-busy')
    expect(f.db.prepare("SELECT 1 FROM settings WHERE key='get-mutated'").get()).toBeUndefined()
    expect((await f.api('POST', { session: f.other })).status).toBe(409)
    expect(await (await f.api('GET', { session: f.other })).json()).toEqual({ enabled: true, stage: 'idle' })
    expect((await f.api('DELETE', { session: f.other })).status).toBe(404)
    expect((await f.api('DELETE', { origin: null })).status).toBe(403)
    expect((await f.api('DELETE')).status).toBe(202)
    expect((await exportRequest).status).toBe(409)
    admitted.release()
    expect((await f.app.request(origin + '/api/test-side-effect', { headers: { Cookie: f.cookie(f.write) } })).status).toBe(200)
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  describe('prepared download interruption', () => {
    let prepared: { fixture: Awaited<ReturnType<typeof fixture>>; jobId: string; bytes: number }

    beforeEach(async () => {
      const f = await fixture()
      const assetId = randomUUID()
      // Leave data to stream after the first read and one queued chunk.
      const minimumBytes = 2 * 1024 * 1024
      const asset = Buffer.alloc(minimumBytes, 75)
      await mkdir(path.join(f.data, 'assets'))
      await writeFile(path.join(f.data, 'assets', assetId), asset)
      f.db.prepare('INSERT INTO assets(id,mime_type,byte_size,sha256,storage_key,created_at) VALUES(?,?,?,?,?,?)')
        .run(assetId, 'image/png', asset.length, createHash('sha256').update(asset).digest('hex'), assetId, 1)
      // Use the same prepare/GET boundary as the browser. The real snapshot,
      // encryption and verification must succeed before measuring interruption.
      const response = await f.api('POST', { prepare: true })
      expect(response.status, response.ok ? 'prepared' : await response.clone().text()).toBe(200)
      const { jobId, bytes } = await response.json()
      expect(bytes).toBeGreaterThan(minimumBytes)
      prepared = { fixture: f, jobId, bytes }
    })

    it.each(['disconnect', 'revocation'] as const)('stops an in-progress download after %s', async action => {
      const { fixture: f, jobId, bytes } = prepared
      const connection = new AbortController()
      const response = await f.api('GET', { id: jobId, signal: connection.signal })
      expect(response.status).toBe(200)
      expect(Number(response.headers.get('Content-Length'))).toBe(bytes)
      const body = response.body!.getReader()
      const first = await body.read()
      expect(first.done).toBe(false)
      expect(first.value!.byteLength).toBeGreaterThan(0)
      expect(first.value!.byteLength).toBeLessThan(bytes)
      if (action === 'disconnect') connection.abort()
      else f.db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE id=?').run(Date.now(), f.write.session.id)
      await expect((async () => { while (!(await body.read()).done) { /* drain encrypted chunks */ } })())
        .rejects.toThrow(/migration-download/)
      // Wait on the actual shutdown/cleanup boundary instead of relying on a delay.
      await f.stop()
      await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  it('clears only its reserved private slot during recovery', async () => {
    const f = await fixture()
    const unrelated = path.join(f.work, 'unrelated.txt')
    await writeFile(unrelated, 'keep')
    const orphan = await acquireOnlineWorkspace(f.work, f)
    await mkdir(orphan.job, { mode: 0o700 })
    await writeFile(path.join(orphan.job, 'partial'), 'mock crash')
    await orphan.release()
    const recovered = await acquireOnlineWorkspace(f.work, f)
    try { await recovered.clean() } finally { await recovered.release() }
    expect(await readFile(unrelated, 'utf8')).toBe('keep')
    await expect(lstat(orphan.job)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
