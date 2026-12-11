import { expect, test, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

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
  await page.getByRole('checkbox', { name: /暂停 SMB|paused external writers/ }).check()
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
  await page.getByRole('button', { name: /^(确认导入|Confirm import)$/ }).click()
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
  await page.getByRole('button', { name: /^(实例迁移|Instance migration)$/ }).click()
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
