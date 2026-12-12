import { expect, test, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { MIGRATION_PREFLIGHT_PATH } from '../shared/instanceMigration'

const repo = path.resolve(import.meta.dirname, '..')
const setupToken = 'synthetic-browser-migration-setup-token'
const sourcePassword = 'synthetic-browser-source-password'
const oldPassword = 'synthetic-browser-previous-password'
const packagePassword = 'synthetic-browser-package-password'
const sourceUsername = 'source-owner'
const children = new Set<ChildProcess>()
let root: string
let input: string

async function newOrigin() {
  const listener = createServer()
  await new Promise<void>((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve))
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('No fixture port')
  await new Promise<void>((resolve, reject) => listener.close(err => err ? reject(err) : resolve()))
  return `http://127.0.0.1:${address.port}`
}

async function start(label: string, layout: 'legacy' | 'managed') {
  const directory = path.join(root, label)
  await mkdir(path.join(directory, 'src', 'content'), { recursive: true })
  for (const name of ['data', 'control', 'work']) await mkdir(path.join(directory, name), { mode: 0o700 })
  await symlink(path.join(repo, 'dist'), path.join(directory, 'dist'), 'dir')
  const origin = await newOrigin()
  const app = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(repo, 'server/launch.ts')], {
    cwd: directory,
    env: {
      ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: new URL(origin).port,
      VAULT_DIR: undefined, NUVYN_E2E_DB_PATH: undefined, NUVYN_MASTER_KEY: undefined, NUVYN_MASTER_KEY_FILE: undefined,
      NUVYN_PUBLIC_ORIGIN: origin, NUVYN_SETUP_TOKEN: setupToken, NUVYN_STORAGE_LAYOUT: layout,
      NUVYN_MIGRATION_WORK_DIR: path.join(directory, 'work'),
      NUVYN_MIGRATION_RESTORE_CONTROL_DIR: layout === 'managed' ? path.join(directory, 'control', 'state') : undefined,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.add(app)
  let output = ''
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (data: Buffer) => { output = (output + data).slice(-20_000) })
  for (let i = 0; i < 60; i++) {
    if (app.exitCode !== null) throw new Error(output)
    const health = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1000) }).catch(() => null)
    if (health?.ok) return { origin, directory, logs: () => output }
    await setTimeout(250)
  }
  throw new Error('Production fixture did not start: ' + output)
}

async function setup(origin: string, username: string, password: string) {
  const response = await fetch(origin + '/api/auth/setup', { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bootstrapToken: setupToken, username, password }),
  })
  expect(response.status).toBe(201)
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  expect(cookie).toBeTruthy()
  return cookie!
}

test.beforeAll(async () => {
  // Production cutover requires a local durable filesystem, not tmpfs.
  root = await mkdtemp(path.join(path.dirname(repo), 'nuvyn-migration-e2e-'))
  const source = await start('source', 'legacy')
  await writeFile(path.join(source.directory, 'src/content/inbox/migration-fixture.md'), '# Production migration fixture\n')
  const cookie = await setup(source.origin, sourceUsername, sourcePassword)
  const exported = await fetch(source.origin + '/api/migration/exports', { method: 'POST',
    headers: { Cookie: cookie, Origin: source.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ownerPassword: sourcePassword, packagePassword, externalWritersPaused: true }),
  })
  expect(exported.status).toBe(200)
  input = path.join(root, 'example.nuvyn')
  await writeFile(input, Buffer.from(await exported.arrayBuffer()), { mode: 0o600 })
})

test.afterAll(async () => {
  await Promise.all([...children].map(child => {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
    return new Promise<void>(resolve => { child.once('exit', () => resolve()); child.kill('SIGTERM') })
  }))
  if (root) await rm(root, { recursive: true, force: true })
})

async function choosePackage(page: Page, prefix: string) {
  await page.locator(`#${prefix}-file`).setInputFiles(input)
  await page.locator(`#${prefix}-package`).fill(packagePassword)
  await page.getByRole('button', { name: /^(验证迁移包|Verify package)$/ }).click()
  await expect(page.getByRole('status').filter({ hasText: /验证通过|Package verified/ })).toBeVisible()
  const form = page.locator('.browser-restore form')
  await form.getByRole('checkbox', { name: /暂停 SMB|paused external writers/ }).check()
}

async function signIn(page: Page, username: string, password: string) {
  await page.locator('#login-username').fill(username)
  await page.locator('#login-password').fill(password)
  await page.locator('.auth-submit').click()
}

async function assertRestored(page: Page, origin: string, checkPreviousOwner = false) {
  await expect(page.getByRole('status').filter({ hasText: /恢复完成|Restore complete/ })).toBeVisible()
  await page.getByRole('link', { name: /^(登录|Sign in)$/ }).click()
  await expect(page).toHaveURL(origin + '/login')
  if (checkPreviousOwner) {
    await signIn(page, 'previous-owner', oldPassword)
    await expect(page.getByRole('alert')).toBeVisible()
  }
  await signIn(page, sourceUsername, sourcePassword)
  await expect(page.locator('.vault')).toBeVisible()
  const tree = await page.request.get(origin + '/api/tree')
  expect(tree.status()).toBe(200)
  expect(await tree.text()).toContain('migration-fixture')
}

test('Setup imports a real package into a fresh managed production instance', async ({ page }) => {
  const target = await start('blank', 'managed')
  await page.goto(target.origin)
  await expect(page).toHaveURL(/\/setup/)
  await page.locator('#setup-token').fill(setupToken)
  await page.getByRole('button', { name: /从迁移包导入|Import from a migration package/ }).click()
  await choosePackage(page, 'setup-restore')
  const confirmation = page.waitForResponse(r => r.url().endsWith('/api/migration/setup-restore') && r.request().method() === 'PUT')
  await page.getByRole('button', { name: /^(确认导入|Confirm import)$/ }).click()
  const accepted = await confirmation
  expect(accepted.status()).toBe(202)
  await assertRestored(page, target.origin)
})

test('Settings verifies Owner and replaces an initialized instance without merging', async ({ page }) => {
  const target = await start('initialized', 'managed')
  await setup(target.origin, 'previous-owner', oldPassword)
  const vaultParent = path.join(target.directory, 'src/content/.nuvyn-instance')
  const dataParent = path.join(target.directory, 'data/.nuvyn-instance')
  await writeFile(path.join(vaultParent, 'active/inbox/previous-note.md'), '# Do not merge\n')
  await writeFile(path.join(dataParent, 'active/previous-sentinel'), 'old data')
  await page.goto(target.origin)
  await signIn(page, 'previous-owner', oldPassword)
  await expect(page.locator('.vault')).toBeVisible()
  await page.locator('.navbar [data-testid="account-button"]').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await settings.locator('.settings-nav').getByRole('button', { name: /^(数据与维护|Data and maintenance|Data & maintenance)$/i }).click()
  await settings.getByRole('button', { name: /^(实例迁移|Instance migration)$/ }).click()
  await choosePackage(page, 'owner-restore')
  await page.locator('#owner-restore-owner').fill('wrong-owner-password')
  const replace = page.getByRole('button', { name: /确认覆盖此实例|Replace this instance/ })
  await replace.click()
  await expect(page.getByRole('alert')).toContainText(/Owner 密码不正确|Owner password is incorrect/)
  await page.locator('#owner-restore-owner').fill(oldPassword)
  await replace.click()
  await assertRestored(page, target.origin, true)
  for (const [parent, previous] of [[vaultParent, 'inbox/previous-note.md'], [dataParent, 'previous-sentinel']]) {
    expect(await lstat(path.join(parent!, 'active', previous!)).catch(() => null)).toBeNull()
    const slot = (await readdir(parent!)).find(name => name.startsWith('.nuvyn-restore-'))
    expect(slot).toBeTruthy()
    expect((await readFile(path.join(parent!, slot!, 'previous', previous!), 'utf8')).length).toBeGreaterThan(0)
  }
})

test('Settings exports only after failure recovery and the real browser saves a verified package', async ({ page }) => {
  const target = await start('export', 'legacy')
  const note = path.join(target.directory, 'src/content/inbox/export-fixture.md')
  await writeFile(note, '# Browser export fixture\n')
  await setup(target.origin, 'export-owner', oldPassword)
  let pickerCalls = 0
  await page.exposeFunction('recordUnexpectedPicker', () => { pickerCalls++ })
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: () => {
      void (window as Window & { recordUnexpectedPicker(): Promise<void> }).recordUnexpectedPicker()
      throw new Error('Picker must not be opened before validation')
    } })
  })
  await page.goto(target.origin)
  await signIn(page, 'export-owner', oldPassword)
  await expect(page.locator('.vault')).toBeVisible()
  await page.locator('.navbar [data-testid="account-button"]').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await settings.locator('.settings-nav').getByRole('button', { name: /^(数据与维护|Data & maintenance)$/i }).click()
  await settings.getByRole('button', { name: /^(实例迁移|Instance migration)$/ }).click()
  const checkAndChooseCompleteExport = async () => {
    const checked = page.waitForResponse(r =>
      new URL(r.url()).pathname === MIGRATION_PREFLIGHT_PATH && r.request().method() === 'POST')
    await settings.getByRole('button', { name: /^(检查后导出|Check before export|重新检查|Check again)$/ }).click()
    const response = await checked
    expect(response.status(), await response.text()).toBe(200)
    expect(await response.json()).toMatchObject({ completeExportAvailable: true, partialExportAvailable: false })
    await settings.getByText(/^(完整导出|Complete export)$/).click()
    await expect(settings.locator('#migration-owner-password')).toBeVisible()
  }
  const prepare = async () => {
    await settings.locator('#migration-owner-password').fill(oldPassword)
    await settings.locator('#migration-package-password').fill(packagePassword)
    await settings.getByRole('checkbox', { name: /暂停 SMB|paused external writers/ }).check()
    await settings.getByRole('button', { name: /^(导出迁移包|Export package)$/ }).click()
  }
  await expect(settings.locator('#migration-owner-password')).toHaveCount(0)
  await checkAndChooseCompleteExport()
  await rm(path.join(target.directory, 'work'), { recursive: true })
  await prepare()
  await expect(settings.getByRole('alert')).toContainText(/暂存目录不存在|workspace is missing/)
  expect(pickerCalls).toBe(0)
  await page.evaluate(() => { Reflect.deleteProperty(window, 'showSaveFilePicker')
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }) })
  await mkdir(path.join(target.directory, 'work'), { mode: 0o700 })
  await checkAndChooseCompleteExport()
  await prepare()
  await expect(settings.getByRole('status').filter({ hasText: /已验证，可以保存|verified and ready to save/ })).toBeVisible()
  const transfer = page.waitForResponse(r => r.url().endsWith('/api/migration/exports') && r.request().method() === 'GET'
    && 'x-nuvyn-export-id' in r.request().headers())
  const downloading = page.waitForEvent('download')
  await settings.getByRole('button', { name: /^(保存迁移包|Save migration package)$/ }).click()
  const [response, download] = await Promise.all([transfer, downloading])
  const result = path.join(target.directory, 'browser.nuvyn')
  await download.saveAs(result)
  expect(await download.failure()).toBeNull()
  expect((await lstat(result)).size).toBe(Number((await response.allHeaders())['content-length']))
  const verification = path.join(target.directory, 'independent')
  await mkdir(verification, { mode: 0o700 })
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(repo, 'server/migration/cli.ts'),
    'verify', '--input', result, '--staging', verification, '--password-stdin'], { stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdin.end(packagePassword + '\n')
  let report = ''
  child.stdout.on('data', data => { report += data })
  const status = await new Promise(resolve => child.once('exit', resolve))
  expect(status).toBe(0)
  expect(report).toContain('"result":"package-verified"')
  expect(await readFile(note, 'utf8')).toBe('# Browser export fixture\n')
})
