// Isolated, cross-platform test of the actual Vite HTTP adapter and CLI validator.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { setTimeout } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { DEFAULT_MIGRATION_WORKSPACE } from '../server/migration/onlineWorkspace.ts'
import { verifyPackage, withVerifiedCandidate } from '../server/migration/package.ts'

const useDefault = process.argv.includes('--default-workspace')
const root = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-vite-export-'))
let app
let logs = ''
try {
  const vault = path.join(root, 'vault')
  const data = path.join(root, 'data')
  const work = path.join(root, useDefault ? DEFAULT_MIGRATION_WORKSPACE : 'work') // Absent for both cases.
  const dbFile = path.join(data, 'nuvyn.db')
  const note = path.join(vault, 'inbox', 'migration-fixture.md')
  const noteText = '# Synthetic ledger references\n'
  await mkdir(vault)
  await mkdir(data)
  const git = (...args) => execFileSync('git', ['-C', vault, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=.git/empty-hooks', ...args], { stdio: 'pipe', encoding: 'utf8' }).trim()
  function seedGit() {
    git('init', '--template=')
    git('add', 'inbox/migration-fixture.md')
    git('commit', '-m', 'synthetic business history')
    return git('rev-parse', 'HEAD')
  }
  const server = createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  const origin = `http://127.0.0.1:${port}`
  const env = { ...process.env, NUVYN_STORAGE_LAYOUT: 'legacy', VAULT_DIR: vault, NUVYN_E2E_DB_PATH: dbFile,
    NUVYN_PUBLIC_ORIGIN: origin, NUVYN_MASTER_KEY: 'e1'.repeat(32), NUVYN_SETUP_TOKEN: 'synthetic-vite-export-bootstrap-4567' }
  delete env.NUVYN_MIGRATION_RESTORE_CONTROL_DIR
  delete env.NUVYN_MIGRATION_WORK_DIR
  if (!useDefault) env.NUVYN_MIGRATION_WORK_DIR = work
  app = spawn(process.execPath, ['node_modules/vite/bin/vite.js', root, '--config', path.resolve('vite.config.ts'),
    '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [app.stdout, app.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-12_000) })
  let started = false
  for (let attempt = 0; attempt < 120; attempt++) {
    if (app.exitCode !== null) break
    const reply = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1000) }).catch(() => null)
    if (reply?.ok) { started = true; break }
    await setTimeout(250)
  }
  assert.ok(started, 'Vite fixture did not start')
  await writeFile(note, noteText)
  const head = seedGit()
  const post = (pathname, body, headers) => fetch(origin + pathname, {
    method: 'POST', body: JSON.stringify(body), headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
  })
  const ownerPassword = 'synthetic-vite-export-owner-password'
  const packagePassword = 'synthetic-vite-export-package-password'
  const setup = await post('/api/auth/setup', { bootstrapToken: 'synthetic-vite-export-bootstrap-4567', username: 'vite-owner', password: ownerPassword })
  assert.equal(setup.status, 201)
  const cookie = setup.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const source = new Database(dbFile)
  try {
    source.exec(`
      INSERT INTO documents(id,path,title,created_at,updated_at) VALUES('doc','inbox/migration-fixture','Fixture',1,1)
        ON CONFLICT(path) DO UPDATE SET title=excluded.title;
      INSERT INTO ledger_settings(singleton_id,base_currency,timezone,created_at,updated_at) VALUES(1,'CNY','Asia/Shanghai',1,1);
      INSERT INTO ledger_accounts(id,name,type,nature,opening_balance_minor,opening_date,currency,created_at,updated_at)
        VALUES('account','Cash','cash','asset',9100,'2026-07-01','CNY',1,1);
      INSERT INTO ledger_categories(id,kind,name,normalized_name,created_at,updated_at) VALUES('meal','expense','Meal','meal',1,1);
      INSERT INTO ledger_transactions(id,type,amount_minor,account_id,category_id,occurred_at,payee,version,created_at,updated_at)
        VALUES('tx','expense',12345,'account','meal',1,'fixture meal',1,1,1);
      INSERT INTO board_materials(id,name,kind,content,created_at,updated_at) VALUES('m','Symbol','svg','<svg/>',1,1);
    `)
  } finally { source.close() }
  const current = '/api/migration/exports'
  const prepare = () => post(current, { ownerPassword, packagePassword, externalWritersPaused: true },
    { Cookie: cookie, 'X-Nuvyn-Export-Mode': 'prepare' })
  const capability = () => fetch(origin + current, { headers: { Cookie: cookie } }).then(response => response.json())
  if (useDefault) assert.ok((await lstat(work)).isDirectory())
  else {
    assert.deepEqual(await capability(), { enabled: false, stage: 'idle', problem: 'migration-workspace-unavailable' })
    const missing = await prepare()
    assert.equal(missing.status, 503)
    const diagnostic = await missing.json()
    assert.equal(diagnostic.code, 'migration-workspace-unavailable')
    assert.ok(diagnostic.jobId)
    assert.match(logs, /"stage":"preparing".*"systemCode":"ENOENT"/)
    assert.equal(await readFile(note, 'utf8'), noteText)
    assert.equal(git('rev-parse', 'HEAD'), head)
    await mkdir(work, { mode: 0o700 })
  }

  assert.deepEqual(await capability(), { enabled: true, stage: 'idle' })
  const verified = await prepare()
  assert.equal(verified.status, 200, await verified.clone().text())
  const prepared = await verified.json()
  const download = await fetch(origin + current, { headers: { Cookie: cookie, 'X-Nuvyn-Export-Id': prepared.jobId } })
  assert.equal(download.status, 200)
  assert.equal(download.headers.get('content-type'), 'application/octet-stream')
  const bytes = Buffer.from(await download.arrayBuffer())
  assert.ok(bytes.length > 52)
  assert.equal(bytes.length, prepared.bytes)
  assert.equal(Number(download.headers.get('content-length')), bytes.length)
  const output = path.join(root, 'fixture.nuvyn')
  await writeFile(output, bytes, { mode: 0o600, flag: 'wx' })
  const signal = AbortSignal.timeout(60_000)
  const key = Buffer.from(packagePassword)
  try {
    const manifest = await verifyPackage(output, work, key, signal)
    assert.equal(manifest.version, 3)
    const marker = JSON.parse(await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8'))
    assert.deepEqual(manifest.pairing, marker)
    assert.equal(marker.origin, 'new-instance')
    assert.ok(manifest.entries.some(entry => entry.name === 'vault/.git/HEAD'))
    await withVerifiedCandidate(output, work, key, signal, async (candidate) => {
      assert.equal(await readFile(path.join(candidate, 'vault/inbox/migration-fixture.md'), 'utf8'), noteText)
      const copy = new Database(path.join(candidate, 'data', 'nuvyn.db'), { readonly: true, fileMustExist: true })
      try {
        assert.equal(copy.prepare("SELECT amount_minor FROM ledger_transactions WHERE id='tx'").pluck().get(), 12345)
        assert.equal(copy.prepare("SELECT name FROM board_materials WHERE id='m'").pluck().get(), 'Symbol')
        assert.equal(copy.prepare('SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL').pluck().get(), 0)
      } finally { copy.close() }
    })
  } finally { key.fill(0) }
  await assert.rejects(lstat(path.join(work, 'nuvyn-online-export-v1', 'active-job')), { code: 'ENOENT' })
  console.log(`Vite ${process.platform} (${useDefault ? 'zero configuration' : 'explicit override after ENOENT'}): verified ${bytes.length} exported bytes (Note, Git, Ledger and Board)`)
} catch (error) {
  // The subprocess is a fully synthetic fixture; never point at a real instance.
  console.error(logs)
  throw error
} finally {
  if (app && app.exitCode === null && app.signalCode === null) {
    await new Promise(resolve => { app.once('exit', resolve); app.kill('SIGTERM') })
  }
  await rm(root, { recursive: true, force: true })
}
