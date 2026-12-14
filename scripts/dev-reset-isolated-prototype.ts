// Lab only. No paths from argv, Nuvyn configuration, or a running instance.
// Run with: node --import tsx scripts/dev-reset-isolated-prototype.ts
import assert from 'node:assert/strict'
import { execFileSync, fork, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { applyMigrations } from '../server/db.js'
import { ensureNuvynVaultId, readExistingNuvynVaultId } from '../server/history/git.js'
import { cutoverPlan, PENDING_CUTOVER } from '../server/migration/cutoverGate.js'
import { installCutover, publishCutoverGuard } from '../server/migration/cutoverJournal.js'
import { recoverConfiguredCutover } from '../server/migration/cutoverRuntime.js'
import { checkDatabase, DB_NAME } from '../server/migration/database.js'
import { assertSameScan, copyNodes, copyOrHash, scan } from '../server/migration/inventory.js'
import { enrollStoragePairing, inspectStoragePairing } from '../server/migration/pairing.js'
import { prepareResetCandidate, verifyResetCandidate } from '../server/migration/resetCandidate.js'
import { acquireInstanceWriterOwnership, acquireVaultWriterOwnership } from '../server/vaultWriterOwnership.js'

const script = fileURLToPath(import.meta.url)
const prefix = 'nuvyn-dev-reset-lab-'
const signal = AbortSignal.timeout(120_000)
const roots = (base: string) => ({ vault: path.join(base, 'vault'), data: path.join(base, 'data') })
const planFor = (base: string) => cutoverPlan(path.join(base, 'control'), roots(base).vault, roots(base).data)
const note = 'inbox/lab.md'
const attachment = 'attachments/images/lab.bin'
const setupEnv = { NUVYN_SETUP_TOKEN: randomUUID() }
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(?:GIT_|NUVYN_|VAULT_DIR$|NODE_OPTIONS$)/i.test(key)))

async function seal(dir: string) {
  const before = await scan(dir, () => 'keep', signal)
  const result = await Promise.all(before.map(n => n.kind === 'file'
    ? copyOrHash(dir, n, signal) : { name: n.name, kind: n.kind }))
  assertSameScan(before, await scan(dir, () => 'keep', signal))
  return result
}

async function copy(source: string, target: string) {
  const before = await scan(source, () => 'keep', signal)
  await mkdir(target, { mode: 0o700 })
  await copyNodes(source, before, target, signal)
  assertSameScan(before, await scan(source, () => 'keep', signal))
  assert.deepEqual(await seal(target), await seal(source))
}

async function verify(base: string, expected: 'old' | 'fresh') {
  const { vault, data } = roots(base)
  const db = new Database(path.join(data, DB_NAME), { readonly: true, fileMustExist: true })
  try {
    const schema = checkDatabase(db)
    const pairing = await inspectStoragePairing(db, vault)
    assert.equal(pairing.state, 'paired')
    const history = await readExistingNuvynVaultId(vault)
    assert.ok(history)
    assert.equal(!!db.prepare("SELECT 1 FROM documents WHERE id='lab'").get(), expected === 'old')
    if (expected === 'old') {
      assert.equal(await readFile(path.join(vault, note), 'utf8'), '# Synthetic fixture\n')
      assert.equal(await readFile(path.join(vault, attachment), 'utf8'), 'synthetic bytes')
      assert.equal((await readFile(path.join(data, '.nuvyn-master-key'), 'utf8')).trim(), Buffer.alloc(32, 13).toString('base64'))
      assert.match(git(vault, 'show', 'HEAD:' + note), /Synthetic fixture/)
    } else {
      await assert.rejects(lstat(path.join(vault, note)), { code: 'ENOENT' })
    }
    return { schema, pairing: pairing.identity, history }
  } finally { db.close() }
}

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd, env: cleanEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function spawn(mode: string, root: string, name: string, token: string, ...args: string[]) {
  const c = fork(script, [mode, root, name, token, ...args], { execArgv: ['--import', 'tsx'], env: cleanEnv })
  const exit = new Promise<number | null>((resolve, reject) => {
    c.once('error', reject)
    c.once('exit', resolve)
  })
  const message = (expected: string) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { clean(); c.kill('SIGKILL'); reject(new Error('Child timed out: ' + expected)) }, 25_000)
    function clean() { clearTimeout(timer); c.off('message', receive); c.off('exit', early) }
    function early() { clean(); reject(new Error('Child exited before ' + expected)) }
    function receive(value: unknown) { if (value === expected) { clean(); resolve() } }
    c.on('message', receive)
    c.once('exit', early)
  })
  return { c, exit, message }
}

async function stopWriter(c: ChildProcess, exit: Promise<number | null>) {
  c.send('stop')
  const kill = setTimeout(() => c.kill('SIGKILL'), 15_000)
  try { assert.equal(await exit, 0) } finally { clearTimeout(kill) }
}

async function writer(base: string) {
  const { vault, data } = roots(base)
  const lease = await acquireInstanceWriterOwnership(vault, data)
  const db = new Database(path.join(data, DB_NAME), { fileMustExist: true })
  const watcher = watch(vault, () => {})
  const file = await open(path.join(vault, note), 'r')
  try {
    db.pragma('journal_mode = WAL')
    db.prepare("INSERT INTO documents(id,path,title,created_at,updated_at) VALUES('lab','inbox/lab','Synthetic',1,1)").run()
    await lstat(path.join(data, DB_NAME + '-wal'))
    process.send?.('holding-handles')
    assert.equal(await new Promise(resolve => process.once('message', resolve)), 'stop')
  } finally {
    watcher.close()
    await file.close()
    db.close()
    assert.ok(await lease.release())
    process.disconnect?.()
  }
}

async function child(mode: string, root: string, name: string, token: string, step?: string, sealValue?: string, setup?: string) {
  // Only accept IPC children and the fresh private fixture owned by this runner.
  assert.ok(process.send && /^case-\d+$/.test(name) && /^[a-f0-9-]{36}$/.test(token))
  assert.equal(path.dirname(root), await realpath(os.tmpdir()))
  assert.ok(path.basename(root).startsWith(prefix))
  assert.equal(root, await realpath(root))
  assert.equal(await readFile(path.join(root, 'fixture-token'), 'utf8'), token)
  const base = path.join(root, name)
  assert.equal(base, await realpath(base))
  if (mode === 'writer') return writer(base)

  const control = planFor(base).control
  const lease = await acquireVaultWriterOwnership(control)
  try {
    if (mode === 'recover') {
      assert.equal(await recoverConfiguredCutover(control, roots(base)), step)
      // This check must happen before opening the application database for writes.
      await verify(base, step === 'committed' ? 'fresh' : 'old')
    } else {
      assert.equal(mode, 'cutover')
      assert.ok(sealValue && setup)
      const plan = planFor(base)
      await installCutover(plan, signal,
        async () => { await verifyResetCandidate(roots(base), sealValue, { NUVYN_SETUP_TOKEN: setup }, signal) },
        async () => {}, async point => {
          if (point === step) {
            // The supervisor kills this real process before it can enter the
            // in-process catch/rollback handler.
            process.send?.('interrupt')
            await new Promise(() => {})
          }
        })
    }
  } finally { assert.ok(await lease.release()); process.disconnect?.() }
}

async function probeFilesystem(base: string) {
  const source = path.join(base, 'probe-record')
  const record = path.join(base, 'published-record')
  const fd = await open(source, 'wx', 0o600)
  try { await fd.writeFile('synthetic\n'); await fd.sync() } finally { await fd.close() }
  await link(source, record)
  await assert.rejects(link(source, record), { code: 'EEXIST' })
  assert.equal(await readFile(record, 'utf8'), 'synthetic\n')
  try {
    const directory = await open(base, 'r')
    try { await directory.sync() } finally { await directory.close() }
    return 'directory sync completed'
  } catch (error) {
    // Observation only; never treat a failed directory sync as durable.
    return 'directory sync unavailable (' + (error as NodeJS.ErrnoException).code + ')'
  }
}

async function run(probeOnly: boolean) {
  // Unlike a real deployment, this runner controls all writers and all paths.
  assert.ok(!Object.keys(process.env).some(k => /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|TEMPLATE_DIR)$/i.test(k)))
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)))
  const token = randomUUID()
  try {
    await writeFile(path.join(root, 'fixture-token'), token, { mode: 0o600, flag: 'wx' })
    const linuxCutover = !probeOnly && process.platform === 'linux' && !!process.getuid?.()
    const steps = linuxCutover
      ? ['journal', 'vault-backup-renamed', 'vault-incoming-renamed', 'data-backup-renamed', 'data-incoming-renamed', 'committed']
      : ['filesystem-probe-only']
    for (const [i, step] of steps.entries()) {
      const name = 'case-' + i
      const base = path.join(root, name)
      const { vault, data } = roots(base)
      await mkdir(path.join(vault, 'inbox'), { mode: 0o700, recursive: true })
      await mkdir(path.join(vault, 'attachments/images'), { mode: 0o700, recursive: true })
      await mkdir(data, { mode: 0o700 })
      await writeFile(path.join(vault, note), '# Synthetic fixture\n')
      await writeFile(path.join(vault, attachment), 'synthetic bytes')
      await writeFile(path.join(data, '.nuvyn-master-key'), Buffer.alloc(32, 13).toString('base64') + '\n', { mode: 0o600 })
      git(vault, 'init')
      git(vault, 'add', '--', note)
      git(vault, 'commit', '-m', 'Synthetic fixture')
      await ensureNuvynVaultId(vault)
      const lease = await acquireInstanceWriterOwnership(vault, data)
      const db = new Database(path.join(data, DB_NAME))
      try { applyMigrations(db); await enrollStoragePairing(db, vault, data, 'new-instance') }
      finally { db.close(); assert.ok(await lease.release()) }

      const writer = spawn('writer', root, name, token)
      try {
        await writer.message('holding-handles')
        await assert.rejects(acquireInstanceWriterOwnership(vault, data))
        await stopWriter(writer.c, writer.exit)
      } finally {
        if (writer.c.exitCode === null && writer.c.signalCode === null) {
          writer.c.kill('SIGKILL')
          await writer.exit
        }
      }
      const before = await verify(base, 'old')
      const checkpoint = path.join(base, 'checkpoint')
      await mkdir(checkpoint, { mode: 0o700 })
      for (const key of ['vault', 'data'] as const) await copy(roots(base)[key], roots(checkpoint)[key])
      assert.deepEqual(await verify(checkpoint, 'old'), before)

      if (!linuxCutover) {
        // Do not bypass the Linux engine gate; validate primitives separately.
        for (const key of ['vault', 'data'] as const) {
          const target = roots(base)[key]
          const moved = target + '-probe'
          await rename(target, moved)
          await rename(moved, target)
        }
        assert.deepEqual(await verify(base, 'old'), before)
        const directorySync = await probeFilesystem(base)
        console.log(process.platform + ': writer shutdown, verified checkpoint, rename and create-only hard link passed; '
          + directorySync + '; cutover not run')
        continue
      }
      const plan = planFor(base)
      const work = path.join(base, 'candidate')
      for (const dir of [work, plan.control, plan.vault.slot, plan.data.slot]) await mkdir(dir, { mode: 0o700 })
      const fresh = await prepareResetCandidate(work, roots(base), setupEnv, signal)
      assert.notDeepEqual(fresh.pairing, before.pairing)
      assert.notEqual(fresh.historyId, before.history)
      for (const [key, slot] of [['vault', plan.vault], ['data', plan.data]] as const) {
        await copy(fresh[key], path.join(slot.slot, 'incoming'))
        await publishCutoverGuard(slot.slot, PENDING_CUTOVER)
      }
      const cutover = spawn('cutover', root, name, token, step, fresh.seal, setupEnv.NUVYN_SETUP_TOKEN)
      await cutover.message('interrupt')
      assert.ok(cutover.c.kill('SIGKILL'))
      await cutover.exit
      await assert.rejects(acquireInstanceWriterOwnership(vault, data), { code: 'cutover-recovery-required' })
      const outcome = step === 'committed' ? 'committed' : 'rolled-back'
      const restarted = spawn('recover', root, name, token, outcome)
      const timeout = setTimeout(() => restarted.c.kill('SIGKILL'), 25_000)
      try { assert.equal(await restarted.exit, 0) } finally { clearTimeout(timeout) }
      const served = await verify(base, step === 'committed' ? 'fresh' : 'old')
      assert.deepEqual(await verify(checkpoint, 'old'), before)
      if (step === 'committed') {
        assert.deepEqual(served.pairing, fresh.pairing)
        assert.equal(served.history, fresh.historyId)
        for (const [key, slot] of [['vault', plan.vault], ['data', plan.data]] as const) {
          assert.deepEqual(await seal(path.join(slot.slot, 'previous')), await seal(roots(checkpoint)[key]))
        }
      } else assert.deepEqual(served, before)
      console.log(step + ': ' + outcome + '; checkpoint independently verified')
    }
  } finally { await rm(root, { recursive: true, force: true }) }
}

const [mode, root, name, token, point, sealValue, setup] = process.argv.slice(2)
if (mode === '--filesystem-probe' && !root) await run(true)
else if (!mode) await run(false)
else await child(mode, root!, name!, token!, point, sealValue, setup)
