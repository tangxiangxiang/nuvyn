// Real supervised Vite + isolated original-path reset. No developer data.
import assert from 'node:assert/strict'
import { execFileSync, fork, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Browser } from '@playwright/test'
import { seedMaintenanceFixture } from './maintenance-fixture.js'
import { stageRestorePackage, verifyPackage } from '../server/migration/package.js'
import { verifyWindowsResetDirectory } from '../server/instanceReset/windowsControl.js'
import { assertLocalResetStorage } from '../server/instanceReset/platform.js'
import { pendingResetSetup } from './reset-setup.js'
import { repairInheritedStorageAccess } from './repair-reset-storage.js'
import { resetControlPath } from '../server/instanceReset/paths.js'
import { DEV_STOP, DEV_RESET_TEST_BARRIER } from '../server/devSupervisorLifecycle.js'
import { ensureRepo } from '../server/history/repo.js'
import { MIGRATION_EXPORT_PATH, MIGRATION_SETUP_RESTORE_PATH, MIGRATION_OWNER_RESTORE_PATH, MIGRATION_OWNER_RESET_PATH, MIGRATION_RESTORE_STATUS_PATH, MIGRATION_SETUP_PATH, RESET_SETUP_LOCAL_RECOVERY_META } from '../shared/instanceMigration.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// A normal Windows checkout inherits from the user's profile. Hosted runner
// scratch volumes can grant write access to every authenticated user.
const parent = process.platform === 'win32' ? os.homedir() : process.env.NUVYN_SUPERVISOR_SMOKE_TMP ?? os.tmpdir()
const root = await mkdtemp(path.join(await realpath(parent), 'nuvyn-reset-http-'))
const browserFlow = process.argv.includes('--browser')
const inheritedFixture = process.platform === 'win32' && browserFlow
const storageParent = inheritedFixture ? path.join(root, 'synthetic-project') : root
const vault = path.join(storageParent, 'vault')
const data = path.join(storageParent, 'data')
const fault = process.argv.find(arg => arg.startsWith('--fault='))?.slice(8)
assert.ok(!fault || !browserFlow && ['stopped', 'deleting', 'deleted:0', 'initializing', 'verified', 'completed'].includes(fault))
const apiRoot = path.join(root, 'html')
let browser: Browser | undefined
let step = 'prepare fixture'
const token = randomUUID()
const password = 'synthetic-owner-for-in-place-reset'
const portProbe = createServer()
await new Promise<void>(resolve => portProbe.listen(0, '127.0.0.1', resolve))
const bound = portProbe.address()
assert.ok(bound && typeof bound !== 'string')
const port = bound.port
const origin = 'http://127.0.0.1:' + port
await new Promise<void>(resolve => portProbe.close(() => resolve()))
const safeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(NUVYN_|VAULT_DIR$|GIT_|NODE_OPTIONS$)/i.test(key)))
type App = { child: ChildProcess; exit: Promise<number | null>; logs(): string }
const children: App[] = []
const packagePassword = 'synthetic-instance-reset-export-password'
const exportWork = path.join(root, 'verify')
function start(storage = { vault, data }, interrupt?: string, appRoot = apiRoot): App {
  const child = fork(path.join(repo, 'scripts/dev-supervisor.ts'),
    [appRoot, '--config', path.join(repo, 'vite.config.ts'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: root, silent: true, execArgv: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href],
      env: { ...safeEnv, VAULT_DIR: storage.vault, NUVYN_E2E_DB_PATH: path.join(storage.data, 'nuvyn.db'), NUVYN_PUBLIC_ORIGIN: origin, NUVYN_SETUP_TOKEN: token, NUVYN_TEST_IN_PLACE_RESET_AT: interrupt } })
  let logs = ''
  for (const stream of [child.stdout!, child.stderr!]) stream.on('data', chunk => { logs = (logs + chunk).slice(-9000) })
  const exit = new Promise<number | null>(resolve => child.once('close', resolve))
  const record = { child, exit, logs: () => logs }
  children.push(record)
  return record
}
async function awaitState(app: ReturnType<typeof start>, check: () => Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    if (await check().catch(() => false)) return
    if (app.child.exitCode !== null) throw new Error(app.logs())
    await delay(150)
  }
  throw new Error(app.logs())
}
const req = (target: string, init?: RequestInit) => fetch(origin + target, {
  // Complete export includes real scrypt, SQLite and Git work on hosted runners.
  ...init, signal: AbortSignal.timeout(target.endsWith('restore') || target === MIGRATION_OWNER_RESET_PATH ? 125_000
    : target === MIGRATION_EXPORT_PATH || target === MIGRATION_SETUP_PATH ? 60_000 : 6000),
})
const json = (value: object, headers: Record<string, string> = {}): RequestInit =>
  ({ method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) })
const auth = (response: Response) => response.headers.getSetCookie()[0]?.split(';')[0] ?? ''
async function stop(app: ReturnType<typeof start>) {
  if (app.child.connected) app.child.send(DEV_STOP)
  assert.equal(await app.exit, 0, app.logs())
}

async function resetAuthenticated(cookie: string) {
  const status = await req('/api/auth/status', { headers: { Cookie: cookie } })
  const generation = status.headers.get('X-Nuvyn-Instance-Generation')
  assert.ok(generation)
  const headers = { Cookie: cookie, 'X-Nuvyn-Instance-Generation': generation }
  const prepared = await req(MIGRATION_OWNER_RESET_PATH, json({ ownerPassword: password, confirmation: 'RESET' }, headers))
  assert.equal(prepared.status, 201, await prepared.clone().text())
  const id = (await prepared.json()).id as string
  const receipt = auth(prepared)
  const armed = await req(MIGRATION_OWNER_RESET_PATH, {
    ...json({}, { ...headers, Cookie: cookie + '; ' + receipt, 'X-Nuvyn-Reset-Id': id }), method: 'PUT',
  })
  assert.equal(armed.status, 202, await armed.clone().text())
  return { id, receipt, generation }
}

function fixturePowerShell(script: string, file: string) {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const source = "$ErrorActionPreference = 'Stop'\n$file = $env:NUVYN_ACL_FIXTURE_FILE\n" + script
  return execFileSync(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')], {
    env: { ...safeEnv, NUVYN_ACL_FIXTURE_FILE: file }, timeout: 30_000, encoding: 'utf8',
  }).trim()
}

async function verifyWindowsControlAcl(control: string) {
  const probe = path.join(control, 'synthetic-acl-probe')
  await writeFile(probe, 'fixture', { flag: 'wx' })
  const change = (outside: boolean) => {
    const script = [
      '$acl = [IO.File]::GetAccessControl($file)',
      '$acl.SetAccessRuleProtection($true, $true)',
      ...(outside ? [
        "$everyone = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')",
        "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($everyone, 'Read', 'Allow'))",
      ] : []),
      '[IO.File]::SetAccessControl($file, $acl)',
    ].join('\n')
    fixturePowerShell(script, probe)
  }
  try {
    change(false)
    await verifyWindowsResetDirectory(control)
    change(true)
    await assert.rejects(verifyWindowsResetDirectory(control), { code: 'dev-reset-windows-acl-unverified' })
  } finally { await rm(probe) }
}

async function exportAndVerify(cookie: string, basename: string) {
  const generation = (await req('/api/auth/status', { headers: { Cookie: cookie } })).headers.get('X-Nuvyn-Instance-Generation')!
  const prepared = await req(MIGRATION_EXPORT_PATH, json({ ownerPassword: password, packagePassword,
    externalWritersPaused: true, exportMode: 'complete' }, { Cookie: cookie, 'X-Nuvyn-Instance-Generation': generation, 'X-Nuvyn-Export-Mode': 'prepare' }))
  assert.equal(prepared.status, 200, await prepared.clone().text())
  const result = await prepared.json()
  const download = await req(MIGRATION_EXPORT_PATH, { headers: { Cookie: cookie, 'X-Nuvyn-Export-Id': result.jobId } })
  assert.equal(download.status, 200, await download.clone().text())
  assert.equal(download.headers.get('content-type'), 'application/octet-stream')
  const bytes = Buffer.from(await download.arrayBuffer())
  assert.ok(bytes.length > 52 && bytes.length === result.bytes)
  assert.equal(Number(download.headers.get('content-length')), bytes.length)
  const filename = path.join(root, basename)
  await writeFile(filename, bytes, { flag: 'wx', mode: 0o600 })
  const pass = Buffer.from(packagePassword)
  try {
    const manifest = await verifyPackage(filename, exportWork, pass, AbortSignal.timeout(60_000))
    assert.ok(manifest.entries.some(entry => entry.name === 'vault/literature/reset-fixture.md'))
    assert.ok(manifest.entries.some(entry => entry.name === 'vault/.git/HEAD'))
    assert.ok(manifest.entries.every(entry => !entry.name.includes('.nuvyn/instance-reset')))
    return { manifest, filename, bytes: bytes.length }
  } finally { pass.fill(0) }
}

async function competingExportRequest(Cookie: string, generation = 'legacy') {
  const response = await req(MIGRATION_EXPORT_PATH, json({ ownerPassword: password, packagePassword,
    externalWritersPaused: true, exportMode: 'complete' }, { Cookie, 'X-Nuvyn-Instance-Generation': generation })).catch(error => {
    assert.ok(error instanceof TypeError || error instanceof DOMException)
    return undefined
  })
  if (!response) return 'transport-aborted'
  if (!response.ok) {
    const failure = await response.json()
    assert.ok(['instance-maintenance-busy', 'migration-cancelled', 'auth-session-required', 'migration-session-ended',
      'instance-maintenance-in-progress', 'migration-online-disabled'].includes(failure.code), JSON.stringify(failure))
    return 'explicitly-rejected'
  }
  assert.equal(response.headers.get('content-type'), 'application/octet-stream')
  const declared = Number(response.headers.get('content-length'))
  assert.ok(declared > 52)
  const content = await response.arrayBuffer().catch(error => {
    assert.ok(error instanceof TypeError || error instanceof DOMException)
    return undefined
  })
  if (!content) return 'stream-aborted'
  assert.equal(content.byteLength, declared)
  const file = path.join(root, `racing-export-${generation}.nuvyn`)
  await writeFile(file, Buffer.from(content), { flag: 'wx', mode: 0o600 })
  const key = Buffer.from(packagePassword)
  try {
    const manifest = await verifyPackage(file, exportWork, key, AbortSignal.timeout(60_000))
    assert.ok(manifest.entries.some(entry => entry.name === 'vault/literature/reset-fixture.md'))
    return 'complete-verified'
  } finally { key.fill(0) }
}

try {
  if (process.platform === 'win32') {
    const role = fixturePowerShell(`
      $acl = [IO.Directory]::GetAccessControl($file)
      if ($acl.AreAccessRulesProtected -or !($acl.Access | Where-Object { $_.IsInherited })) { throw 'Expected inheritance' }
      $user = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
      if ($user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { 'elevated' } else { 'standard' }
    `, root)
    console.log('Windows inherited project ACL, token: ' + role)
    if (process.argv.includes('--require-standard-user')) assert.equal(role, 'standard')
  }
  if (inheritedFixture) await mkdir(storageParent)
  await mkdir(exportWork, { mode: 0o700 })
  // Use the same supervised API fixture for seeding and package validation
  // on every platform. Only the browser scenario needs the full UI graph.
  await mkdir(apiRoot, { mode: 0o700 })
  await writeFile(path.join(apiRoot, 'index.html'), '<title>Nuvyn synthetic instance</title>')
  let app = start()
  await awaitState(app, async () => (await req('/api/health')).ok)
  assert.ok(!(await (await req('/')).text()).includes(RESET_SETUP_LOCAL_RECOVERY_META))
  const setup = await req('/api/auth/setup', json({ bootstrapToken: token, username: 'old-owner', password }))
  assert.equal(setup.status, 201, await setup.clone().text())
  const session = auth(setup)
  assert.ok(session)
  const doc = await req('/api/posts', json({ path: 'literature/reset-fixture', title: 'Reset fixture' }, { Cookie: session }))
  assert.ok([200, 201].includes(doc.status), await doc.text())
  await stop(app)
  await ensureRepo(vault)
  const { trashPath, image, verifyBusiness } = await seedMaintenanceFixture(vault, data)
  const vaultIdentity = (await lstat(vault, { bigint: true })).ino
  const dataIdentity = (await lstat(data, { bigint: true })).ino
  const originalPair = await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8')
  let storageAcl: string[] = []
  const readAcl = (dir: string) => fixturePowerShell('[IO.Directory]::GetAccessControl($file).Sddl', dir)
  if (inheritedFixture) {
    step = 'accept inherited Modify from unresolved SIDs and Authenticated Users'
    const parentAcl = fixturePowerShell(`
      $acl = [IO.Directory]::GetAccessControl($file)
      foreach ($value in @('S-1-5-21-111-222-333-101','S-1-5-21-111-222-333-102','S-1-5-21-111-222-333-103','S-1-5-21-111-222-333-104','S-1-5-11')) {
        $subject = [Security.Principal.SecurityIdentifier]::new($value)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($subject, 'Modify', 'ContainerInherit, ObjectInherit', 'InheritOnly', 'Allow'))
      }
      [IO.Directory]::SetAccessControl($file, $acl)
      [IO.Directory]::GetAccessControl($file).Sddl
    `, storageParent)
    storageAcl = [parentAcl, readAcl(vault), readAcl(data)]
    await assertLocalResetStorage(vault, data)
    console.log('Windows inherited Modify accepted without repair')
  }
  app = start(undefined, fault)
  let atFault: Promise<void> | undefined
  if (fault) {
    const initial = app
    atFault = new Promise<void>((resolve, reject) => {
      initial.child.once('exit', () => reject(new Error(initial.logs())))
      initial.child.on('message', (message: { kind?: string; point?: string }) => {
        if (message.kind === DEV_RESET_TEST_BARRIER && message.point === fault) resolve()
      })
    })
    void atFault.catch(() => {})
  }
  await awaitState(app, async () => (await req('/api/health')).ok)
  assert.deepEqual(await (await req(MIGRATION_OWNER_RESET_PATH, { headers: { Cookie: session } })).json(),
    { available: true, mode: 'in-place' })
  step = 'formal pre-reset export and independent verification'
  const first = await exportAndVerify(session, 'before-reset.nuvyn')
  async function verifyRunning(cookie: string, generation: string, prior: string, storage = { vault, data }) {
    const headers = { Cookie: cookie }
    const status = await req('/api/auth/status', { headers })
    assert.ok((await status.json()).authenticated)
    assert.equal(status.headers.get('X-Nuvyn-Instance-Generation'), generation)
    assert.notEqual(generation, prior)
    assert.equal((await (await req('/api/auth/status', { headers: { Cookie: session } })).json()).authenticated, false)
    const stale = await req('/api/posts', json({ path: 'inbox/stale', title: 'stale' },
      { ...headers, 'X-Nuvyn-Instance-Generation': prior }))
    assert.equal(stale.status, 409)
    assert.equal((await stale.json()).code, 'instance-generation-changed')
    assert.match(await (await req('/api/tree', { headers })).text(), /reset-fixture/)
    assert.equal(await readFile(path.join(storage.vault, '.nuvyn/storage-identity.json'), 'utf8'), originalPair)
    await verifyBusiness(storage.vault, storage.data)
    const next = await exportAndVerify(cookie, generation + '.nuvyn')
    assert.deepEqual(next.manifest.pairing, first.manifest.pairing)
    assert.equal(next.manifest.historyVaultId, first.manifest.historyVaultId)
    for (const entry of first.manifest.entries.filter(e => e.kind === 'file' && !e.name.startsWith('vault/.git/') && e.name !== 'data/nuvyn.db')) {
      assert.deepEqual(next.manifest.entries.find(e => e.name === entry.name), entry)
    }
    console.log('LIVE_WEB_IMPORT_BUSINESS_AND_REEXPORT_OK')
  }
  step = 'reset authorization and unknown-file protection'
  if (process.platform === 'win32') {
    // Simulate interruption between mkdir and private ACL provisioning.
    await mkdir(resetControlPath(data), { mode: 0o700 })
  }
  const prepare = (ownerPassword: string, confirmation: string) =>
    req(MIGRATION_OWNER_RESET_PATH, json({ ownerPassword, confirmation }, { Cookie: session }))
  assert.equal((await prepare(password, 'reset')).status, 400)
  assert.equal((await prepare('wrong-password', 'RESET')).status, 401)
  if (process.platform === 'win32' && !fault) {
    step = 'reject a writable synthetic directory before authorizing deletion'
    const probe = path.join(data, 'acl-fixture')
    await mkdir(probe)
    try {
      await assertLocalResetStorage(vault, data)
      fixturePowerShell(`
        $acl = [IO.Directory]::GetAccessControl($file)
        $users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($users, 'ReadAndExecute', 'Allow'))
        $ownerRights = [Security.Principal.SecurityIdentifier]::new('S-1-3-4')
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($ownerRights, 'FullControl', 'Allow'))
        [IO.Directory]::SetAccessControl($file, $acl)
      `, probe)
      await assertLocalResetStorage(vault, data)
      fixturePowerShell(`
        $acl = [IO.Directory]::GetAccessControl($file)
        $users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($users, 'CreateFiles', 'Allow'))
        [IO.Directory]::SetAccessControl($file, $acl)
      `, probe)
      const ready = await prepare(password, 'RESET')
      assert.equal(ready.status, 201)
      const headers = { Cookie: session + '; ' + auth(ready), 'X-Nuvyn-Reset-Id': (await ready.json()).id }
      const blocked = await req(MIGRATION_OWNER_RESET_PATH, { ...json({}, headers), method: 'PUT' })
      assert.equal(blocked.status, 409)
      assert.equal((await blocked.json()).code, 'reset-windows-filesystem-unverified')
      assert.equal(blocked.headers.get('X-Nuvyn-Reset-Reservation'), 'released')
      assert.match(app.logs(), /storage data descendant-acl directory outside-writer builtin-users explicit 0x00000002/)
      assert.match(await readFile(path.join(vault, 'literature/reset-fixture.md'), 'utf8'), /Reset fixture/)
      assert.ok((await req('/api/auth/status', { headers: { Cookie: session } }).then(r => r.json())).authenticated)
    } finally { await rm(probe, { recursive: true }) }
  }
  // A user-owned file outside the authorized inventory must stop the
  // request before a durable reset, without touching the original pair.
  const unknown = path.join(data, 'owner-backup.nuvyn')
  await writeFile(unknown, 'independent backup', { flag: 'wx', mode: 0o600 })
  try {
    const ready = await prepare(password, 'RESET')
    assert.equal(ready.status, 201, await ready.clone().text())
    if (process.platform === 'win32') {
      await verifyWindowsControlAcl(resetControlPath(data))
    }
    const challenge = await ready.json()
    const blocked = await req(MIGRATION_OWNER_RESET_PATH, {
      ...json({}, { Cookie: session + '; ' + auth(ready), 'X-Nuvyn-Reset-Id': challenge.id }), method: 'PUT',
    })
    assert.equal(blocked.status, 409)
    assert.equal((await blocked.json()).code, 'reset-storage-unrecognized-entry')
    assert.equal(blocked.headers.get('X-Nuvyn-Reset-Reservation'), 'released')
    const replay = await req(MIGRATION_OWNER_RESET_PATH, {
      ...json({}, { Cookie: session + '; ' + auth(ready), 'X-Nuvyn-Reset-Id': challenge.id }), method: 'PUT',
    })
    assert.equal((await replay.json()).code, 'reset-plan-stale')
    assert.equal(await readFile(unknown, 'utf8'), 'independent backup')
    assert.match(await readFile(path.join(vault, 'literature/reset-fixture.md'), 'utf8'), /Reset fixture/)
  } finally { await rm(unknown) }
  let receipt: string | undefined
  let id: string
  let page
  if (browserFlow) {
    step = 'start real UI and open Settings'
    await stop(app)
    app = start(undefined, undefined, repo)
    await awaitState(app, async () => (await req('/api/health')).ok)
    const { chromium } = await import('@playwright/test')
    browser = await chromium.launch()
    const context = await browser.newContext()
    const [name, value] = session.split('=')
    await context.addCookies([{ name: name!, value: value!, url: origin }])
    page = await context.newPage()
    await page.goto(origin, { waitUntil: 'commit' })
    await page.getByTestId('account-button').click({ timeout: 90_000 })
    await page.getByTestId('account-settings').click()
    const settings = page.locator('.settings-modal')
    await settings.locator('.settings-nav').getByRole('button', { name: /^(数据与维护|Data & maintenance)$/i }).click()
    await settings.getByRole('button', { name: /^(实例重置|Instance Reset)$/ }).click()
    await settings.getByRole('button', { name: /^(重置实例|Reset instance)$/ }).click()
    const dialog = page.getByRole('dialog', { name: /^(实例重置|Instance Reset)$/ })
    assert.equal(await dialog.locator('input[type=file]').count(), 0)
    assert.equal(await dialog.getByRole('checkbox').count(), 0)
    await dialog.locator('input[type=password]').fill(password)
    const confirmation = dialog.getByRole('textbox', { name: /输入 RESET 确认|Type RESET to confirm/ })
    const action = dialog.getByRole('button', { name: /^(重置实例|Reset instance)$/ })
    await confirmation.fill('reset')
    assert.equal(await action.isDisabled(), true)
    await confirmation.fill('RESET')
    step = 'submit browser reset and wait for Setup'
    const ready = page.waitForResponse(response => response.url().endsWith(MIGRATION_OWNER_RESET_PATH) && response.request().method() === 'POST')
    await action.click()
    const accepted = await ready
    assert.equal(accepted.status(), 201, await accepted.text())
    id = (await accepted.json()).id as string
    await page.waitForURL(url => url.origin === origin && url.pathname === '/setup', { timeout: 70_000 })
    await page.locator('#setup-username').waitFor()
    assert.equal(await page.locator('#setup-token').count(), 0)
    const handoff = (await context.cookies()).find(entry => entry.name === 'nuvyn-in-place-reset-receipt' && entry.path === '/api/auth')
    assert.ok(handoff?.httpOnly)
    receipt = handoff.name + '=' + handoff.value
  } else {
    step = 'submit reset via API'
    const ready = await prepare(password, 'RESET')
    assert.equal(ready.status, 201, await ready.clone().text())
    id = (await ready.json()).id as string
    receipt = auth(ready)
    assert.ok(receipt && ready.headers.getSetCookie().every(value => value.includes('HttpOnly')))
    const activate = (cookie: string) => req(MIGRATION_OWNER_RESET_PATH, {
      ...json({}, { Cookie: cookie, 'X-Nuvyn-Reset-Id': id }), method: 'PUT',
    })
    assert.equal((await activate(session)).status, 409)
    const competingExport = competingExportRequest(session)
    let activated = await activate(session + '; ' + receipt).catch(error => { if (!fault) throw error; return undefined })
    if (activated?.status === 409) {
      // A definitive barrier rejection did not arm the operation. A
      // dropped response is never treated as permission to send it again.
      assert.equal((await activated.json()).code, 'instance-maintenance-busy')
      console.log('DEV_IN_PLACE_RESET_CONCURRENT_EXPORT ' + await competingExport)
      activated = await activate(session + '; ' + receipt)
    } else console.log('DEV_IN_PLACE_RESET_CONCURRENT_EXPORT ' + await competingExport)
    if (activated) assert.equal(activated.status, 202, await activated.clone().text())
    else assert.ok(fault)
  }
  if (atFault) {
    const previous = app
    await Promise.race([atFault, delay(45_000, undefined, { ref: false }).then(() => { throw new Error(previous.logs()) })])
    assert.ok(previous.child.kill('SIGKILL'))
    assert.notEqual(await previous.exit, 0)
    app = start()
    console.log('DEV_IN_PLACE_RESET_FORCED_STOP ' + fault)
  }
  step = 'verify restarted instance and authorized Setup'
  await awaitState(app, async () => {
    const status = await req(MIGRATION_RESTORE_STATUS_PATH, { headers: { 'X-Nuvyn-Restore-Id': id } })
    return status.ok && (await status.json()).result === 'reset'
  })
  assert.equal((await lstat(vault, { bigint: true })).ino, vaultIdentity)
  assert.equal((await lstat(data, { bigint: true })).ino, dataIdentity)
  await assert.rejects(lstat(path.join(data, 'cache/tts')), { code: 'ENOENT' })
  assert.notEqual(await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8'), originalPair)
  await assert.rejects(lstat(path.join(vault, 'literature/reset-fixture.md')), { code: 'ENOENT' })
  await assert.rejects(lstat(path.join(vault, trashPath)), { code: 'ENOENT' })
  assert.deepEqual(await (await req('/api/auth/status', { headers: { Cookie: receipt! } })).json(),
    { setupRequired: true, authenticated: false, setupAuthorized: true })
  assert.equal((await req('/api/auth/setup', json({ bootstrapToken: token, username: 'wrong-bootstrap', password }))).status, 401)
  const operatorToken = await pendingResetSetup(data)
  const setupHtml = await (await req('/setup')).text()
  assert.equal(setupHtml.includes(RESET_SETUP_LOCAL_RECOVERY_META), !inheritedFixture)
  assert.ok(!setupHtml.includes(operatorToken))
  if (page) {
    assert.equal(await page.locator('.setup-recovery-command').count(), 0)
    step = 'verify the exported package using the local setup token without a cookie'
    const verified = await req(MIGRATION_SETUP_PATH, {
      method: 'POST', body: await readFile(first.filename),
      headers: { Origin: origin, 'Content-Type': 'application/octet-stream',
        'X-Nuvyn-Setup-Token': operatorToken, 'X-Nuvyn-Package-Password': packagePassword },
    })
    assert.equal(verified.status, 200, await verified.clone().text())
    assert.equal((await verified.json()).completeness, 'complete')
    if (process.argv.includes('--web-import')) {
      step = 'browser Setup import with reset handoff'
      await page.getByRole('button', { name: /从迁移包导入|Import from a migration package/ }).click()
      await page.locator('#setup-restore-file').setInputFiles(first.filename)
      assert.equal(await page.locator('#setup-token').count(), 0)
      await page.locator('#setup-restore-package').fill(packagePassword)
      const form = page.locator('.browser-restore form')
      await form.locator('button[type=submit]').click()
      await form.getByRole('checkbox').check()
      const generation = await page.locator('meta[name="nuvyn-instance-generation"]').getAttribute('content')
      assert.ok(generation)
      const response = page.waitForResponse(r => r.url().endsWith(MIGRATION_SETUP_RESTORE_PATH) && r.request().method() === 'PUT')
      const submitted = page.waitForRequest(r => r.url().endsWith(MIGRATION_SETUP_RESTORE_PATH) && r.method() === 'PUT')
      await form.locator('button[type=submit]').click()
      assert.equal((await response).status(), 202)
      const restoreId = (await submitted).headers()['x-nuvyn-restore-id']!
      assert.ok(restoreId)
      await page.waitForURL(url => url.origin === origin && url.pathname === '/login', { timeout: 90_000 })
      await page.locator('#login-username').fill('old-owner')
      await page.locator('#login-password').fill(password)
      await page.locator('.auth-submit').click()
      await page.getByTestId('account-button').waitFor()
      assert.equal((await lstat(vault, { bigint: true })).ino, vaultIdentity)
      assert.equal((await lstat(data, { bigint: true })).ino, dataIdentity)
      const cookies = await page.context().cookies(origin + '/api/auth/status')
      await verifyRunning(cookies.map(c => c.name + '=' + c.value).join('; '), restoreId, generation)
      console.log('IMPORT_BROWSER_OK')
    } else {
      step = 'create the new Owner via browser handoff'
      await page.locator('#setup-username').fill('fresh-owner')
      await page.locator('#setup-password').fill(password)
      await page.locator('#setup-confirm-password').fill(password)
      await page.locator('#setup-owner-form button[type=submit]').click()
      await page.getByTestId('account-button').waitFor()
      assert.ok(!(await page.context().cookies()).some(entry => entry.name === 'nuvyn-in-place-reset-receipt' && entry.path === '/api/auth'))
    }
  } else {
    const installed = await req('/api/auth/setup', json({ bootstrapToken: '', username: 'fresh-owner', password }, { Cookie: receipt! }))
    assert.equal(installed.status, 201, await installed.clone().text())
    assert.ok(installed.headers.getSetCookie().some(value => value.startsWith('nuvyn-in-place-reset-receipt=;')))
    await assert.rejects(pendingResetSetup(data), { code: 'reset-setup-unavailable' })
    const repeated = await resetAuthenticated(auth(installed))
    await awaitState(app, async () => {
      const outcome = await req(MIGRATION_RESTORE_STATUS_PATH, { headers: { 'X-Nuvyn-Restore-Id': repeated.id } })
      return outcome.ok && (await outcome.json()).result === 'reset'
    })
    assert.notEqual((await req('/api/auth/status', { headers: { Cookie: repeated.receipt } })).headers.get('X-Nuvyn-Instance-Generation'), repeated.generation)
    assert.equal((await lstat(vault, { bigint: true })).ino, vaultIdentity)
    assert.equal((await lstat(data, { bigint: true })).ino, dataIdentity)
  }
  if (process.argv.includes('--import')) {
    await stop(app)
    const linkFault = 'linked:vault/' + image
    app = start(undefined, linkFault)
    await awaitState(app, async () => (await req('/api/health')).ok)
    const importPackage = async (cookie?: string, fresh?: { vault: string; data: string }) => {
      step = cookie ? 'owner import' : 'setup import'
      const endpoint = cookie ? MIGRATION_OWNER_RESTORE_PATH : MIGRATION_SETUP_RESTORE_PATH
      const headers: Record<string, string> = { Origin: origin }
      if (cookie) {
        headers.Cookie = cookie
        headers['X-Nuvyn-Instance-Generation'] = (await req('/api/auth/status', { headers })).headers.get('X-Nuvyn-Instance-Generation')!
      } else headers['X-Nuvyn-Setup-Token'] = fresh ? token : await pendingResetSetup(data)
      const prior = (await req('/api/auth/status', { headers })).headers.get('X-Nuvyn-Instance-Generation')!
      const available = await req(endpoint, { headers })
      assert.ok((await available.json()).enabled)
      const uploaded = await req(endpoint, { method: 'POST', body: await readFile(first.filename), headers: {
        ...headers, 'Content-Type': 'application/octet-stream', 'X-Nuvyn-Package-Password': packagePassword,
      } })
      assert.equal(uploaded.status, 200, await uploaded.clone().text())
      const review = await uploaded.json()
      headers['X-Nuvyn-Restore-Id'] = review.id
      const apply = (ownerPassword: string) => req(endpoint, { ...json({
        confirmReplacement: true, externalWritersPaused: true, ownerPassword,
      }, headers), method: 'PUT' })
      if (cookie) {
        assert.equal((await apply('incorrect')).status, 401)
        const reset = await req(MIGRATION_OWNER_RESET_PATH, json({ ownerPassword: password, confirmation: 'RESET' }, headers))
        assert.equal(reset.status, 409)
        assert.equal((await reset.json()).code, 'migration-job-busy')
        await writeFile(unknown, 'independent backup', { flag: 'wx' })
        try {
          const blocked = await apply(password)
          assert.equal(blocked.status, 409)
          assert.equal((await blocked.json()).code, 'reset-storage-unrecognized-entry')
          assert.equal(await readFile(unknown, 'utf8'), 'independent backup')
          await verifyBusiness(vault, data)
        } finally { await rm(unknown) }
      }
      const active = app
      const barrier = (target: App, point: string) => new Promise<void>(resolve => target.child.on('message', (m: {point?: string}) => {
        if (m.point === point) resolve()
      }))
      let interrupted = barrier(active, cookie ? 'installed:database' : linkFault)
      const competing = cookie && competingExportRequest(cookie, prior)
      let accepted = await apply(cookie ? password : '')
      if (competing) {
        console.log('IMPORT_CONCURRENT_EXPORT ' + await competing)
        if (accepted.status === 409) {
          assert.equal((await accepted.json()).code, 'instance-maintenance-busy')
          accepted = await apply(password)
        }
      }
      assert.equal(accepted.status, 202, await accepted.clone().text())
      if (!fresh) {
        for (const next of cookie ? ['verified', 'completed', undefined] : ['installed:vault', 'linked:data/nuvyn.db', undefined]) {
          await Promise.race([interrupted, delay(90_000, undefined, { ref: false }).then(() => { throw Error(app.logs()) })])
          assert.ok(app.child.kill('SIGKILL'))
          await app.exit
          app = start(undefined, next)
          if (next) interrupted = barrier(app, next)
        }
      }
      await awaitState(app, async () => {
        const result = await req(MIGRATION_RESTORE_STATUS_PATH, { headers: { 'X-Nuvyn-Restore-Id': review.id } })
        return result.ok && (await result.json()).result === 'restored'
      })
      assert.equal((await (await req('/api/auth/status', { headers: { Cookie: cookie ?? session } })).json()).authenticated, false)
      const signedIn = await req('/api/auth/login', json({ username: 'old-owner', password }))
      assert.equal(signedIn.status, 200)
      assert.equal((await lstat(vault, { bigint: true })).ino, vaultIdentity)
      assert.equal((await lstat(data, { bigint: true })).ino, dataIdentity)
      await verifyRunning(auth(signedIn), review.id, prior, fresh)
      return auth(signedIn)
    }
    const restoredSession = await importPackage()
    await stop(app)
    app = start(undefined, 'installed:database')
    await awaitState(app, async () => (await req('/api/health')).ok)
    const replaced = await importPackage(restoredSession)
    const generation = (await req('/api/auth/status')).headers.get('X-Nuvyn-Instance-Generation')!
    assert.ok((await req('/api/posts', json({ path: 'inbox/after-import', title: 'After import' },
      { Cookie: replaced, 'X-Nuvyn-Instance-Generation': generation }))).ok)
    await stop(app)
    app = start()
    await awaitState(app, async () => (await req('/api/health')).ok)
    assert.ok((await req('/api/posts/inbox/after-import', { headers: { Cookie: replaced } })).ok)
    assert.equal((await req('/api/auth/status')).headers.get('X-Nuvyn-Instance-Generation'), generation)
    await stop(app)
    const fresh = { vault: path.join(root, 'blank-vault'), data: path.join(root, 'blank-data') }
    app = start(fresh)
    await awaitState(app, async () => (await req('/api/health')).ok)
    await importPackage(undefined, fresh)
    console.log('IMPORT_SETUP_RECOVERY_AND_OWNER_OK')
  }
  step = 'restore and independently verify a fresh export'
  await stop(app)
  if (inheritedFixture) {
    assert.deepEqual([storageParent, vault, data].map(readAcl), storageAcl)
    step = 'test optional repair separately after reset'
    const freshPair = await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8')
    fixturePowerShell(`
      $acl = [IO.Directory]::GetAccessControl($file)
      $subject = [Security.Principal.SecurityIdentifier]::new('S-1-5-11')
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($subject, 'DeleteSubdirectoriesAndFiles', 'ContainerInherit, ObjectInherit', 'InheritOnly', 'Allow'))
      [IO.Directory]::SetAccessControl($file, $acl)
    `, storageParent)
    const unsafeAcl = readAcl(storageParent)
    await assert.rejects(assertLocalResetStorage(vault, data), { code: 'reset-windows-filesystem-unverified' })
    await repairInheritedStorageAccess(vault, data)
    await assertLocalResetStorage(vault, data)
    assert.equal(readAcl(storageParent), unsafeAcl)
    assert.equal(await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8'), freshPair)
    step = 'restore and independently verify a fresh export'
  }
  const staging = path.join(root, 'restore')
  await mkdir(staging, { mode: 0o700 })
  const key = Buffer.from(packagePassword)
  const restored = await stageRestorePackage(first.filename, staging, key, AbortSignal.timeout(60_000), {})
    .finally(() => key.fill(0))
  assert.equal(restored.result, 'restore-staged')
  const restoredVault = path.join(restored.directory, 'vault')
  const restoredData = path.join(restored.directory, 'data')
  await verifyBusiness(restoredVault, restoredData)
  app = start({ vault: restoredVault, data: restoredData })
  await awaitState(app, async () => (await req('/api/health')).ok)
  const login = await req('/api/auth/login', json({ username: 'old-owner', password }))
  assert.equal(login.status, 200, await login.clone().text())
  const again = await exportAndVerify(auth(login), 'after-restore.nuvyn')
  assert.deepEqual(again.manifest.pairing, first.manifest.pairing)
  assert.equal(again.manifest.historyVaultId, first.manifest.historyVaultId)
  step = 'reset the restored and re-exported instance'
  const restoredReset = await resetAuthenticated(auth(login))
  await awaitState(app, async () => {
    const status = await req('/api/auth/status', { headers: { Cookie: restoredReset.receipt } })
    if (!status.ok || status.headers.get('X-Nuvyn-Instance-Generation') === restoredReset.generation) return false
    const result = await status.json()
    return result.setupRequired && result.setupAuthorized && !result.authenticated
  })
  // No handoff cookie. Only the current completed reset's local capability works.
  const setupOwner = (bootstrapToken: string) =>
    req('/api/auth/setup', json({ bootstrapToken, username: 'recovered-owner', password }))
  assert.equal((await setupOwner(operatorToken)).status, 401)
  assert.equal((await setupOwner(await pendingResetSetup(restoredData))).status, 201)
  await assert.rejects(pendingResetSetup(restoredData), { code: 'reset-setup-unavailable' })
  await assert.rejects(lstat(path.join(restoredVault, 'literature/reset-fixture.md')), { code: 'ENOENT' })
  await stop(app)
  console.log('DEV_IN_PLACE_RESET_EXPORT ' + JSON.stringify({ firstBytes: first.bytes, restoredBytes: again.bytes,
    verifyBeforeAndAfter: true, restoredDiaryLedgerBoardNoteAttachmentHistory: true }))
  console.log('DEV_IN_PLACE_RESET_HTTP ' + JSON.stringify({ platform: process.platform, pathsPreserved: true,
    reauthenticated: true, receiptRequired: true, restarted: true, createdOwner: true, browser: browserFlow }))
} catch (error) {
  console.error('DEV_IN_PLACE_RESET_FAILED ' + step)
  for (const app of children) console.error(app.logs())
  throw error
} finally {
  await browser?.close()
  for (const app of children) {
    if (app.child.connected) app.child.send(DEV_STOP)
    await app.exit
  }
  await rm(root, { recursive: true, force: true })
}
