// Real Vite lifecycle smoke. All storage, HTTP listeners and credentials are test fixtures.
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { DEV_RESET_COMMITTED, DEV_RESET_REJECTED, DEV_RESET_TEST_BARRIER, DEV_STOP, DEV_TEST_RESET } from '../server/devSupervisorLifecycle.js'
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
const doReset = process.argv.slice(2).includes('--reset-linux')
if (doReset) assert.ok(process.platform === 'linux' && !!process.getuid?.())
const fault = process.argv.slice(2).find(arg => arg.startsWith('--fault='))?.slice(8)
assert.ok(!fault || doReset && ['stopped', 'checkpoint', 'vault-installed', 'data-installed', 'committed'].includes(fault))
const profileRoot = doReset ? path.join(root, 'profile') : root
const vault = path.join(profileRoot, 'vault')
const data = path.join(profileRoot, 'data')
const control = path.join(profileRoot, 'control')
const appRoot = path.join(root, 'app')
const workspace = path.join(profileRoot, 'work')
const database = path.join(data, 'nuvyn.db')
const setupToken = randomUUID()
const rotatedToken = randomUUID()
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

function start(port: number, resetProfile = doReset, interrupt?: string, replay?: string) {
  assert.ok(!replay || !resetProfile)
  const targets = replay ? { vault: path.join(replay, 'vault'), data: path.join(replay, 'data'),
    work: path.join(replay, 'work') } : { vault, data, work: workspace }
  const origin = 'http://127.0.0.1:' + port
  const child = fork(entry, [appRoot, '--config', path.join(repo, 'vite.config.ts'), '--host', '127.0.0.1',
    '--port', String(port), '--strictPort'], {
    cwd: root, execArgv: ['--import', loader], silent: true,
    env: { ...fixtureEnv, VAULT_DIR: targets.vault, NUVYN_E2E_DB_PATH: path.join(targets.data, 'nuvyn.db'), NUVYN_MIGRATION_WORK_DIR: targets.work,
      NUVYN_SETUP_TOKEN: setupToken, NUVYN_PUBLIC_ORIGIN: origin,
      ...(resetProfile ? { NUVYN_DEV_RESET_ROOT: profileRoot, NUVYN_DEV_RESET_SETUP_TOKEN: rotatedToken,
        NUVYN_DEV_RESET_TEST_IPC: '1', NUVYN_DEV_RESET_TEST_AT: interrupt } : {}) },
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
  if (doReset) await mkdir(profileRoot, { mode: 0o700 })
  await Promise.all([vault, data, appRoot, workspace, ...(doReset ? [control] : [])].map(dir => mkdir(dir, { mode: 0o700 })))
  await writeFile(path.join(appRoot, 'index.html'), '<script type="module" src="/entry.ts"></script>')
  const module = path.join(appRoot, 'entry.ts')
  await writeFile(module, 'export const marker = "before"\n')
  const port = await freePort()
  let app = start(port, doReset, fault)
  await eventually(async () => (await app.request('/api/health').catch(() => null))?.ok === true, app.logs)
  const setup = await app.request('/api/auth/setup', { method: 'POST',
    headers: { Origin: app.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bootstrapToken: setupToken, username: 'supervisor-lab', password }) })
  assert.equal(setup.status, 201, await setup.clone().text())
  const cookie = setup.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const reset = await app.request(MIGRATION_OWNER_RESET_PATH, { headers: { Cookie: cookie } })
  assert.equal(reset.status, 200, await reset.clone().text())
  assert.deepEqual(await reset.json(), { available: false, code: 'reset-unsupported-storage' })
  const post = await app.request('/api/posts', { method: 'POST',
    headers: { Cookie: cookie, Origin: app.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'inbox/supervisor-fixture', title: 'Supervisor fixture' }) })
  assert.ok([200, 201].includes(post.status), await post.text())
  await assert.rejects(acquireInstanceWriterOwnership(vault, data), { code: 'HISTORY_VAULT_WRITER_ACTIVE' })
  assert.match(await (await app.request('/entry.ts')).text(), /before/)
  await writeFile(module, 'export const marker = "after"\n')
  await eventually(async () => (await (await app.request('/entry.ts')).text()).includes('"after"'), app.logs)

  const duplicate = start(await freePort())
  const failed = await duplicate.exited
  assert.equal(failed.code, 1, duplicate.logs())
  assert.match(duplicate.logs(), doReset ? /development-service-failed|Vault writer is active/ : /HISTORY_VAULT_WRITER_ACTIVE|Vault writer is active/)
  servers.delete(duplicate)

  if (doReset) {
    const git = (...args: string[]) => execFileSync('git', [
      '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args,
    ], { cwd: vault, env: fixtureEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init', '--template=')
    git('add', 'inbox/supervisor-fixture.md')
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
          VALUES (1,1,'standard',?,'aes-256-gcm',1,?,?,?,1,1)`).run(diaryId, wrap.nonce, wrap.wrappedDek, wrap.tag)
        db.prepare('INSERT INTO diary_days VALUES(?,?,?,1,1,1)').run(owner, '2026-11-03', oldCiphertext)
        db.exec(`INSERT INTO documents(id,path,title,created_at,updated_at) VALUES('known-missing','inbox/known-missing','Missing fixture',1,1);
          INSERT INTO ledger_settings(singleton_id,base_currency,timezone,created_at,updated_at) VALUES(1,'CNY','Asia/Shanghai',1,1);
          INSERT INTO ledger_accounts(id,name,type,nature,opening_balance_minor,opening_date,currency,created_at,updated_at)
            VALUES('fixture','Cash','cash','asset',12345,'2026-01-01','CNY',1,1);
          INSERT INTO board_materials(id,name,kind,content,created_at,updated_at) VALUES('fixture','Shape','svg','<svg/>',1,1);`)
      })()
    } finally { db.close(); master.fill(0); dek.fill(0) }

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

    await requestReset('synthetic-wrong-password', DEV_RESET_REJECTED)
    await assert.rejects(lstat(path.join(control, 'development-reset-intent.json')), { code: 'ENOENT' })
    assert.equal((await app.request('/api/posts/inbox/supervisor-fixture', { headers: { Cookie: cookie } })).status, 200)
    const oldGeneration = (await app.request('/api/auth/status', { headers: { Cookie: cookie } })).headers.get('X-Nuvyn-Instance-Generation')
    const completed = await requestReset(password, fault ? DEV_RESET_TEST_BARRIER : DEV_RESET_COMMITTED)
    if (fault) {
      assert.equal(completed.point, fault)
      assert.ok(app.child.kill('SIGKILL'))
      assert.equal((await app.exited).signal, 'SIGKILL')
      servers.delete(app)
      completed.id = JSON.parse(await readFile(path.join(control, 'development-reset-intent.json'), 'utf8')).id
      if (['vault-installed', 'data-installed', 'committed'].includes(fault)) {
        const bypass = start(await freePort(), false)
        assert.equal((await bypass.exited).code, 1, bypass.logs())
        assert.match(bypass.logs(), /cutover-recovery-required/)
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
        const archivedNote = path.join(workspace, completed.id!, 'checkpoint/vault/inbox/supervisor-fixture.md')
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
      }
      app = start(port, true)
    }
    assert.ok(completed.id)
    await eventually(async () => (await app.request('/api/health').catch(() => null))?.ok === true, app.logs)
    if (fault && fault !== 'committed') {
      assert.equal((await app.request('/api/posts/inbox/supervisor-fixture', { headers: { Cookie: cookie } })).status, 200)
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
      assert.notEqual(await readExistingNuvynVaultId(vault), oldHistory)
      await assert.rejects(lstat(attachment), { code: 'ENOENT' })
      const fresh = new Database(database, { readonly: true, fileMustExist: true })
      try {
        const state = await inspectStoragePairing(fresh, vault)
        assert.equal(state.state, 'paired')
        assert.notEqual(state.identity?.id, oldPair)
        for (const table of ['users', 'auth_sessions', 'documents', 'diary_days', 'ledger_accounts', 'board_materials']) {
          assert.equal(fresh.prepare('SELECT count(*) FROM ' + table).pluck().get(), 0)
        }
      } finally { fresh.close() }
      assert.notEqual((await readFile(path.join(data, '.nuvyn-master-key'), 'utf8')).trim(), Buffer.alloc(32, 37).toString('base64'))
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
          ['inbox/known-missing', 'inbox/supervisor-fixture'])
        await assert.rejects(lstat(path.join(archive, 'vault/inbox/known-missing.md')), { code: 'ENOENT' })
      } finally { checkpointDb.close() }

      if (!fault) {
        const copy = path.join(root, 'replay')
        await cp(archive, copy, { recursive: true, errorOnExist: true, force: false })
        await mkdir(path.join(copy, 'work'), { mode: 0o700 })
        const replay = start(await freePort(), false, undefined, copy)
        await eventually(async () => (await replay.request('/api/health').catch(() => null))?.ok === true, replay.logs)
        assert.equal((await replay.request('/api/posts/inbox/supervisor-fixture', { headers: { Cookie: cookie } })).status, 200)
        assert.equal(await readFile(path.join(copy, 'vault/attachments/images/fixture.bin'), 'utf8'), 'synthetic attachment')
        assert.deepEqual(await replay.stop(), { code: 0, signal: null }, replay.logs())
      }

      const setupAgain = (token: string) => app.request('/api/auth/setup', { method: 'POST',
        headers: { Origin: app.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ bootstrapToken: token, username: 'replacement-lab', password }) })
      assert.equal((await setupAgain(setupToken)).status, 401)
      const replacement = await setupAgain(rotatedToken)
      assert.equal(replacement.status, 201, await replacement.clone().text())
      assert.deepEqual(await app.stop(), { code: 0, signal: null }, app.logs())
      const afterRestart = start(port)
      await eventually(async () => (await afterRestart.request('/api/health').catch(() => null))?.ok === true, afterRestart.logs)
      assert.deepEqual(await afterRestart.stop(), { code: 0, signal: null }, afterRestart.logs())
      console.log('A2_DEV_RESET ' + JSON.stringify({ platform: process.platform, ownerReauthenticated: true,
        checkpointVerified: true, setupTokenRotated: true, restartedVite: true, oldSessionRejectedByReplacement: true,
        changedPairing: true, changedHistory: true, changedBrowserGeneration: true, noteDiaryLedgerBoardAttachment: true,
        committedRecovery: fault === 'committed', checkpointReplayVite: !fault }))
    }
  } else {
    assert.deepEqual(await app.stop(), { code: 0, signal: null }, app.logs())
    await assert.rejects(app.request('/api/health'))
    const lease = await acquireInstanceWriterOwnership(vault, data)
    assert.ok(await lease.release())
    const db = new Database(database, { readonly: true, fileMustExist: true })
    try {
      assert.equal(db.prepare('SELECT path FROM documents WHERE path=?').pluck().get('inbox/supervisor-fixture'),
        'inbox/supervisor-fixture')
    } finally { db.close() }

    const again = start(port)
    await eventually(async () => (await again.request('/api/health').catch(() => null))?.ok === true, again.logs)
    const kept = await again.request('/api/posts/inbox/supervisor-fixture', { headers: { Cookie: cookie } })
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
  await Promise.all([...servers].map(app => app.stop()))
  await rm(root, { recursive: true, force: true })
}
