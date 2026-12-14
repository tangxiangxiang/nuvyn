// Real Vite lifecycle smoke. All storage, HTTP listeners and credentials are test fixtures.
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import type { Browser, Page } from '@playwright/test'
import { DEV_RESET_COMMITTED, DEV_RESET_REJECTED, DEV_RESET_TEST_BARRIER, DEV_STOP, DEV_TEST_RESET } from '../server/devSupervisorLifecycle.js'
import { readDevelopmentAdoption } from '../server/migration/devAdoption.js'
import { readWindowsResetRecord, readWindowsResetSelection } from '../server/migration/devResetWindows.js'
import { MIGRATION_OWNER_RESET_PATH } from '../shared/instanceMigration.js'
import { ensureNuvynVaultId, readExistingNuvynVaultId } from '../server/history/git.js'
import { inspectStoragePairing } from '../server/migration/pairing.js'
import { unwrapDiaryDekWithMasterKey, wrapDiaryDekWithMasterKey } from '../server/diaryAccess/crypto.js'
import { diaryLifeCrypto } from '../server/diaryAccess/lifeCrypto.js'
import { acquireInstanceWriterOwnership } from '../server/vaultWriterOwnership.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageConfig = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8'))
assert.equal(packageConfig.scripts.dev, 'node --import tsx scripts/dev-supervisor.ts')
const entry = path.join(repo, 'scripts/dev-supervisor.ts')
const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
const root = await realpath(await mkdtemp(path.join(process.env.NUVYN_SUPERVISOR_SMOKE_TMP ?? os.tmpdir(), 'nuvyn-supervisor-smoke-')))
const useBrowser = process.argv.slice(2).some(arg => arg === '--reset-browser' || arg === '--reset-browser-linux' || arg === '--adopt-browser')
const adopt = process.argv.includes('--adopt-http') || process.argv.includes('--adopt-browser')
const useHttp = process.argv.slice(2).some(arg => arg === '--reset-http' || arg === '--reset-http-linux' || arg === '--adopt-http')
const doReset = useBrowser || useHttp || process.argv.slice(2).some(arg => arg === '--reset' || arg === '--reset-linux')
const adoptionFault = process.argv.slice(2).find(arg => arg.startsWith('--adoption-fault='))?.split('=')[1]
assert.ok(!adoptionFault || adopt && ['adoption-prepared', 'adoption-committed'].includes(adoptionFault))
const windowsReset = doReset && process.platform === 'win32'
if (doReset) assert.ok(windowsReset ? useHttp || useBrowser : ['linux', 'darwin'].includes(process.platform) && !!process.getuid?.())
const fault = process.argv.slice(2).find(arg => arg.startsWith('--fault='))?.slice(8)
assert.ok(!fault || doReset && (windowsReset ? useHttp && ['stopped', 'checkpoint', 'committed'].includes(fault)
  : ['stopped', 'checkpoint', 'vault-installed', 'data-installed', 'committed'].includes(fault)))
let profileRoot = doReset && !adopt ? path.join(root, 'profile') : root
let vault = path.join(profileRoot, 'vault')
let data = path.join(profileRoot, 'data')
let control = path.join(profileRoot, 'control')
const fixtureHome = path.join(root, 'home')
const checkout = adopt ? path.join(root, 'checkout') : root
const replayCheckout = path.join(root, 'replay-checkout')
const appRoot = useBrowser ? repo : path.join(root, 'app')
let workspace = path.join(profileRoot, 'work')
let database = path.join(data, 'nuvyn.db')
const original = { vault, data, workspace, database }
const setupToken = randomUUID()
const rotatedToken = randomUUID()
const password = 'synthetic-dev-supervisor-owner'
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:NUVYN_|GIT_|VAULT_DIR$|NODE_OPTIONS$)/i.test(name)))
const servers = new Set<ReturnType<typeof start>>()
let browser: Browser | undefined
let page: Page | undefined

async function freePort(): Promise<number> {
  const reservation = createServer()
  await new Promise<void>((resolve, reject) => reservation.once('error', reject).listen(0, '127.0.0.1', resolve))
  const address = reservation.address()
  assert.ok(address && typeof address !== 'string')
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()))
  return address.port
}

function start(port: number, resetProfile = doReset && !adopt, interrupt?: string, replay?: string, adoptNow = false, adoptionInterrupt?: string) {
  assert.ok(!replay || !resetProfile)
  const targets = replay ? { vault: path.join(replay, 'vault'), data: path.join(replay, 'data'),
    work: path.join(replay, 'work') } : adopt ? { ...original, work: original.workspace } : { vault, data, work: workspace }
  const origin = 'http://127.0.0.1:' + port
  const child = fork(entry, [...(adoptNow ? ['--adopt-development-storage'] : []), appRoot, '--config', path.join(repo, 'vite.config.ts'), '--host', '127.0.0.1',
    '--port', String(port), '--strictPort'], {
    cwd: adopt && replay ? replayCheckout : checkout, execArgv: ['--import', loader], silent: true,
    env: { ...fixtureEnv, HOME: fixtureHome, USERPROFILE: fixtureHome, ...(resetProfile && windowsReset ? {}
      : { VAULT_DIR: targets.vault, NUVYN_E2E_DB_PATH: path.join(targets.data, 'nuvyn.db'), NUVYN_MIGRATION_WORK_DIR: targets.work }),
      ...(adoptionInterrupt ? { NUVYN_DEV_ADOPTION_TEST_AT: adoptionInterrupt } : {}),
      NUVYN_SETUP_TOKEN: setupToken, NUVYN_PUBLIC_ORIGIN: origin,
      ...(resetProfile ? { NUVYN_DEV_RESET_ROOT: profileRoot, ...(!useBrowser && !useHttp
        ? { NUVYN_DEV_RESET_SETUP_TOKEN: rotatedToken, NUVYN_DEV_RESET_TEST_IPC: '1', NUVYN_DEV_RESET_TEST_AT: interrupt }
        : interrupt ? { NUVYN_DEV_RESET_TEST_IPC: '1', NUVYN_DEV_RESET_TEST_AT: interrupt } : {}) } : {}) },
  })
  let logs = ''
  for (const stream of [child.stdout!, child.stderr!]) stream.on('data', chunk => { logs = (logs + chunk).slice(-10_000) })
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  const app = {
    child, origin, exited,
    logs: () => logs,
    async request(url: string, init: RequestInit = {}) {
      return fetch(origin + url, { ...init, signal: AbortSignal.timeout(2_500) })
    },
    async stop(viaSignal = false) {
      if (child.exitCode === null && child.signalCode === null && child.connected) {
        if (viaSignal) child.kill('SIGINT')
        else child.send(DEV_STOP)
      }
      const result = await exited
      servers.delete(app)
      return result
    },
  }
  servers.add(app)
  return app
}

const aborted = new AbortController()
const timer = setTimeout(() => aborted.abort(new Error('Development supervisor smoke timed out')), 90_000)

async function eventually(test: () => Promise<boolean>, errorMessage: () => string) {
  const limit = Date.now() + 25_000
  while (Date.now() < limit) {
    if (await test()) return
    await delay(150, undefined, { signal: aborted.signal })
  }
  throw new Error(errorMessage())
}

try {
  await mkdir(fixtureHome, { mode: 0o700 })
  if (adopt) await Promise.all([checkout, replayCheckout].map(dir => mkdir(dir, { mode: 0o700 })))
  if (doReset && !adopt) await mkdir(profileRoot, { mode: 0o700 })
  // HTTP/Chromium acceptance exercises normal opt-in and automatic profile
  // provisioning; only the IPC fault-injection path supplies its own layout.
  const manualStorage = useBrowser || useHttp ? [] : [vault, data, workspace, ...(doReset ? [control] : [])]
  await Promise.all([...manualStorage, ...(useBrowser ? [] : [appRoot])].map(dir => mkdir(dir, { mode: 0o700 })))
  const module = path.join(appRoot, 'entry.ts')
  if (!useBrowser) {
    await writeFile(path.join(appRoot, 'index.html'), '<script type="module" src="/entry.ts"></script>')
    await writeFile(module, 'export const marker = "before"\n')
  }
  const port = await freePort()
  let app = start(port, doReset && !adopt, fault)
  await eventually(async () => (await app.request('/api/health').catch(() => null))?.ok === true, app.logs)
  let cookie: string | undefined
  if (useBrowser) {
    const { chromium } = await import('@playwright/test')
    browser = await chromium.launch({ executablePath: process.env.NUVYN_CHROMIUM_PATH || undefined })
    // Own the context explicitly: browser.newPage() creates a one-page
    // context that is closed together with the original tab.
    const context = await browser.newContext()
    page = await context.newPage()
    // Readiness is the actual Setup form (below), not the window load event:
    // cold Vite dependencies and unrelated assets can postpone that event.
    await page.goto(app.origin + '/setup', { waitUntil: 'commit' })
    await page.locator('#setup-token').fill(setupToken)
    await page.locator('#setup-username').fill('supervisor-lab')
    await page.locator('#setup-password').fill(password)
    await page.locator('#setup-confirm-password').fill(password)
    await page.locator('#setup-owner-form button[type=submit]').click()
    await page.getByTestId('account-button').waitFor()
    const session = (await page.context().cookies()).find(entry => /nuvyn.*session/.test(entry.name))
    assert.ok(session)
    cookie = session.name + '=' + session.value
  } else {
    const setup = await app.request('/api/auth/setup', { method: 'POST',
      headers: { Origin: app.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ bootstrapToken: setupToken, username: 'supervisor-lab', password }) })
    assert.equal(setup.status, 201, await setup.clone().text())
    cookie = setup.headers.get('set-cookie')?.split(';')[0]
  }
  assert.ok(cookie)
  const reset = await app.request(MIGRATION_OWNER_RESET_PATH, { headers: { Cookie: cookie } })
  assert.equal(reset.status, 200, await reset.clone().text())
  assert.deepEqual(await reset.json(), doReset && !adopt ? { available: true, mode: 'development' }
    : { available: false, code: 'reset-unsupported-storage' })
  const post = await app.request('/api/posts', { method: 'POST',
    headers: { Cookie: cookie, Origin: app.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'literature/supervisor-fixture', title: 'Supervisor fixture' }) })
  assert.ok([200, 201].includes(post.status), await post.text())
  await assert.rejects(acquireInstanceWriterOwnership(vault, data), { code: 'HISTORY_VAULT_WRITER_ACTIVE' })
  if (!useBrowser) {
    assert.match(await (await app.request('/entry.ts')).text(), /before/)
    await writeFile(module, 'export const marker = "after"\n')
    await eventually(async () => (await (await app.request('/entry.ts')).text()).includes('"after"'), app.logs)
  }

  const duplicate = start(await freePort())
  const failed = await duplicate.exited
  assert.equal(failed.code, 1, duplicate.logs())
  assert.match(duplicate.logs(), doReset && !adopt ? /development-service-failed|Vault writer is active/ : /HISTORY_VAULT_WRITER_ACTIVE|Vault writer is active/)
  servers.delete(duplicate)

  if (doReset) {
    const git = (...args: string[]) => execFileSync('git', [
      '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args,
    ], { cwd: vault, env: fixtureEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init', '--template=')
    git('add', 'literature/supervisor-fixture.md')
    git('commit', '-m', 'Synthetic supervisor fixture')
    const oldHistory = await ensureNuvynVaultId(vault)
    const attachment = path.join(vault, 'attachments/images/fixture.bin')
    await mkdir(path.dirname(attachment), { recursive: true })
    await writeFile(attachment, 'synthetic attachment')
    const master = Buffer.alloc(32, 37)
    const dek = Buffer.alloc(32, 43)
    const diaryId = randomUUID()
    await writeFile(path.join(data, '.nuvyn-master-key'), master.toString('base64') + '\n', { flag: 'wx', mode: 0o600 })
    const db = new Database(database, { fileMustExist: true })
    let oldPair
    let oldCiphertext: Buffer
    let diaryAad: string
    try {
      oldPair = (await inspectStoragePairing(db, vault)).identity?.id
      assert.ok(oldPair)
      const owner = db.prepare('SELECT owner_user_id FROM auth_instance WHERE id=1').pluck().get()
      const crypto = diaryLifeCrypto(dek, diaryId, () => {})
      const wrap = wrapDiaryDekWithMasterKey(master, dek, diaryId)
      diaryAad = JSON.stringify([owner, 'day', '2026-11-03', 1])
      oldCiphertext = crypto.encrypt({ entries: ['synthetic diary fixture'] }, diaryAad)
      db.transaction(() => {
        db.prepare(`INSERT INTO diary_access_config (id,format_version,access_mode,vault_id,server_wrap_algorithm,
          server_wrap_version,server_wrap_nonce,server_wrapped_dek,server_wrap_tag,created_at,updated_at)
          VALUES (1,1,'standard',?,'aes-256-gcm',1,?,?,?,1,1)
          ON CONFLICT(id) DO UPDATE SET format_version=excluded.format_version,access_mode=excluded.access_mode,
            vault_id=excluded.vault_id,server_wrap_algorithm=excluded.server_wrap_algorithm,server_wrap_version=excluded.server_wrap_version,
            server_wrap_nonce=excluded.server_wrap_nonce,server_wrapped_dek=excluded.server_wrapped_dek,server_wrap_tag=excluded.server_wrap_tag,
            updated_at=excluded.updated_at`).run(diaryId, wrap.nonce, wrap.wrappedDek, wrap.tag)
        db.prepare('INSERT INTO diary_days VALUES(?,?,?,1,1,1)').run(owner, '2026-11-03', oldCiphertext)
        if (!adopt) db.exec("INSERT INTO documents(id,path,title,created_at,updated_at) VALUES('known-missing','inbox/known-missing','Missing fixture',1,1)")
        db.exec(`INSERT INTO ledger_settings(singleton_id,base_currency,timezone,created_at,updated_at) VALUES(1,'CNY','Asia/Shanghai',1,1)
            ON CONFLICT(singleton_id) DO UPDATE SET base_currency=excluded.base_currency,timezone=excluded.timezone;
          INSERT INTO ledger_accounts(id,name,type,nature,opening_balance_minor,opening_date,currency,created_at,updated_at)
            VALUES('fixture','Cash','cash','asset',12345,'2026-01-01','CNY',1,1);
          INSERT INTO board_materials(id,name,kind,content,created_at,updated_at) VALUES('fixture','Shape','svg','<svg/>',1,1);`)
      })()
    } finally { db.close(); master.fill(0); dek.fill(0) }

    if (adopt) {
      assert.deepEqual(await app.stop(), { code: 0, signal: null }, app.logs())
      const originalBytes = await readFile(original.database)
      if (adoptionFault) {
        const crash = start(port, false, undefined, undefined, true, adoptionFault)
        const hit = new Promise<void>((resolve, reject) => {
          crash.child.once('exit', () => reject(new Error(crash.logs())))
          crash.child.on('message', (message: { kind?: string; point?: string }) => {
            if (message.kind === DEV_RESET_TEST_BARRIER && message.point === adoptionFault) resolve()
          })
        })
        await Promise.race([hit, delay(25_000, undefined, { signal: aborted.signal, ref: false }).then(() => { throw new Error(crash.logs()) })])
        crash.child.kill('SIGKILL')
        assert.notEqual((await crash.exited).code, 0)
        servers.delete(crash)
        assert.equal(Boolean(await readDevelopmentAdoption(checkout, fixtureHome)), adoptionFault === 'adoption-committed')
        assert.deepEqual(await readFile(original.database), originalBytes)
      }
      app = start(port, false, undefined, undefined, adoptionFault !== 'adoption-committed')
      await eventually(async () => (await app.request('/api/health').catch(() => null))?.ok === true, app.logs)
      const selected = await readDevelopmentAdoption(checkout, fixtureHome)
      assert.ok(selected)
      profileRoot = selected
      vault = path.join(profileRoot, 'vault')
      data = path.join(profileRoot, 'data')
      control = path.join(profileRoot, 'control')
      workspace = path.join(profileRoot, 'work')
      database = path.join(data, 'nuvyn.db')
      assert.deepEqual(await readFile(original.database), originalBytes)
      assert.equal(await readFile(path.join(vault, 'literature/supervisor-fixture.md'), 'utf8'),
        await readFile(path.join(original.vault, 'literature/supervisor-fixture.md'), 'utf8'))
      assert.equal(git('rev-parse', 'HEAD'), execFileSync('git', ['-C', original.vault, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim())
      const login = await app.request('/api/auth/login', { method: 'POST',
        headers: { Origin: app.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'supervisor-lab', password }) })
      assert.equal(login.status, 200, await login.clone().text())
      cookie = login.headers.get('set-cookie')?.split(';')[0]
      assert.ok(cookie)
      if (page) {
        const [name, value] = cookie.split('=')
        assert.ok(name && value)
        await page.context().addCookies([{ name, value, url: app.origin }])
      }
      const status = await app.request(MIGRATION_OWNER_RESET_PATH, { headers: { Cookie: cookie } })
      assert.deepEqual(await status.json(), { available: true, mode: 'development', storage: { vault, data } })
      assert.deepEqual(await app.stop(), { code: 0, signal: null }, app.logs())
      app = start(port)
      await eventually(async () => (await app.request('/api/health').catch(() => null))?.ok === true, app.logs)
      assert.equal(await readDevelopmentAdoption(checkout, fixtureHome), profileRoot)
      assert.deepEqual(await readFile(original.database), originalBytes)
      if (page) await page.goto(app.origin, { waitUntil: 'commit' })
    }

    async function requestReset(password: string, kind: string) {
      const result = new Promise<{ kind: string; id?: string; code?: string; point?: string }>((resolve, reject) => {
        const t = setTimeout(() => { clean(); reject(new Error('Reset result timed out: ' + app.logs())) }, 35_000)
        function clean() { clearTimeout(t); app.child.off('message', receive); app.child.off('exit', early) }
        function early() { clean(); reject(new Error(app.logs())) }
        function receive(message: unknown) {
          const data = message as { kind?: string; id?: string; code?: string; point?: string }
          if (data?.kind !== DEV_RESET_COMMITTED && data?.kind !== DEV_RESET_REJECTED && data?.kind !== DEV_RESET_TEST_BARRIER) return
          clean()
          if (data.kind === kind) resolve({ ...data, kind })
          else reject(new Error('Unexpected reset result: ' + JSON.stringify(data) + '\n' + app.logs()))
        }
        app.child.on('message', receive)
        app.child.once('exit', early)
      })
      app.child.send({ kind: DEV_TEST_RESET, sessionToken: cookie!.slice(cookie!.indexOf('=') + 1), password,
        confirmation: 'RESET', externalWritersPaused: true })
      return result
    }

    const intentRecord = () => windowsReset
      ? readWindowsResetRecord(control, 'development-reset-intent.json', 8192)
      : readFile(path.join(control, 'development-reset-intent.json'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null
        throw error
      })
    if (windowsReset && !adopt) {
      const bypass = start(await freePort(), false)
      assert.equal((await bypass.exited).code, 1, bypass.logs())
      assert.match(bypass.logs(), /dev-reset-supervisor-required/)
    }
    const oldGeneration = (await app.request('/api/auth/status', { headers: { Cookie: cookie } })).headers.get('X-Nuvyn-Instance-Generation')
    let completed: { id?: string; point?: string }
    let receipt: string | undefined
    if (useHttp) {
      const headers = { Cookie: cookie, Origin: app.origin, 'Content-Type': 'application/json',
        ...(oldGeneration ? { 'X-Nuvyn-Instance-Generation': oldGeneration } : {}) }
      async function prepare(origin = app.origin, ownerPassword = password, confirmation = 'RESET') {
        return app.request(MIGRATION_OWNER_RESET_PATH, { method: 'POST', headers: { ...headers, Origin: origin },
          body: JSON.stringify({ ownerPassword, confirmation, externalWritersPaused: true }) })
      }
      assert.equal((await prepare('http://127.0.0.1:1')).status, 403)
      assert.equal((await prepare(app.origin, password, 'reset')).status, 400)
      assert.equal((await prepare(app.origin, 'synthetic-wrong-password')).status, 401)
      assert.equal(await intentRecord(), null)
      async function reserve() {
        const first = await prepare()
        assert.equal(first.status, 201, await first.clone().text())
        const cookies = first.headers.getSetCookie()
        assert.equal(cookies.length, 2)
        assert.ok(cookies.every(c => c.includes('HttpOnly') && c.includes('SameSite=Strict')))
        receipt = cookies[0]!.split(';')[0]
        const result = await first.json()
        assert.deepEqual(Object.keys(result).sort(), ['id', 'result'])
        return result.id as string
      }
      async function activate(id: string, proof?: string, cancel = false) {
        return app.request(MIGRATION_OWNER_RESET_PATH, { method: 'PUT', body: '{}', headers: { ...headers,
          Cookie: [cookie, proof].filter(Boolean).join('; '), 'X-Nuvyn-Reset-Id': id,
          ...(cancel ? { 'X-Nuvyn-Reset-Cancel': '1' } : {}),
        } })
      }
      const abandoned = await reserve()
      assert.equal((await activate(abandoned)).status, 409)
      assert.equal((await activate(abandoned, receipt, true)).status, 204)
      const id = await reserve()
      let publishedPoint: string | undefined
      const onPoint = (message: unknown) => {
        const point = message as { kind?: string; point?: string } | null
        if (point?.kind === DEV_RESET_TEST_BARRIER) publishedPoint = point.point
      }
      app.child.on('message', onPoint)
      try {
        assert.equal((await activate(id, receipt)).status, 202)
        if (fault) await eventually(async () => publishedPoint === fault, app.logs)
        else await eventually(async () => {
          const status = await app.request('/api/migration/restore-status', { headers: { 'X-Nuvyn-Restore-Id': id } }).catch(() => null)
          return !!status?.ok && (await status.json()).result === 'reset'
        }, app.logs)
      } finally { app.child.off('message', onPoint) }
      completed = { id, point: publishedPoint }
    } else if (useBrowser && page) {
      const before = (origin: string, ownerPassword: string, confirmation: string) => app.request(MIGRATION_OWNER_RESET_PATH, {
        method: 'POST', headers: { Cookie: cookie!, Origin: origin, 'Content-Type': 'application/json',
          ...(oldGeneration ? { 'X-Nuvyn-Instance-Generation': oldGeneration } : {}) },
        body: JSON.stringify({ ownerPassword, confirmation, externalWritersPaused: true }),
      })
      assert.equal((await before('http://127.0.0.1:1', password, 'RESET')).status, 403)
      assert.equal((await before(app.origin, password, 'reset')).status, 400)
      assert.equal((await before(app.origin, 'synthetic-wrong-password', 'RESET')).status, 401)
      assert.equal(await intentRecord(), null)
      assert.equal((await app.request('/api/posts/literature/supervisor-fixture', { headers: { Cookie: cookie } })).status, 200)
      await page.getByTestId('account-button').click()
      await page.getByTestId('account-settings').click()
      const settings = page.locator('.settings-modal')
      await settings.locator('.settings-nav').getByRole('button', { name: /^(数据与维护|Data & maintenance)$/i }).click()
      await settings.getByRole('button', { name: /^(实例重置|Instance Reset)$/ }).click()
      if (adopt) {
        await settings.getByText(vault, { exact: true }).waitFor({ state: 'visible' })
        await settings.getByText(data, { exact: true }).waitFor({ state: 'visible' })
      }
      await settings.getByRole('button', { name: /^(重置实例|Reset instance)$/ }).click()
      const dialog = page.getByRole('dialog', { name: /^(实例重置|Instance Reset)$/ })
      assert.equal(await dialog.locator('input[type=file]').count(), 0)
      await dialog.locator('input[type=password]').fill(password)
      await dialog.getByRole('checkbox').first().click()
      const confirmation = dialog.getByRole('textbox', { name: /输入 RESET 确认|Type RESET to confirm/ })
      const execute = dialog.getByRole('button', { name: /^(重置实例|Reset instance)$/ })
      await confirmation.fill('reset')
      assert.equal(await execute.isDisabled(), true)
      await confirmation.fill('RESET')
      await execute.click()
      // The router may preserve the previous route as ?redirect=/vault.
      // Still require the same instance and the exact Setup pathname.
      await page.waitForURL(url => url.origin === app.origin && url.pathname === '/setup', { timeout: 35_000 })
      completed = { id: JSON.parse((await intentRecord())!).id }
    } else {
      await requestReset('synthetic-wrong-password', DEV_RESET_REJECTED)
      assert.equal(await intentRecord(), null)
      assert.equal((await app.request('/api/posts/literature/supervisor-fixture', { headers: { Cookie: cookie } })).status, 200)
      completed = await requestReset(password, fault ? DEV_RESET_TEST_BARRIER : DEV_RESET_COMMITTED)
    }
    if (fault) {
      assert.equal(completed.point, fault)
      assert.ok(app.child.kill('SIGKILL'))
      const killed = await app.exited
      if (windowsReset) assert.ok(killed.signal || killed.code !== 0)
      else assert.equal(killed.signal, 'SIGKILL')
      servers.delete(app)
      completed.id = JSON.parse((await intentRecord())!).id
      if (['vault-installed', 'data-installed', 'committed'].includes(fault)) {
        // On case-insensitive APFS the case alias must not bypass the
        // startup guard even while the original root name is missing.
        if (process.platform === 'darwin') {
          await assert.rejects(acquireInstanceWriterOwnership(path.join(profileRoot, 'VAULT'), data),
            { code: 'cutover-recovery-required' })
          await assert.rejects(acquireInstanceWriterOwnership(vault, path.join(profileRoot, 'DATA')),
            { code: 'cutover-recovery-required' })
        }
        const bypass = start(await freePort(), false)
        assert.equal((await bypass.exited).code, 1, bypass.logs())
        assert.match(bypass.logs(), windowsReset ? /dev-reset-supervisor-required/ : /cutover-recovery-required/)
        servers.delete(bypass)
      }
      if (fault === 'vault-installed') {
        const replay = start(port, true, 'vault-incoming-returned')
        const barrier = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(replay.logs())), 15_000)
          replay.child.on('message', message => {
            const point = message as { kind?: string; point?: string }
            if (point?.kind !== DEV_RESET_TEST_BARRIER || point.point !== 'vault-incoming-returned') return
            clearTimeout(timer)
            resolve()
          })
          void replay.exited.then(() => { clearTimeout(timer); reject(new Error(replay.logs())) })
        })
        await barrier
        assert.ok(replay.child.kill('SIGKILL'))
        assert.equal((await replay.exited).signal, 'SIGKILL')
        servers.delete(replay)
        console.log('A2_DEV_RESET_FAULT ' + JSON.stringify({ point: 'recovery-interrupted', retry: 'required' }))
      }
      if (fault === 'committed') {
        const archivedNote = path.join(workspace, completed.id!, 'checkpoint/vault/literature/supervisor-fixture.md')
        const original = await readFile(archivedNote)
        try {
          await writeFile(archivedNote, 'damaged fixture')
          const invalid = start(port, true)
          assert.equal((await invalid.exited).code, 1, invalid.logs())
          assert.match(invalid.logs(), /dev-reset-checkpoint-file-mismatch/)
          servers.delete(invalid)
        } finally { await writeFile(archivedNote, original) }
        console.log('A2_DEV_RESET_FAULT ' + JSON.stringify({ point: 'checkpoint-tampered', startupBlocked: true }))
        const occupied = createServer()
        await new Promise<void>((resolve, reject) => occupied.once('error', reject).listen(port, '127.0.0.1', resolve))
        try {
          const failedBoot = start(port, true)
          assert.equal((await failedBoot.exited).code, 1, failedBoot.logs())
          assert.match(failedBoot.logs(), /already in use|EADDRINUSE/)
          servers.delete(failedBoot)
        } finally { await new Promise<void>(resolve => occupied.close(() => resolve())) }
        console.log('A2_DEV_RESET_FAULT ' + JSON.stringify({ point: 'replacement-vite-bind-failed', retry: 'required' }))
        if (windowsReset) {
          // The previous failed bind has already verified the first-boot
          // seal. Losing the key now must still fail on subsequent startup.
          const selected = await readWindowsResetSelection(profileRoot, control)
          const key = path.join(selected.roots.data, '.nuvyn-master-key')
          const saved = key + '.held'
          await rename(key, saved)
          try {
            const noKey = start(port, true)
            assert.equal((await noKey.exited).code, 1, noKey.logs())
            assert.match(noKey.logs(), /dev-reset-active-master-key-mismatch/)
            servers.delete(noKey)
            await assert.rejects(lstat(key), { code: 'ENOENT' })
          } finally { await rename(saved, key) }
        }
      }
      app = start(port, true)
    }
    assert.ok(completed.id)
    await eventually(async () => (await app.request('/api/health').catch(() => null))?.ok === true, app.logs)
    if (fault && fault !== 'committed') {
      assert.equal((await app.request('/api/posts/literature/supervisor-fixture', { headers: { Cookie: cookie } })).status, 200)
      assert.equal(await readExistingNuvynVaultId(vault), oldHistory)
      assert.equal(await readFile(attachment, 'utf8'), 'synthetic attachment')
      assert.deepEqual(await app.stop(), { code: 0, signal: null }, app.logs())
      const rolledBack = new Database(database, { readonly: true, fileMustExist: true })
      try {
        assert.equal((await inspectStoragePairing(rolledBack, vault)).identity?.id, oldPair)
        assert.deepEqual(rolledBack.prepare('SELECT encrypted_fields FROM diary_days').pluck().get(), oldCiphertext)
        assert.equal(rolledBack.prepare('SELECT opening_balance_minor FROM ledger_accounts').pluck().get(), 12345)
        assert.equal(rolledBack.prepare('SELECT name FROM board_materials').pluck().get(), 'Shape')
      } finally { rolledBack.close() }
      console.log('A2_DEV_RESET_FAULT ' + JSON.stringify({ point: fault, oldPairRecovered: true }))
    } else {
      const authStatus = await app.request('/api/auth/status', { headers: { Cookie: cookie } })
      assert.deepEqual(await authStatus.json(), { authenticated: false, setupRequired: true })
      const generation = authStatus.headers.get('X-Nuvyn-Instance-Generation')
      assert.ok(generation)
      assert.notEqual(generation, oldGeneration)
      const active = windowsReset ? await readWindowsResetSelection(profileRoot, control) : { id: completed.id, roots: { vault, data } }
      assert.equal(active.id, completed.id)
      assert.notEqual(await readExistingNuvynVaultId(active.roots.vault), oldHistory)
      await assert.rejects(lstat(path.join(active.roots.vault, 'attachments/images/fixture.bin')), { code: 'ENOENT' })
      if (windowsReset) assert.equal(await readFile(attachment, 'utf8'), 'synthetic attachment')
      const fresh = new Database(path.join(active.roots.data, 'nuvyn.db'), { readonly: true, fileMustExist: true })
      try {
        const state = await inspectStoragePairing(fresh, active.roots.vault)
        assert.equal(state.state, 'paired')
        assert.notEqual(state.identity?.id, oldPair)
        for (const table of ['users', 'auth_sessions', 'documents', 'diary_days', 'ledger_accounts', 'board_materials']) {
          assert.equal(fresh.prepare('SELECT count(*) FROM ' + table).pluck().get(), 0)
        }
      } finally { fresh.close() }
      assert.notEqual((await readFile(path.join(active.roots.data, '.nuvyn-master-key'), 'utf8')).trim(), Buffer.alloc(32, 37).toString('base64'))
      const archive = path.join(workspace, completed.id, 'checkpoint')
      assert.equal(await readFile(path.join(archive, 'vault/attachments/images/fixture.bin'), 'utf8'), 'synthetic attachment')
      assert.equal(await readExistingNuvynVaultId(path.join(archive, 'vault')), oldHistory)
      const checkpointDb = new Database(path.join(archive, 'data/nuvyn.db'), { readonly: true, fileMustExist: true })
      try {
        assert.equal((await inspectStoragePairing(checkpointDb, path.join(archive, 'vault'))).identity?.id, oldPair)
        assert.deepEqual(checkpointDb.prepare('SELECT encrypted_fields FROM diary_days').pluck().get(), oldCiphertext)
        assert.equal(checkpointDb.prepare('SELECT opening_balance_minor FROM ledger_accounts').pluck().get(), 12345)
        assert.equal(checkpointDb.prepare('SELECT name FROM board_materials').pluck().get(), 'Shape')
        const wrap = checkpointDb.prepare(`SELECT server_wrap_nonce AS nonce, server_wrapped_dek AS wrappedDek,
          server_wrap_tag AS tag, vault_id AS vaultId FROM diary_access_config WHERE id=1`).get() as
          Parameters<typeof unwrapDiaryDekWithMasterKey>[1]
        const savedKey = Buffer.from((await readFile(path.join(archive, 'data/.nuvyn-master-key'), 'utf8')).trim(), 'base64')
        try {
          const savedDek = unwrapDiaryDekWithMasterKey(savedKey, wrap)
          try {
            assert.deepEqual(diaryLifeCrypto(savedDek, wrap.vaultId, () => {}).decrypt(oldCiphertext, diaryAad),
              { entries: ['synthetic diary fixture'] })
          } finally { savedDek.fill(0) }
        } finally { savedKey.fill(0) }
        assert.deepEqual(checkpointDb.prepare('SELECT path FROM documents ORDER BY path').pluck().all(),
          adopt ? ['literature/supervisor-fixture'] : ['inbox/known-missing', 'literature/supervisor-fixture'])
        await assert.rejects(lstat(path.join(archive, 'vault/inbox/known-missing.md')), { code: 'ENOENT' })
      } finally { checkpointDb.close() }

      if (!fault) {
        const copy = path.join(root, 'replay')
        await cp(archive, copy, { recursive: true, errorOnExist: true, force: false })
        await mkdir(path.join(copy, 'work'), { mode: 0o700 })
        // A copy outside the protected source profile is the portable
        // rehearsal. The profile and all of its retained generations are
        // deliberately refused by the ordinary Vite startup on Windows.
        const replay = start(await freePort(), false, undefined, copy)
        await eventually(async () => (await replay.request('/api/health').catch(() => null))?.ok === true, replay.logs)
        assert.equal((await replay.request('/api/posts/literature/supervisor-fixture', { headers: { Cookie: cookie } })).status, 200)
        assert.equal(await readFile(path.join(copy, 'vault/attachments/images/fixture.bin'), 'utf8'), 'synthetic attachment')
        assert.deepEqual(await replay.stop(), { code: 0, signal: null }, replay.logs())
      }

      const setupAgain = (token: string) => app.request('/api/auth/setup', { method: 'POST',
        headers: { Origin: app.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ bootstrapToken: token, username: 'replacement-lab', password }) })
      assert.equal((await setupAgain(setupToken)).status, 401)
      if (useBrowser && page) {
        // Closing the old page does not remove the HttpOnly handoff in this
        // context. A new page reaches Setup without a plaintext code.
        const context = page.context()
        await page.close()
        page = await context.newPage()
        await page.goto(app.origin + '/setup', { waitUntil: 'commit' })
        await page.locator('#setup-username').waitFor()
        assert.equal(await page.locator('#setup-token').count(), 0)
        const handoff = (await context.cookies()).find(entry => entry.name === 'nuvyn_dev_reset' && entry.path === '/api/auth')
        assert.ok(handoff?.httpOnly && handoff.sameSite === 'Strict')
        assert.equal(await page.evaluate(() => document.cookie.includes('nuvyn_dev_reset')), false)
        await page.locator('#setup-username').fill('replacement-lab')
        await page.locator('#setup-password').fill(password)
        await page.locator('#setup-confirm-password').fill(password)
        await page.locator('#setup-owner-form button[type=submit]').click()
        await page.getByTestId('account-button').waitFor()
        assert.equal((await context.cookies()).some(entry => entry.name === 'nuvyn_dev_reset' && entry.path === '/api/auth'), false)
      } else if (useHttp) {
        assert.ok(receipt)
        const authorized = await app.request('/api/auth/status', { headers: { Cookie: receipt } })
        assert.deepEqual(await authorized.json(), { authenticated: false, setupRequired: true, setupAuthorized: true })
        const body = JSON.stringify({ bootstrapToken: '', username: 'replacement-lab', password })
        const noOrigin = await app.request('/api/auth/setup', { method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: receipt }, body })
        assert.equal(noOrigin.status, 401)
        const fromCookie = await app.request('/api/auth/setup', { method: 'POST',
          headers: { Origin: app.origin, 'Content-Type': 'application/json', Cookie: receipt }, body })
        assert.equal(fromCookie.status, 201, await fromCookie.clone().text())
        assert.ok(fromCookie.headers.getSetCookie().some(c => c.startsWith('nuvyn_dev_reset=;')))
        const replay = await app.request('/api/auth/setup', { method: 'POST',
          headers: { Origin: app.origin, 'Content-Type': 'application/json', Cookie: receipt }, body })
        assert.equal(replay.status, 409)
      } else {
        const replacement = await setupAgain(rotatedToken)
        assert.equal(replacement.status, 201, await replacement.clone().text())
      }
      assert.deepEqual(await app.stop(), { code: 0, signal: null }, app.logs())
      const afterRestart = start(port)
      await eventually(async () => (await afterRestart.request('/api/health').catch(() => null))?.ok === true, afterRestart.logs)
      assert.deepEqual(await afterRestart.stop(), { code: 0, signal: null }, afterRestart.logs())
      console.log('A2_DEV_RESET ' + JSON.stringify({ platform: process.platform, ownerReauthenticated: true,
        checkpointVerified: true, setupTokenRotated: true, restartedVite: true, oldSessionRejectedByReplacement: true,
        changedPairing: true, changedHistory: true, changedBrowserGeneration: true, noteDiaryLedgerBoardAttachment: true,
        adopted: adopt, adoptionFault, committedRecovery: fault === 'committed', checkpointReplayVite: !fault, browser: useBrowser, http: useHttp }))
    }
  } else {
    assert.deepEqual(await app.stop(), { code: 0, signal: null }, app.logs())
    await assert.rejects(app.request('/api/health'))
    const lease = await acquireInstanceWriterOwnership(vault, data)
    assert.ok(await lease.release())
    const db = new Database(database, { readonly: true, fileMustExist: true })
    try {
      assert.equal(db.prepare('SELECT path FROM documents WHERE path=?').pluck().get('literature/supervisor-fixture'),
        'literature/supervisor-fixture')
    } finally { db.close() }

    const again = start(port)
    await eventually(async () => (await again.request('/api/health').catch(() => null))?.ok === true, again.logs)
    const kept = await again.request('/api/posts/literature/supervisor-fixture', { headers: { Cookie: cookie } })
    assert.equal(kept.status, 200, await kept.text())
    assert.deepEqual(await again.stop(process.platform !== 'win32'), { code: 0, signal: null }, again.logs())
    console.log('A2_DEV_LIFECYCLE ' + JSON.stringify({ platform: process.platform, gracefulIpc: true,
      posixSigint: process.platform !== 'win32', watcherInvalidatedModule: true, repeatStart: true,
      duplicateWriterRejected: true, persistedNote: true, resetEnabled: false }))
  }
} catch (error) {
  for (const app of servers) console.error(app.logs())
  throw error
} finally {
  clearTimeout(timer)
  await browser?.close()
  await Promise.all([...servers].map(app => app.stop()))
  await rm(root, { recursive: true, force: true })
}
