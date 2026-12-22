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

async function start(label: string, layout: 'legacy' | 'managed', prepare?: (directory: string) => Promise<void>) {
  const directory = path.join(root, label)
  await mkdir(path.join(directory, 'src', 'content'), { recursive: true })
  for (const name of ['data', 'control', 'work']) await mkdir(path.join(directory, name), { mode: 0o700 })
  await symlink(path.join(repo, 'dist'), path.join(directory, 'dist'), 'dir')
  await prepare?.(directory)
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
  await expect(page).toHaveURL(origin + '/login', { timeout: 90_000 })
  if (checkPreviousOwner) {
    await signIn(page, 'previous-owner', oldPassword)
    await expect(page.getByRole('alert')).toBeVisible()
  }
  await signIn(page, sourceUsername, sourcePassword)
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible()
  await page.goto(origin + '/note')
  await expect(page.locator('.vault')).toBeVisible()
  const tree = await page.request.get(origin + '/api/tree')
  expect(tree.status()).toBe(200)
  expect(await tree.text()).toContain('migration-fixture')
}

for (const layout of ['managed', 'legacy'] as const) test(`Setup imports a real package into a fresh ${layout} production instance`, async ({ page }) => {
  const target = await start('blank-' + layout, layout)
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
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible()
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
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible()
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

for (const width of [1280, 430]) {
  test(`Cleanup applies only the reviewed batch at ${width}px`, async ({ page }) => {
    test.setTimeout(90000)
    page.setDefaultTimeout(10000)
    const { default: Database } = await import('better-sqlite3')
    const { randomUUID } = await import('node:crypto')
    const { ensureNuvynVaultId } = await import('../server/history/git')
    const target = await start('cleanup-' + width, 'legacy')
    await setup(target.origin, sourceUsername, sourcePassword)
    // Start empty for new-instance pairing, then provision the history identity required for cleanup.
    await ensureNuvynVaultId(path.join(target.directory, 'src/content'))
    const filename = path.join(target.directory, 'data/nuvyn.db')
    const db = new Database(filename, { fileMustExist: true })
    try {
      const add = db.prepare("INSERT INTO note_image_identity VALUES(?,?,?,'image/png',1,?,'1','2','3')")
      for (let i = 0; i < 52; i++) {
        const id = randomUUID()
        add.run('a'.repeat(64), 'attachments/images/' + id + '.png', id, 'b'.repeat(64))
        if (!i) add.run('c'.repeat(64), 'attachments/images/' + id + '.png', id, 'b'.repeat(64))
      }
    } finally { db.close() }
    await page.setViewportSize({ width, height: 900 })
    const theme = width === 430 ? 'dark' : 'light'
    await page.addInitScript(value => localStorage.setItem('nuvyn.theme', value), theme)
    await page.goto(target.origin)
    await signIn(page, sourceUsername, sourcePassword)
    await page.getByTestId('account-button').filter({ visible: true }).first().click()
    await page.getByTestId('account-settings').click()
    const settings = page.locator('.settings-modal')
    if (width === 430) await settings.locator('.settings-category-select').selectOption('maintenance')
    else await settings.getByRole('button', { name: /^(数据与维护|Data & maintenance|Data and maintenance)$/i }).click()
    await settings.getByRole('button', { name: /^(数据完整性|Data Integrity)$/i }).click()
    await settings.getByRole('region', { name: /^(实例完整性|Instance integrity)$/ }).getByRole('button', { name: /^(检查|Check)$/ }).click()
    await settings.getByRole('button', { name: /预览历史登记清理|Preview historical cleanup/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const group = settings.locator('.data-integrity')
    const available = group.locator('.n-checkbox:not(.n-checkbox--disabled)')
    await available.first().click()
    await expect(group).toContainText(/已选择 1 项|1 selected/)
    const pager = group.locator('.n-pagination-item--button')
    await pager.last().click()
    await expect(group.getByRole('checkbox')).toHaveCount(3)
    await expect(group.getByRole('checkbox').last()).toHaveClass(/n-checkbox--disabled/)
    await expect(group).toContainText(/已选择 1 项|1 selected/)
    await pager.first().click()
    await expect(available.first()).toHaveAttribute('aria-checked', 'true')
    await group.getByRole('button', { name: /选择此类|Select eligible items across/ }).click()
    await expect(group).toContainText(/已选择 51 项|51 selected/)
    await group.getByRole('button', { name: /清理问题数据|Clean up problem/ }).click()
    const form = page.locator('.cleanup-form')
    await form.getByRole('checkbox').nth(0).click()
    await form.getByRole('checkbox').nth(1).click()
    const inputs = form.locator('input[type=password]')
    await inputs.nth(0).fill(sourcePassword)
    await inputs.nth(1).fill(packagePassword)
    await inputs.nth(2).fill(packagePassword)
    const download = page.waitForEvent('download')
    await form.getByRole('button', { name: /下载加密备份|Download encrypted/ }).click()
    const saved = await (await download).path()
    const file = form.locator('input[type=file]')
    await file.setInputFiles({ name: 'wrong.nuvyn-repair', mimeType: 'application/octet-stream', buffer: Buffer.from('wrong') })
    await form.getByRole('checkbox').last().click()
    await form.getByRole('button', { name: /确认清理|Confirm cleanup/ }).click()
    await expect(form.getByRole('alert')).toContainText(/文件不匹配|original backup/)
    await file.setInputFiles(saved)
    await form.getByRole('checkbox').last().click()
    await form.getByRole('button', { name: /确认清理|Confirm cleanup/ }).click()
    const result = page.getByTestId('cleanup-result')
    await expect(result).toContainText(/已清理 51 项|Removed 51 records/, { timeout: 15000 })
    await expect(result).toContainText(/迁移仍受阻|remains blocked/)
    const verify = new Database(filename, { readonly: true })
    try { expect(verify.prepare('SELECT count(*) FROM note_image_identity').pluck().get()).toBe(2) }
    finally { verify.close() }
  })
}

for (const width of [1280, 430]) {
  test(`Unpaired legacy storage is enrolled only after saving and confirming a real backup at ${width}px`, async ({ page }) => {
    test.setTimeout(90000)
    const { default: Database } = await import('better-sqlite3')
    const { applyMigrations } = await import('../server/db')
    const target = await start('enroll-' + width, 'legacy', async directory => {
      const db = new Database(path.join(directory, 'data/nuvyn.db'))
      try {
        db.transaction(() => applyMigrations(db))()
        db.prepare("INSERT INTO documents(id,path,title,created_at,updated_at) VALUES ('legacy-note','inbox/gone','Missing',1,1)").run()
      } finally { db.close() }
    })
    await setup(target.origin, sourceUsername, sourcePassword)
    await page.setViewportSize({ width, height: 900 })
    const theme = width === 430 ? 'dark' : 'light'
    await page.addInitScript(value => {
      localStorage.setItem('nuvyn.theme', value)
      // Exercise the standard browser download fallback in Playwright.
      Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true })
    }, theme)
    await page.goto(target.origin)
    await signIn(page, sourceUsername, sourcePassword)
    await page.getByTestId('account-button').filter({ visible: true }).first().click()
    await page.getByTestId('account-settings').click()
    const settings = page.locator('.settings-modal')
    if (width === 430) await settings.locator('.settings-category-select').selectOption('maintenance')
    else await settings.getByRole('button', { name: /^(数据与维护|Data & maintenance|Data and maintenance)$/i }).click()
    await settings.getByRole('button', { name: /^(数据完整性|Data Integrity)$/i }).click()
    const status = page.getByTestId('storage-enrollment-status')
    await expect(status).toContainText(/尚未建立|Not established/)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await status.getByRole('button', { name: /建立配对|Establish pairing/ }).click()
    const dialog = page.locator('.enrollment-form')
    const downloadButton = dialog.getByRole('button', { name: /下载接管前备份|Download pre-enrollment backup/ })
    await expect(downloadButton).toBeDisabled()
    await dialog.getByRole('checkbox').nth(0).click()
    await dialog.getByRole('checkbox').nth(1).click()
    const passwords = dialog.locator('input[type=password]')
    await passwords.nth(0).fill(sourcePassword)
    await passwords.nth(1).fill(packagePassword)
    await passwords.nth(2).fill(packagePassword)
    const download = page.waitForEvent('download')
    await downloadButton.click()
    const backupFile = path.join(target.directory, 'nuvyn-pre-enrollment')
    await (await download).saveAs(backupFile)
    expect((await lstat(backupFile)).size).toBeGreaterThan(52)
    await expect(status).toContainText(/尚未建立|Not established/)
    const backupInput = dialog.locator('input[type=file]')
    // setInputFiles bypasses the native chooser filter, so also check it is absent.
    await expect(backupInput).not.toHaveAttribute('accept', /./)
    await backupInput.setInputFiles(backupFile)
    await expect(passwords.first()).toHaveValue('')
    await passwords.first().fill(sourcePassword)
    const enroll = dialog.getByRole('button', { name: /建立配对|Establish pairing/ })
    await expect(enroll).toBeDisabled()
    await dialog.getByRole('checkbox').nth(0).click()
    await dialog.getByRole('checkbox').nth(1).click()
    await dialog.getByRole('checkbox').nth(2).click()
    await enroll.click()
    await expect(status).toContainText(/所有者接管|Owner enrollment/, { timeout: 20000 })
    await expect(settings).toContainText(/inbox\/gone\.md/, { timeout: 20000 })
    const db = new Database(path.join(target.directory, 'data/nuvyn.db'), { readonly: true })
    try { expect(db.prepare("SELECT count(*) FROM documents WHERE id='legacy-note'").pluck().get()).toBe(1) }
    finally { db.close() }
  })
}
