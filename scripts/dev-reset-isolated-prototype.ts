// Lab only. No paths from argv, Nuvyn configuration, or a running instance.
// Run with: node --import tsx scripts/dev-reset-isolated-prototype.ts
import assert from 'node:assert/strict'
import { execFileSync, fork, spawn as spawnProcess, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { createServer } from 'vite'
import { captureDurableDirectoryIdentity } from '../server/durableDirectoryIdentity.js'
import { applyMigrations } from '../server/db.js'
import { ensureNuvynVaultId, readExistingNuvynVaultId } from '../server/history/git.js'
import { cutoverPlan, PENDING_CUTOVER } from '../server/migration/cutoverGate.js'
import { installCutover, publishCutoverGuard } from '../server/migration/cutoverJournal.js'
import { recoverConfiguredCutover } from '../server/migration/cutoverRuntime.js'
import { checkDatabase, DB_NAME } from '../server/migration/database.js'
import { assertSameScan, copyNodes, copyOrHash, portableKey, scan, separateRoots } from '../server/migration/inventory.js'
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
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.git/no-fixture-hooks', ...args], { cwd, env: cleanEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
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
  let vite: Awaited<ReturnType<typeof createServer>> | undefined
  const files: Awaited<ReturnType<typeof open>>[] = []
  try {
    // Real Vite watcher and child lifecycle, with no HTTP listener, app
    // plugin, project config, .env, or access to a user's storage.
    vite = await createServer({
      root: vault, configFile: false, envFile: false, logLevel: 'silent',
      cacheDir: path.join(base, 'vite-cache'), server: { middlewareMode: true, ws: false },
      appType: 'custom',
    })
    const verifyWatch = () => Object.entries(vite!.watcher.getWatched()).some(([dir, entries]) =>
      path.resolve(dir) === path.dirname(path.join(vault, note)) && entries.includes(path.basename(note)))
    vite.watcher.add(path.join(vault, note))
    for (let attempt = 0; !verifyWatch() && attempt < 120; attempt++) await delay(25)
    assert.ok(verifyWatch(), 'Vite did not register the synthetic Note in its watcher')
    for (const file of [note, '.git/index']) files.push(await open(path.join(vault, file), 'r'))
    assert.equal(git(vault, 'rev-parse', '--is-inside-work-tree').trim(), 'true')
    db.pragma('journal_mode = WAL')
    db.prepare("INSERT INTO documents(id,path,title,created_at,updated_at) VALUES('lab','inbox/lab','Synthetic',1,1)").run()
    await lstat(path.join(data, DB_NAME + '-wal'))
    process.send?.('holding-handles')
    assert.equal(await new Promise(resolve => process.once('message', resolve)), 'stop')
  } finally {
    try { await vite?.close() }
    finally {
      try {
        const results = await Promise.allSettled(files.map(file => file.close()))
        db.close()
        for (const result of results) if (result.status === 'rejected') throw result.reason
      } finally { assert.ok(await lease.release()); process.disconnect?.() }
    }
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

async function windowsAccessProbe(base: string, source: string) {
  const env = { ...cleanEnv, NUVYN_LAB_DIRECTORY: path.join(base, 'checkpoint'), NUVYN_LAB_FILE: source }
  // Windows PowerShell cannot load the runner's mismatched Security
  // module. Read the same real ACL via .NET Framework, not an estimate.
  const script = `$ErrorActionPreference = 'Stop'
    $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
    $sections = [Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
    $acl = [IO.Directory]::GetAccessControl($env:NUVYN_LAB_DIRECTORY, $sections)
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    $trust = @($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544')
    $other = @($rules | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trust })
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($env:NUVYN_LAB_DIRECTORY))
    $evidence = @{ filesystem = $drive.DriveFormat; aclProtected = $acl.AreAccessRulesProtected;
      allowRulesOutsideOwnerSystemAdmins = $other.Count;
      currentPrincipalOwnsDirectory = ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $identity.User.Value) }
    $hold = [IO.File]::Open($env:NUVYN_LAB_FILE, 'Open', 'ReadWrite', 'None')
    try { [Console]::WriteLine(($evidence | ConvertTo-Json -Compress)); [void][Console]::ReadLine() }
    finally { $hold.Dispose() }`
  const proc = spawnProcess('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], signal: AbortSignal.timeout(20_000) })
  const exited = new Promise<number | null>((resolve, reject) => {
    proc.once('error', reject); proc.once('close', resolve)
  })
  // Install the completion handler immediately so a launch error cannot become unhandled.
  void exited.catch(() => {})
  let buffer = ''
  let observation: unknown
  try {
    observation = await Promise.race([
      exited.then(() => { throw new Error('Windows ACL/exclusive-handle probe exited before reporting evidence') }),
      new Promise<unknown>((resolve, reject) => {
        proc.stdout.setEncoding('utf8').on('data', chunk => {
          buffer += chunk
          if (buffer.includes('\n')) {
            try { resolve(JSON.parse(buffer.split('\n')[0]!)) } catch (error) { reject(error) }
          }
        })
      }),
    ])
    await assert.rejects(rename(source, source + '-occupied'), { code: /^(EPERM|EACCES|EBUSY)$/ })
    assert.ok((await lstat(source)).isFile())
  } finally {
    if (!proc.stdin.destroyed) proc.stdin.end('\n')
    await exited
  }
  assert.equal(await exited, 0)
  await rename(source, source + '-released')
  await rename(source + '-released', source)
  return { windowsAclObservation: observation, exclusiveHandleBlocksRename: true }
}

async function probeFilesystem(base: string) {
  for (const key of ['vault', 'data'] as const) {
    const dir = roots(base)[key]
    const moved = dir + '-probe'
    const identity = await captureDurableDirectoryIdentity(dir)
    await rename(dir, moved)
    assert.deepEqual(await captureDurableDirectoryIdentity(moved), identity)
    await rename(moved, dir)
    assert.deepEqual(await captureDurableDirectoryIdentity(dir), identity)
  }
  const source = path.join(base, 'probe-record')
  const record = path.join(base, 'published-record')
  const fd = await open(source, 'wx', 0o600)
  try { await fd.writeFile('synthetic\n'); await fd.sync() } finally { await fd.close() }
  const windows = process.platform === 'win32'
  const acl = windows ? await windowsAccessProbe(base, source) : undefined
  await link(source, record)
  await assert.rejects(link(source, record), { code: 'EEXIST' })
  assert.equal(await readFile(record, 'utf8'), 'synthetic\n')
  assert.equal((await lstat(source)).ino, (await lstat(record)).ino)

  const occupied = path.join(base, 'occupied-directory')
  const from = path.join(base, 'incoming-directory')
  await mkdir(occupied); await mkdir(from)
  await writeFile(path.join(occupied, 'occupant'), 'do not replace')
  await assert.rejects(rename(from, occupied), { code: /^(EEXIST|ENOTEMPTY|EPERM|EACCES)$/ })
  assert.equal(await readFile(path.join(occupied, 'occupant'), 'utf8'), 'do not replace')
  assert.ok((await lstat(from)).isDirectory())
  assert.throws(() => separateRoots(base, path.join(base, 'checkpoint')))

  const links = path.join(base, 'path-probe')
  await mkdir(links)
  const escape = path.join(links, 'escape')
  await symlink(occupied, escape, windows ? 'junction' : 'dir')
  assert.ok((await lstat(escape)).isSymbolicLink())
  await assert.rejects(scan(links, () => 'keep', signal), { code: 'unsupported-file-type' })
  await rm(escape, { force: true })
  const caseSource = path.join(links, 'Case')
  await writeFile(caseSource, 'first', { flag: 'wx' })
  const caseOther = path.join(links, 'case')
  let caseSensitive = true
  try { await writeFile(caseOther, 'second', { flag: 'wx' }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    caseSensitive = false
  }
  if (caseSensitive) await assert.rejects(scan(links, () => 'keep', signal), { code: 'duplicate-path-or-entry-limit' })
  else {
    const [first, alias] = await Promise.all([caseSource, caseOther].map(file => lstat(file, { bigint: true })))
    assert.equal(first.ino, alias.ino)
    assert.equal(first.dev, alias.dev)
    assert.equal(portableKey(await realpath(caseSource)), portableKey(await realpath(caseOther)))
  }

  let privatePosixVerified: boolean | null = null
  if (!windows && process.getuid?.()) {
    const checkpoint = await lstat(path.join(base, 'checkpoint'))
    assert.equal(checkpoint.uid, process.getuid())
    assert.equal(checkpoint.mode & 0o077, 0)
    await chmod(from, 0o500)
    try { await assert.rejects(writeFile(path.join(from, 'blocked'), 'fixture'), { code: 'EACCES' }) }
    finally { await chmod(from, 0o700) }
    privatePosixVerified = true
  }
  let directorySync = 'synced'
  try {
    const dir = await open(base, 'r')
    try { await dir.sync() } finally { await dir.close() }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (!windows || !code || !['EPERM', 'EACCES', 'EISDIR', 'EINVAL', 'EBADF', 'ENOTSUP', 'EOPNOTSUPP'].includes(code)) throw error
    // Observation only. A Windows reset must not use this as a durability proof.
    directorySync = 'unsupported:' + code
  }
  const [vaultRoot, dataRoot] = await Promise.all(Object.values(roots(base)).map(captureDurableDirectoryIdentity))
  return { identityStableAcrossRename: true, createOnlyPublication: true, fileSync: true, directorySync,
    linksRejected: true, occupiedDestinationRejected: true, privatePosixVerified, caseSensitive,
    splitVolumesExercised: false, fixtureRootsSameVolume: vaultRoot!.dev === dataRoot!.dev, ...acl }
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
      git(vault, 'init', '--template=')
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
      for (const key of ['vault', 'data'] as const) {
        assert.deepEqual(await seal(roots(base)[key]), await seal(roots(checkpoint)[key]))
      }

      if (!linuxCutover) {
        // Do not bypass the Linux engine gate; validate primitives separately.
        const evidence = await probeFilesystem(base)
        console.log('A1_NATIVE ' + JSON.stringify({ platform: process.platform, node: process.version,
          viteWriterExited: true, sqliteWalVerified: true, checkpointVerified: true, cutover: false, ...evidence }))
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
      if (step === 'vault-incoming-renamed') {
        const moved = vault + '-identity-probe'
        await rename(vault, moved)
        await mkdir(vault, { mode: 0o700 })
        await writeFile(path.join(vault, 'unknown-occupant'), 'do not touch')
        const untouchedData = await seal(data)
        const recoveryLease = await acquireVaultWriterOwnership(plan.control)
        try {
          await assert.rejects(recoverConfiguredCutover(plan.control, roots(base)), { code: 'cutover-generation-ambiguous' })
          assert.deepEqual(await seal(data), untouchedData)
          assert.equal(await readFile(path.join(vault, 'unknown-occupant'), 'utf8'), 'do not touch')
        } finally { assert.ok(await recoveryLease.release()) }
        await rm(vault, { recursive: true })
        await rename(moved, vault)
        console.log('identity replacement: blocked without modifying either store')
      }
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
