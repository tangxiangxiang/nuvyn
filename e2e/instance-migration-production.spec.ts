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

test.describe('Ledger Import Workspace', () => {
  test.use({ locale: 'zh-CN' })
for (const width of [1440, 430]) {
  test(`Ledger import workspace verifies saved backup and applies real proposal at ${width}px`, async ({ page }) => {
    test.setTimeout(180_000)
    page.setDefaultTimeout(15_000)
    const { randomUUID } = await import('node:crypto')
    const target = await start('ledger-import-' + width, 'legacy')
    await setup(target.origin, sourceUsername, sourcePassword)
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(dark => {
      localStorage.setItem('nuvyn.theme', dark ? 'dark' : 'light')
      Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true })
    }, width === 430)
    await page.goto(target.origin)
    await signIn(page, sourceUsername, sourcePassword)
    await expect(page.getByTestId('account-button').filter({ visible: true }).first()).toBeVisible()
    const api = page.request
    const mutation = async (url: string, data: unknown) => {
      const response = await api.post(target.origin + url, { data, headers: { Origin: target.origin, 'Idempotency-Key': randomUUID() } })
      expect(response.status(), await response.text()).toBe(201)
      return await response.json()
    }
    await mutation('/api/ledger/settings', { baseCurrency: 'CNY', timezone: 'Asia/Shanghai' })
    const account = await mutation('/api/ledger/accounts', { name: 'Import test account', type: 'bank', nature: 'asset', currency: 'CNY', openingDate: '2020-01-01', openingBalanceMinor: 100000, note: '' })
    const categories = await (await api.get(target.origin + '/api/ledger/categories?kind=expense')).json()
    const destination = width === 430 ? await mutation('/api/ledger/categories', { kind: 'expense', name: 'Initial category' }) : null
    const rows = []
    for (let i = 0; i < (width === 1440 ? 26 : 1); i++) rows.push(await mutation('/api/ledger/transactions', {
      type: 'expense', amountMinor: 100 + i, accountId: account.id, categoryId: categories[0].id, occurredAt: Date.now() - 1000, payee: 'Before ' + i, note: '', location: '',
    }))
    // Mobile exercises import without leaving Home, including refresh of
    // the already-mounted budget snapshot after a confirmed category mapping.
    const workspacePath = width === 430 ? '/' : '/ledger'
    if (width === 430) {
      const budget = await api.put(target.origin + '/api/ledger/budgets', {
        data: { kind: 'default', amountMinor: 300000 }, headers: { Origin: target.origin },
      })
      expect(budget.ok(), await budget.text()).toBe(true)
    }
    const openExchange = async () => {
      await page.getByTestId('account-button').filter({ visible: true }).first().click()
      await expect(page.getByTestId('account-ledger-exchange')).toHaveCount(0)
      await page.getByTestId('account-settings').click()
      const settings = page.locator('.settings-modal')
      await expect(settings).toBeVisible()
      if (width === 430) await settings.locator('.settings-category-select').selectOption('ledger')
      else await settings.getByRole('button', { name: '账本', exact: true }).click()
      await settings.getByRole('button', { name: /导入导出|Import \/ Export/ }).click()
      await expect(settings).toBeVisible()
      await expect(page).toHaveURL(target.origin + workspacePath)
    }
    await page.goto(target.origin + workspacePath)
    if (width === 430) await expect(page.locator('.expenses-panel [data-category-id="' + categories[0].id + '"]')).toBeVisible()
    await openExchange()
    const workspace = page.getByTestId('ledger-import-workspace')
    await expect(workspace).toBeVisible()
    if (process.env.LEDGER_IMPORT_SCREENSHOTS) {
      await page.screenshot({ path: path.join(process.env.LEDGER_IMPORT_SCREENSHOTS, `exchange-${width}.png`) })
    }
    const exportEvent = page.waitForEvent('download')
    await workspace.getByTestId('ledger-import-export').click()
    const downloaded = await exportEvent
    const exportPath = path.join(target.directory, 'ledger-exchange.json')
    await downloaded.saveAs(exportPath)
    const baseline = JSON.parse(await readFile(exportPath, 'utf8'))
    expect(baseline.format).toBe('nuvyn-ledger-exchange')
    const proposal = { format: 'nuvyn-ledger-changeset', version: 1,
      baseline: { sourceLedgerId: baseline.state.sourceLedgerId, fingerprint: baseline.fingerprint },
      changes: [...rows.map((row, i) => ({ kind: 'transaction', id: row.id, expectedVersion: row.version, fields: { payee: 'Organized ' + i } })),
        ...(destination ? [{ kind: 'category', id: destination.id, expectedVersion: destination.version, name: 'Final category' }] : [])],
      categoryMappings: destination ? [{ fromCategoryId: categories[0].id, toCategoryId: destination.id }] : [] }
    const proposalFile = { name: 'changes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(proposal)) }
    // Invalid proposals must leave Preview disabled; a valid replacement enables it.
    const fileChooser = page.waitForEvent('filechooser')
    await workspace.locator('.drop').click()
    await (await fileChooser).setFiles({ name: 'empty.json', mimeType: 'application/json', buffer: Buffer.alloc(0) })
    await expect(workspace.getByTestId('ledger-import-error')).toContainText('非空 JSON')
    await expect(workspace.getByTestId('ledger-import-preview')).toBeDisabled()
    await workspace.getByTestId('ledger-import-file').setInputFiles(proposalFile)
    await expect(workspace.getByTestId('ledger-import-preview')).toBeEnabled()
    await workspace.getByTestId('ledger-import-preview').click()
    await expect(workspace.getByTestId('ledger-import-plan')).toBeVisible({ timeout: 45_000 })
    await expect(workspace.getByTestId('ledger-import-apply')).toBeDisabled()
    const readTransaction = async (id: string) => await (await api.get(target.origin + '/api/ledger/transactions/' + id)).json()
    expect(await readTransaction(rows[0].id)).toMatchObject({ payee: 'Before 0', amountMinor: 100, version: rows[0].version })
    if (width === 1440) {
      await expect(workspace.getByTestId('ledger-import-difference')).toHaveCount(25)
      const list = workspace.locator('[aria-label="完整差异列表"]')
      expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
      await list.hover()
      await page.mouse.wheel(0, 300)
      await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
      await workspace.getByRole('button', { name: '下一页' }).click()
      await expect(workspace.getByTestId('ledger-import-difference')).toHaveCount(1)
      await workspace.getByRole('textbox', { name: '搜索差异' }).fill('Organized 25')
      await expect(workspace.getByTestId('ledger-import-difference')).toHaveCount(1)
      await workspace.getByRole('textbox', { name: '搜索差异' }).clear()
    } else {
      const mapped = workspace.getByTestId('ledger-import-difference').filter({ hasText: 'Before 0' })
      await expect(mapped.locator('.new-value').filter({ hasText: 'Final category' })).toBeVisible()
      await workspace.getByRole('textbox', { name: '搜索差异' }).fill('Final category')
      await expect(mapped).toBeVisible()
      await workspace.getByRole('textbox', { name: '搜索差异' }).clear()
    }
    // Corrupt package must be rejected by the real server and cannot unlock Apply.
    async function verifyBackup(file: string | { name: string; mimeType: string; buffer: Buffer }) {
      await workspace.getByTestId('ledger-import-backup-file').setInputFiles(file)
      await workspace.getByLabel('备份验证账户密码', { exact: true }).fill(sourcePassword)
      await workspace.getByLabel('备份验证包密码', { exact: true }).fill(packagePassword)
      await workspace.getByRole('checkbox', { name: '我已安全保存这份完整实例备份' }).check()
      await workspace.getByTestId('ledger-import-verify-backup').click()
    }
    await verifyBackup({ name: 'invalid.nuvyn', mimeType: 'application/octet-stream', buffer: Buffer.alloc(120, 42) })
    await expect(workspace.getByTestId('ledger-import-error')).toContainText('备份验证失败', { timeout: 45_000 })
    await expect(workspace.getByTestId('ledger-import-apply')).toBeDisabled()
    // Actual complete instance export, downloaded independently, then uploaded.
    await workspace.getByText('尚无备份？创建备份', { exact: true }).click()
    await workspace.getByTestId('ledger-import-backup-create').click()
    await workspace.getByLabel('备份创建账户密码', { exact: true }).fill(sourcePassword, { timeout: 45_000 })
    await workspace.getByLabel('备份创建包密码', { exact: true }).fill(packagePassword)
    await workspace.getByRole('checkbox', { name: '已暂停其他外部写入程序' }).check()
    await workspace.getByRole('button', { name: '生成完整加密备份' }).click()
    await expect(workspace.getByTestId('ledger-import-backup-download')).toBeVisible({ timeout: 45_000 })
    const backupEvent = page.waitForEvent('download')
    await workspace.getByTestId('ledger-import-backup-download').click()
    const backupPath = path.join(target.directory, 'saved.nuvyn')
    await (await backupEvent).saveAs(backupPath)
    await verifyBackup(backupPath)
    await expect(workspace.getByTestId('ledger-import-proof')).toBeVisible({ timeout: 45_000 })
    await expect(workspace.getByTestId('ledger-import-apply')).toBeDisabled()
    // No horizontal document overflow on the 430px view.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    if (process.env.LEDGER_IMPORT_SCREENSHOTS) {
      await workspace.locator('.settings-section-header').scrollIntoViewIfNeeded()
      await page.screenshot({ path: path.join(process.env.LEDGER_IMPORT_SCREENSHOTS, `preview-${width}.png`) })
      await workspace.getByTestId('ledger-import-apply').scrollIntoViewIfNeeded()
      await page.screenshot({ path: path.join(process.env.LEDGER_IMPORT_SCREENSHOTS, `confirm-${width}.png`) })
    }
    await workspace.getByRole('checkbox', { name: '我已核对全部差异及财务对账，同意仅修改已确认的组织性字段。' }).check()
    if (width === 430) {
      // Inject a past asOf at the transport boundary so the actual server
      // rejects an expired confirmation without waiting fifteen minutes.
      await page.route('**/api/ledger/exchange-apply', async route => {
        const body = route.request().postDataJSON()
        body.asOf = new Date(Date.now() - 16 * 60_000).toISOString()
        const response = await route.fetch({ postData: body })
        expect(response.status()).toBe(409)
        expect(await response.json()).toMatchObject({ code: 'ledger-exchange-preview-expired' })
        await route.fulfill({ response })
      }, { times: 1 })
      await workspace.getByTestId('ledger-import-apply').click()
      await expect(workspace.getByTestId('ledger-import-state')).toContainText('预检需要更新', { timeout: 45_000 })
      expect(await readTransaction(rows[0].id)).toMatchObject({ payee: 'Before 0', version: rows[0].version })
      await workspace.getByText('差异预览', { exact: true }).click()
      await workspace.getByRole('button', { name: '重新预检' }).click()
      await expect(workspace.getByTestId('ledger-import-state')).toContainText('备份已验证', { timeout: 45_000 })
      await expect(workspace.getByTestId('ledger-import-apply')).toBeDisabled()
      await workspace.getByRole('checkbox', { name: '我已核对全部差异及财务对账，同意仅修改已确认的组织性字段。' }).check()
    }
    let originalKey = ''
    if (width === 1440) {
      // Commit through the real endpoint, then deliberately lose its response.
      // The browser must recover using exactly the same request key/body.
      await page.route('**/api/ledger/exchange-apply', async route => {
        originalKey = route.request().headers()['idempotency-key']!
        const response = await route.fetch()
        expect(response.status()).toBe(201)
        await route.abort('failed')
      }, { times: 1 })
    }
    await workspace.getByTestId('ledger-import-apply').click()
    if (width === 1440) {
      await expect(workspace.getByTestId('ledger-import-state')).toContainText('结果不确定', { timeout: 45_000 })
      const applied = await readTransaction(rows[0].id)
      expect(applied).toMatchObject({ payee: 'Organized 0', amountMinor: 100, version: rows[0].version + 1 })
      await page.reload()
      await openExchange()
      await expect(workspace.getByTestId('ledger-import-state')).toContainText('结果不确定')
      await workspace.getByTestId('ledger-import-file').setInputFiles(proposalFile)
      await workspace.getByRole('button', { name: '导入结果', exact: true }).press('Enter')
      await expect(workspace.getByTestId('ledger-import-replay')).toBeEnabled()
      const replayRequest = page.waitForRequest(r => r.url().endsWith('/api/ledger/exchange-apply'))
      await workspace.getByTestId('ledger-import-replay').click()
      expect((await replayRequest).headers()['idempotency-key']).toBe(originalKey)
    }
    await expect(workspace.getByTestId('ledger-import-receipt')).toContainText('导入已成功提交', { timeout: 45_000 })
    expect(await readTransaction(rows[0].id)).toMatchObject({ payee: 'Organized 0', amountMinor: 100, version: rows[0].version + 1 })
    const latest = await (await api.get(target.origin + '/api/ledger/exchange-export')).json()
    if (destination) {
      expect(await readTransaction(rows[0].id)).toMatchObject({ categoryId: destination.id })
      expect(latest.state.categories).toContainEqual(expect.objectContaining({ id: destination.id, name: 'Final category' }))
    }
    expect(latest.state.checks).toEqual(baseline.state.checks)
    expect(latest.state.accounts.map((a: { currentBalanceMinor: number }) => a.currentBalanceMinor)).toEqual(baseline.state.accounts.map((a: { currentBalanceMinor: number }) => a.currentBalanceMinor))
    // Neither original files, financial values nor passwords are persisted.
    expect(await page.evaluate(() => Object.keys(sessionStorage).some(key => key.includes('nuvyn.ledger.import-pending')))).toBe(false)
    if (width === 430) {
      await page.locator('.settings-modal .settings-header .settings-icon-btn').click()
      await expect(page.locator('.settings-modal')).toHaveCount(0)
      await expect(page).toHaveURL(target.origin + '/')
      const expenseCategory = page.locator('.expenses-panel [data-category-id="' + destination.id + '"]')
      await expect(expenseCategory).toContainText('Final category', { timeout: 5000 })
      await expect(page.locator('.expenses-panel [data-category-id="' + categories[0].id + '"]')).toHaveCount(0)
      await openExchange()
      const nextProposal = { ...proposal, categoryMappings: [], baseline: { fingerprint: latest.fingerprint, sourceLedgerId: latest.state.sourceLedgerId },
        changes: [{ kind: 'transaction', id: rows[0].id, expectedVersion: rows[0].version + 1, fields: { payee: 'Never write' } }] }
      const nextFile = { ...proposalFile, buffer: Buffer.from(JSON.stringify(nextProposal)) }
      await workspace.getByText('账本交换', { exact: true }).click()
      await workspace.getByTestId('ledger-import-file').setInputFiles(nextFile)
      await expect(workspace.getByTestId('ledger-import-receipt')).toHaveCount(0)
      await workspace.getByTestId('ledger-import-preview').click()
      await expect(workspace.getByTestId('ledger-import-plan')).toBeVisible({ timeout: 45_000 })
      await workspace.getByText('账本交换', { exact: true }).click()
      await workspace.getByRole('button', { name: '清空提案' }).click()
      expect(await readTransaction(rows[0].id)).toMatchObject({ payee: 'Organized 0', version: rows[0].version + 1 })
      await workspace.getByTestId('ledger-import-file').setInputFiles(nextFile)
      await workspace.getByTestId('ledger-import-preview').click()
      await expect(workspace.getByTestId('ledger-import-plan')).toBeVisible({ timeout: 45_000 })
      const external = await api.patch(target.origin + '/api/ledger/transactions/' + rows[0].id, {
        data: { expectedVersion: rows[0].version + 1, note: 'External edit' }, headers: { Origin: target.origin },
      })
      expect(external.status()).toBe(200)
      await workspace.getByRole('button', { name: '重新预检' }).click()
      await expect(workspace.getByTestId('ledger-import-state')).toContainText('基线已变化', { timeout: 45_000 })
      expect(await readTransaction(rows[0].id)).toMatchObject({ payee: 'Organized 0', note: 'External edit', version: rows[0].version + 2 })
    }
  })
}
})
