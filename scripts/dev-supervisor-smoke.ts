// Real Vite lifecycle smoke. All storage, HTTP listeners and credentials are test fixtures.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { DEV_STOP } from '../server/devSupervisorLifecycle.js'
import { MIGRATION_OWNER_RESET_PATH } from '../shared/instanceMigration.js'
import { acquireInstanceWriterOwnership } from '../server/vaultWriterOwnership.js'
import { resetControlPath } from '../server/instanceReset/paths.js'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageConfig = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8'))
assert.equal(packageConfig.scripts.dev, 'node --import tsx scripts/dev-supervisor.ts')
const entry = path.join(repo, 'scripts/dev-supervisor.ts')
const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
const root = await realpath(await mkdtemp(path.join(process.env.NUVYN_SUPERVISOR_SMOKE_TMP ?? os.tmpdir(), 'nuvyn-supervisor-smoke-')))
const vault = path.join(root, 'vault')
const data = path.join(root, 'data')
const appRoot = path.join(root, 'app')
const workspace = path.join(root, 'work')
const database = path.join(data, 'nuvyn.db')
const setupToken = randomUUID()
const password = 'synthetic-dev-supervisor-owner'
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:NUVYN_|GIT_|VAULT_DIR$|NODE_OPTIONS$)/i.test(name)))
const servers = new Set<ReturnType<typeof start>>()

async function freePort(): Promise<number> {
  const reservation = createServer()
  await new Promise<void>((resolve, reject) => reservation.once('error', reject).listen(0, '127.0.0.1', resolve))
  const address = reservation.address()
  assert.ok(address && typeof address !== 'string')
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()))
  return address.port
}

function start(port: number) {
  const origin = 'http://127.0.0.1:' + port
  const child = fork(entry, [appRoot, '--config', path.join(repo, 'vite.config.ts'), '--host', '127.0.0.1',
    '--port', String(port), '--strictPort'], {
    cwd: root, execArgv: ['--import', loader], silent: true,
    env: { ...fixtureEnv, VAULT_DIR: vault, NUVYN_E2E_DB_PATH: database,
      NUVYN_MIGRATION_WORK_DIR: workspace, NUVYN_SETUP_TOKEN: setupToken, NUVYN_PUBLIC_ORIGIN: origin },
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
  await Promise.all([vault, data, workspace, appRoot].map(dir => mkdir(dir, { mode: 0o700 })))
  const module = path.join(appRoot, 'entry.ts')
  await writeFile(path.join(appRoot, 'index.html'), '<script type="module" src="/entry.ts"></script>')
  await writeFile(module, 'export const marker = "before"\n')
  const port = await freePort()
  const app = start(port)
  await eventually(async () => (await app.request('/api/health').catch(() => null))?.ok === true, app.logs)
  const setup = await app.request('/api/auth/setup', { method: 'POST',
    headers: { Origin: app.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bootstrapToken: setupToken, username: 'supervisor-lab', password }) })
  assert.equal(setup.status, 201, await setup.clone().text())
  const cookie = setup.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const reset = await app.request(MIGRATION_OWNER_RESET_PATH, { headers: { Cookie: cookie } })
  assert.equal(reset.status, 200, await reset.clone().text())
  assert.deepEqual(await reset.json(), { available: true, mode: 'in-place' })
  const post = await app.request('/api/posts', { method: 'POST',
    headers: { Cookie: cookie, Origin: app.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'literature/supervisor-fixture', title: 'Supervisor fixture' }) })
  assert.ok([200, 201].includes(post.status), await post.text())
  await assert.rejects(acquireInstanceWriterOwnership(vault, data), { code: 'HISTORY_VAULT_WRITER_ACTIVE' })
  assert.match(await (await app.request('/entry.ts')).text(), /before/)
  await writeFile(module, 'export const marker = "after"\n')
  await eventually(async () => (await (await app.request('/entry.ts')).text()).includes('"after"'), app.logs)

  const duplicate = start(await freePort())
  const failed = await duplicate.exited
  assert.equal(failed.code, 1, duplicate.logs())
  assert.match(duplicate.logs(), /HISTORY_VAULT_WRITER_ACTIVE|Vault writer is active/)
  servers.delete(duplicate)

  assert.deepEqual(await app.stop(), { code: 0, signal: null }, app.logs())
  await assert.rejects(app.request('/api/health'))
  const lease = await acquireInstanceWriterOwnership(vault, data)
  assert.ok(await lease.release())
  const db = new Database(database, { readonly: true, fileMustExist: true })
  try {
    assert.equal(db.prepare('SELECT path FROM documents WHERE path=?').pluck().get('literature/supervisor-fixture'),
      'literature/supervisor-fixture')
  } finally { db.close() }

  // A failed preparation can leave reset control without durable authorization.
  // It must not block ordinary boot or be silently repaired/rewritten by boot.
  const unusedControl = resetControlPath(data)
  await mkdir(unusedControl, { mode: 0o755 })
  const again = start(port)
  await eventually(async () => (await again.request('/api/health').catch(() => null))?.ok === true, again.logs)
  const kept = await again.request('/api/posts/literature/supervisor-fixture', { headers: { Cookie: cookie } })
  assert.equal(kept.status, 200, await kept.text())
  assert.deepEqual(await readdir(unusedControl), [])
  assert.deepEqual(await again.stop(process.platform !== 'win32'), { code: 0, signal: null }, again.logs())
  console.log('A2_DEV_LIFECYCLE ' + JSON.stringify({ platform: process.platform, gracefulIpc: true,
    posixSigint: process.platform !== 'win32', watcherInvalidatedModule: true, repeatStart: true,
    duplicateWriterRejected: true, persistedNote: true, unusedResetControlIgnored: true, resetMode: 'in-place' }))
} catch (error) {
  for (const app of servers) console.error(app.logs())
  throw error
} finally {
  clearTimeout(timer)
  await Promise.all([...servers].map(app => app.stop()))
  await rm(root, { recursive: true, force: true })
}
