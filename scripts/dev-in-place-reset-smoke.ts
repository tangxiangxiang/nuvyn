// Real supervised Vite + isolated original-path reset. No developer data.
import assert from 'node:assert/strict'
import { fork, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DEV_STOP } from '../server/devSupervisorLifecycle.js'
import { ensureRepo } from '../server/history/repo.js'
import { MIGRATION_OWNER_RESET_PATH, MIGRATION_RESTORE_STATUS_PATH } from '../shared/instanceMigration.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = await mkdtemp(path.join(await realpath(process.env.NUVYN_SUPERVISOR_SMOKE_TMP ?? os.tmpdir()), 'nuvyn-reset-http-'))
const vault = path.join(root, 'vault')
const data = path.join(root, 'data')
const appRoot = path.join(root, 'html')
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
function start(): App {
  const child = fork(path.join(repo, 'scripts/dev-supervisor.ts'),
    [appRoot, '--config', path.join(repo, 'vite.config.ts'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: root, silent: true, execArgv: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href],
      env: { ...safeEnv, VAULT_DIR: vault, NUVYN_E2E_DB_PATH: path.join(data, 'nuvyn.db'), NUVYN_PUBLIC_ORIGIN: origin, NUVYN_SETUP_TOKEN: token } })
  let logs = ''
  for (const stream of [child.stdout!, child.stderr!]) stream.on('data', chunk => { logs = (logs + chunk).slice(-9000) })
  const exit = new Promise<number | null>(resolve => child.once('close', resolve))
  const record = { child, exit, logs: () => logs }
  children.push(record)
  return record
}
async function awaitState(app: ReturnType<typeof start>, check: () => Promise<boolean>) {
  for (let i = 0; i < 180; i++) {
    if (await check().catch(() => false)) return
    if (app.child.exitCode !== null) throw new Error(app.logs())
    await delay(150)
  }
  throw new Error(app.logs())
}
const req = (target: string, init?: RequestInit) => fetch(origin + target, { ...init, signal: AbortSignal.timeout(6000) })
const json = (value: object, headers: Record<string, string> = {}): RequestInit =>
  ({ method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) })
const auth = (response: Response) => response.headers.getSetCookie()[0]?.split(';')[0] ?? ''
async function stop(app: ReturnType<typeof start>) {
  if (app.child.connected) app.child.send(DEV_STOP)
  assert.equal(await app.exit, 0, app.logs())
}

try {
  await mkdir(appRoot)
  await writeFile(path.join(appRoot, 'index.html'), '<title>Nuvyn synthetic instance</title>')
  let app = start()
  await awaitState(app, async () => (await req('/api/health')).ok)
  const setup = await req('/api/auth/setup', json({ bootstrapToken: token, username: 'old-owner', password }))
  assert.equal(setup.status, 201, await setup.clone().text())
  const session = auth(setup)
  assert.ok(session)
  const doc = await req('/api/posts', json({ path: 'inbox/reset-fixture', title: 'Reset fixture' }, { Cookie: session }))
  assert.ok([200, 201].includes(doc.status), await doc.text())
  await stop(app)
  await ensureRepo(vault)
  const vaultIdentity = (await lstat(vault, { bigint: true })).ino
  const dataIdentity = (await lstat(data, { bigint: true })).ino
  const originalPair = await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8')
  app = start()
  await awaitState(app, async () => (await req('/api/health')).ok)
  assert.deepEqual(await (await req(MIGRATION_OWNER_RESET_PATH, { headers: { Cookie: session } })).json(),
    { available: true, mode: 'in-place' })
  const prepare = (ownerPassword: string, confirmation: string) =>
    req(MIGRATION_OWNER_RESET_PATH, json({ ownerPassword, confirmation }, { Cookie: session }))
  assert.equal((await prepare(password, 'reset')).status, 400)
  assert.equal((await prepare('wrong-password', 'RESET')).status, 401)
  const ready = await prepare(password, 'RESET')
  assert.equal(ready.status, 201, await ready.clone().text())
  const id = (await ready.json()).id as string
  const receipt = auth(ready)
  assert.ok(receipt && ready.headers.getSetCookie().every(value => value.includes('HttpOnly')))
  const activate = (cookie: string) => req(MIGRATION_OWNER_RESET_PATH, {
    ...json({}, { Cookie: cookie, 'X-Nuvyn-Reset-Id': id }), method: 'PUT',
  })
  assert.equal((await activate(session)).status, 409)
  const activated = await activate(session + '; ' + receipt)
  assert.equal(activated.status, 202, await activated.clone().text())
  await awaitState(app, async () => {
    const status = await req(MIGRATION_RESTORE_STATUS_PATH, { headers: { 'X-Nuvyn-Restore-Id': id } })
    return status.ok && (await status.json()).result === 'reset'
  })
  assert.equal((await lstat(vault, { bigint: true })).ino, vaultIdentity)
  assert.equal((await lstat(data, { bigint: true })).ino, dataIdentity)
  assert.notEqual(await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8'), originalPair)
  await assert.rejects(lstat(path.join(vault, 'inbox/reset-fixture.md')), { code: 'ENOENT' })
  assert.deepEqual(await (await req('/api/auth/status', { headers: { Cookie: receipt } })).json(),
    { setupRequired: true, authenticated: false, setupAuthorized: true })
  assert.equal((await req('/api/auth/setup', json({ bootstrapToken: token, username: 'wrong-bootstrap', password }))).status, 401)
  const installed = await req('/api/auth/setup', json({ bootstrapToken: '', username: 'fresh-owner', password }, { Cookie: receipt }))
  assert.equal(installed.status, 201, await installed.clone().text())
  assert.ok(installed.headers.getSetCookie().some(value => value.startsWith('nuvyn-in-place-reset-receipt=;')))
  await stop(app)
  console.log('DEV_IN_PLACE_RESET_HTTP ' + JSON.stringify({ platform: process.platform, pathsPreserved: true,
    reauthenticated: true, receiptRequired: true, restarted: true, createdOwner: true }))
} finally {
  for (const app of children) {
    if (app.child.connected) app.child.send(DEV_STOP)
    await app.exit
  }
  await rm(root, { recursive: true, force: true })
}
