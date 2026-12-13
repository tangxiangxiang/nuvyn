import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { NUVYN_INSTANCE_GENERATION_HEADER } from '../../shared/technicalNamespace.js'
import { MIGRATION_OWNER_RESET_PATH } from '../../shared/instanceMigration.js'
import { cp, mkdir, open, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadAuthConfig } from '../auth/config.js'
import { authBoundary } from '../auth/middleware.js'
import { createAuthRuntime, installAuthRuntimeForTesting, resetAuthRuntimeForTesting } from '../auth/runtime.js'
import { openApplicationDatabase } from '../db.js'
import { instanceWriteBarrier, instanceWriteBoundary } from '../migration/barrier.js'
import { createBrowserResetRoutes } from '../migration/browserResetRoutes.js'
import { BrowserResetPreparation } from '../migration/browserResetPreparation.js'
import { runConfirmedBrowserRestore } from '../migration/browserRestoreCandidate.js'
import { applyPreparedReset } from '../migration/cutover.js'
import { cutoverPlan } from '../migration/cutoverGate.js'
import { cutoverJournalExists } from '../migration/cutoverJournal.js'
import { recoverConfiguredCutover, RESTORE_CONTROL_ENV } from '../migration/cutoverRuntime.js'
import { DB_NAME } from '../migration/database.js'
import { exportCapturedPackage, stageRestorePackage, verifyPackage } from '../migration/package.js'
import { resolveExistingMasterKey } from '../ai/settings.js'
import { LATEST_SCHEMA_VERSION } from '../databaseSchema.js'
import { prepareResetCandidate, verifyResetCandidate } from '../migration/resetCandidate.js'
import { captureResetSourceProof } from '../migration/resetSourceProof.js'
import { captureResetLiveSnapshot } from '../migration/snapshot.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { ciphertextProof, compareSavedBackup } from '../migration/savedBackupProof.js'
import { NUVYN_MASTER_KEY_FILE_NAME } from '../technicalNamespace.js'

describe.skipIf(typeof process.getuid !== 'function')('managed reset candidate', () => {
  let root: string, job: string, vault: string, data: string
  const signal = new AbortController().signal
  const setup = { NUVYN_SETUP_TOKEN: randomBytes(32).toString('base64url') }
  beforeEach(async () => {
    // Linux cutover deliberately refuses tmpfs. The CI checkout and the
    // development checkout are on a supported filesystem.
    const base = process.platform === 'linux' && process.getuid?.() ? process.cwd() : os.tmpdir()
    root = await realpath(await mkdtemp(path.join(base, '.nuvyn-reset-test-')))
    job = path.join(root, 'job')
    vault = path.join(root, 'active-vault')
    data = path.join(root, 'active-data')
    for (const dir of [job, vault, data]) await mkdir(dir, { mode: 0o700 })
    await writeFile(path.join(vault, 'original.md'), '# existing note')
    await writeFile(path.join(data, NUVYN_MASTER_KEY_FILE_NAME), randomBytes(32).toString('base64'))
  })
  afterEach(async () => { resetAuthRuntimeForTesting(); instanceWriteBarrier.start(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) })

  it('provisions two distinct empty generations without changing either live root', async () => {
    const oldKey = await readFile(path.join(data, NUVYN_MASTER_KEY_FILE_NAME), 'utf8')
    const first = await prepareResetCandidate(job, { vault, data }, setup, signal)
    const anotherJob = path.join(root, 'another-job')
    await mkdir(anotherJob, { mode: 0o700 })
    const second = await prepareResetCandidate(anotherJob, { vault, data }, setup, signal)
    expect(first.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(first.pairing?.id).not.toBe(second.pairing?.id)
    expect(first.historyId).not.toBe(second.historyId)
    const key = path.join(first.data, NUVYN_MASTER_KEY_FILE_NAME)
    expect((await stat(key)).mode & 0o777).toBe(0o600)
    expect(resolveExistingMasterKey({}, key)).toHaveLength(32)
    expect((await readFile(key, 'utf8')).trim()).not.toBe(oldKey)
    expect(await readFile(path.join(data, NUVYN_MASTER_KEY_FILE_NAME), 'utf8')).toBe(oldKey)
    expect(await readFile(path.join(vault, 'original.md'), 'utf8')).toBe('# existing note')
    await expect(prepareResetCandidate(job, { vault, data }, setup, signal)).rejects.toMatchObject({ code: 'EEXIST' })
  })

  it('validates the prepared generation after copying and rejects any added file', async () => {
    const candidate = await prepareResetCandidate(job, { vault, data }, setup, signal)
    const copied = path.join(root, 'copied')
    await cp(candidate.root, copied, { recursive: true })
    const roots = { vault: path.join(copied, 'vault'), data: path.join(copied, 'data') }
    await expect(verifyResetCandidate(roots, candidate.seal, setup, signal)).resolves.toMatchObject({
      historyId: candidate.historyId, pairing: candidate.pairing,
    })
    await writeFile(path.join(roots.vault, 'inbox', 'unexpected.md'), '# copied from the wrong generation')
    await expect(verifyResetCandidate(roots, candidate.seal, setup, signal))
      .rejects.toMatchObject({ code: 'reset-candidate-changed' })
  })

  it.runIf(process.platform === 'linux' && !!process.getuid?.())('releases preparation if shutdown begins during the final backup unlink', async () => {
    const prior = await prepareResetCandidate(job, { vault, data }, setup, signal)
    const workDir = path.join(root, 'work')
    const control = path.join(root, 'control')
    await Promise.all([workDir, control].map(dir => mkdir(dir, { mode: 0o700 })))
    vi.stubEnv(RESTORE_CONTROL_ENV, control)
    const db = openApplicationDatabase(path.join(prior.data, DB_NAME))
    const writer = await acquireInstanceWriterOwnership(prior.vault, prior.data, { refuseExisting: true })
    const service = new BrowserResetPreparation()
    const entered = Promise.withResolvers<void>()
    const proceed = Promise.withResolvers<void>()
    const unlink = fs.unlink.bind(fs)
    const spy = vi.spyOn(fs, 'unlink').mockImplementation(async filename => {
      if (typeof filename === 'string' && path.basename(filename) === 'before-reset.nuvyn') {
        entered.resolve()
        await proceed.promise
      }
      await unlink(filename)
    })
    try {
      const prepared = service.prepare({
        source: { ...prior, control, db, masterKeyEnv: {} }, owner: { user: 1, session: 1 },
        workDir, password: randomBytes(32), externalWritersPaused: true, env: setup, signal,
        sessionValid: () => true, authorize: async () => {},
      }, async () => {})
      await Promise.race([entered.promise, prepared.then(() => { throw new Error('backup unlink was not reached') })])
      const stopped = service.stop()
      proceed.resolve()
      await expect(prepared).rejects.toMatchObject({ name: 'AbortError' })
      await stopped
      const workspace = path.join(workDir, 'nuvyn-browser-restore-v1', 'active-job')
      await expect(fs.lstat(workspace)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(cutoverJournalExists(control)).resolves.toBe(false)
    } finally {
      proceed.resolve()
      spy.mockRestore()
      await service.stop()
      db.close()
      await writer.release()
    }
  })

  it.runIf(process.platform === 'linux' && !!process.getuid?.())(
    'restores an authenticated synthetic backup and switches both generations through the existing journal',
    async () => {
      const old = await prepareResetCandidate(job, { vault, data }, setup, signal)
      const original = '# synthetic retained note\n'
      await writeFile(path.join(old.vault, 'inbox', 'original.md'), original)
      const config = loadAuthConfig({ NUVYN_PUBLIC_ORIGIN: 'http://127.0.0.1:3000' })
      const db = openApplicationDatabase(path.join(old.data, DB_NAME))
      let oldSession: string, owner: number, session: number
      try {
        const auth = createAuthRuntime({ db, config, env: setup })
        const created = await auth.service.setup({
          bootstrapToken: setup.NUVYN_SETUP_TOKEN, username: 'original-owner', password: 'synthetic-original-password',
        })
        oldSession = created.session.rawToken
        owner = created.user.id
        session = created.session.session.id
      } finally { db.close() }

      const validation = path.join(root, 'validation')
      const restore = path.join(root, 'restore')
      const control = path.join(root, 'control')
      const generationJob = path.join(root, 'generation')
      for (const dir of [validation, restore, control, generationJob]) await mkdir(dir, { mode: 0o700 })
      const backup = path.join(validation, 'before-reset.nuvyn')
      const password = randomBytes(32)
      let recorded: string | undefined
      try {
        const source = { ...old, masterKeyEnv: {} }
        const writer = await acquireInstanceWriterOwnership(old.vault, old.data, { refuseExisting: true })
        const active = openApplicationDatabase(path.join(old.data, DB_NAME))
        try {
          await exportCapturedPackage({ workspace: validation, output: backup, password, signal }, source,
            dir => captureResetLiveSnapshot(source, active, dir, signal, async () => {
              recorded = await captureResetSourceProof(source, active, signal)
            }))
        } finally {
          active.close()
          expect(await writer.release()).toBe(true)
        }
        expect(recorded).toMatch(/^[a-f0-9]{64}$/)
        const stopped = new Database(path.join(old.data, DB_NAME), { readonly: true, fileMustExist: true })
        try {
          await expect(captureResetSourceProof(source, stopped, signal)).resolves.toBe(recorded)
          const filepath = path.join(old.vault, 'inbox', 'original.md')
          await writeFile(filepath, original + 'Changed after download')
          await expect(captureResetSourceProof(source, stopped, signal)).resolves.not.toBe(recorded)
          await writeFile(filepath, original)
          await expect(captureResetSourceProof(source, stopped, signal)).resolves.toBe(recorded)
        } finally { stopped.close() }
        const changed = openApplicationDatabase(path.join(old.data, DB_NAME))
        try {
          changed.prepare("INSERT INTO settings (key, value) VALUES ('reset-fixture', 'changed')").run()
          await expect(captureResetSourceProof(source, changed, signal)).resolves.not.toBe(recorded)
          changed.prepare("DELETE FROM settings WHERE key = 'reset-fixture'").run()
          await expect(captureResetSourceProof(source, changed, signal)).resolves.toBe(recorded)
        } finally { changed.close() }
        const fd = await open(backup, 'r')
        let proof
        try { proof = await ciphertextProof(fd, signal, 'reset-backup-changed') }
        finally { await fd.close() }
        const bytes = await readFile(backup)
        expect(proof.bytes).toBe(bytes.length)
        await expect(compareSavedBackup(new Blob([new Uint8Array(bytes)]).stream(), proof, signal,
          'reset-backup-mismatch')).resolves.toBeUndefined()
        await expect(compareSavedBackup(new Blob([new Uint8Array(bytes.subarray(1))]).stream(), proof, signal,
          'reset-backup-mismatch')).rejects.toMatchObject({ code: 'reset-backup-mismatch' })
        const checked = await verifyPackage(backup, validation, password, signal)
        expect(checked).toMatchObject({ version: 3, pairing: old.pairing })
        const restored = await stageRestorePackage(backup, restore, password, signal, {})
        expect(restored.result).toBe('restore-staged')
        expect(await readFile(path.join(restored.directory, 'vault', 'inbox', 'original.md'), 'utf8')).toBe(original)
      } finally { password.fill(0) }

      const freshSetup = { NUVYN_SETUP_TOKEN: randomBytes(32).toString('base64url') }
      const next = await prepareResetCandidate(generationJob, old, freshSetup, signal)
      vi.stubEnv(RESTORE_CONTROL_ENV, control)
      expect(recorded).toBeDefined()
      const options = { roots: old, workspace: generationJob, signal }
      const load = async () => ({ root: next.root, seal: next.seal, sourceProof: recorded!, owner, session, expiresAt: Date.now() + 60_000 })
      const current = path.join(old.vault, 'inbox', 'original.md')
      await writeFile(current, original + 'changed before startup')
      await expect(applyPreparedReset(options, freshSetup, load)).rejects.toMatchObject({ code: 'reset-source-changed' })
      expect(await cutoverJournalExists(control)).toBe(false)
      expect(await readFile(current, 'utf8')).toBe(original + 'changed before startup')
      await writeFile(current, original)
      await expect(applyPreparedReset(options, freshSetup, load)).resolves.toMatchObject({ pairing: next.pairing })
      const plan = cutoverPlan(control, old.vault, old.data)
      expect(await recoverConfiguredCutover(control, old)).toBe('committed')
      await expect(stat(path.join(old.vault, 'inbox', 'original.md'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(path.join(plan.vault.slot, 'previous', 'inbox', 'original.md'), 'utf8')).toBe(original)
      const nextDb = openApplicationDatabase(path.join(old.data, DB_NAME))
      try {
        const auth = createAuthRuntime({ db: nextDb, config, env: freshSetup })
        expect(auth.service.ownerExists()).toBe(false)
        expect(auth.service.status(oldSession)).toMatchObject({ authenticated: false, setupRequired: true })
        expect(() => auth.service.authorizeSetupPackage(setup.NUVYN_SETUP_TOKEN)).toThrow()
        const owner = await auth.service.setup({ bootstrapToken: freshSetup.NUVYN_SETUP_TOKEN,
          username: 'replacement-owner', password: 'synthetic-replacement-password' })
        expect(owner.user.username).toBe('replacement-owner')
      } finally { nextDb.close() }
    }, 20_000,
  )

  it.runIf(process.platform === 'linux' && !!process.getuid?.())(
    'requires the authenticated owner, reselected backup and explicit confirmation before startup authorization',
    async () => {
      const prior = await prepareResetCandidate(job, { vault, data }, setup, signal)
      const work = path.join(root, 'managed-work')
      const control = path.join(root, 'managed-control')
      await mkdir(work, { mode: 0o700 })
      await mkdir(control, { mode: 0o700 })
      vi.stubEnv(RESTORE_CONTROL_ENV, control)
      vi.stubEnv('NUVYN_SETUP_TOKEN', randomBytes(32).toString('base64url'))
      const env = { NUVYN_SETUP_TOKEN: process.env.NUVYN_SETUP_TOKEN }
      const configuration = loadAuthConfig({ NUVYN_PUBLIC_ORIGIN: 'http://127.0.0.1:3000' })
      const writer = await acquireInstanceWriterOwnership(prior.vault, prior.data, { refuseExisting: true })
      const db = openApplicationDatabase(path.join(prior.data, DB_NAME))
      const restart = vi.fn()
      let deps: { target: { vault: string; data: string; control: string }; env: NodeJS.ProcessEnv; workDir: string; restart: () => void } | undefined
      const reset = createBrowserResetRoutes(() => deps)
      const api = new Hono()
      api.use('/api/*', instanceWriteBoundary)
      api.use('/api/*', authBoundary)
      api.route('/', reset.routes)
      api.post('/api/reset-generation-fixture', c => c.json({ applied: true }))
      const origin = 'http://127.0.0.1:3000'
      let id: string
      try {
        const auth = createAuthRuntime({ db, config: configuration, env: setup })
        installAuthRuntimeForTesting(auth)
        const password = 'synthetic-original-password'
        const first = await auth.service.setup({ bootstrapToken: setup.NUVYN_SETUP_TOKEN, username: 'original-owner', password })
        const Cookie = `${auth.config.cookie.name}=${first.session.rawToken}`
        expect((await api.request(MIGRATION_OWNER_RESET_PATH)).status).toBe(401)
        const status = await api.request(MIGRATION_OWNER_RESET_PATH, { headers: { Cookie } })
        expect(await status.json()).toEqual({ available: false, code: 'reset-unsupported-storage' })
        deps = { target: { ...prior, control }, workDir: work, env, restart }
        const post = { method: 'POST', body: JSON.stringify({ ownerPassword: password,
          packagePassword: randomBytes(32).toString('base64url'), externalWritersPaused: true }) }
        expect((await api.request(MIGRATION_OWNER_RESET_PATH, { ...post,
          headers: { Cookie, Origin: 'https://untrusted.example', 'Content-Type': 'application/json' },
        })).status).toBe(403)
        const downloaded = await api.request(MIGRATION_OWNER_RESET_PATH, { ...post,
          headers: { Cookie, Origin: origin, 'Content-Type': 'application/json' },
        })
        expect(downloaded.status).toBe(200)
        id = downloaded.headers.get('X-Nuvyn-Reset-Id')!
        const bytes = new Uint8Array(await downloaded.arrayBuffer())
        expect(bytes.byteLength).toBe(Number(downloaded.headers.get('Content-Length')))
        function confirm(body: Uint8Array<ArrayBuffer>, extra: Record<string, string> = {}) {
          return api.request(MIGRATION_OWNER_RESET_PATH, { method: 'PUT', body, headers: {
            Cookie, Origin: origin, 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length),
            'X-Nuvyn-Reset-Id': id, 'X-Nuvyn-Owner-Password': password, 'X-Nuvyn-Reset-Confirmation': 'RESET',
            'X-Nuvyn-Reset-Acknowledged': 'true', 'X-Nuvyn-Backup-Saved': 'true', 'X-Nuvyn-External-Writers-Paused': 'true',
            ...extra,
          } })
        }
        for (const overrides of [{ 'X-Nuvyn-Reset-Confirmation': 'reset' },
          { 'X-Nuvyn-Owner-Password': 'wrong-synthetic-password' }]) {
          expect((await confirm(bytes, overrides)).ok).toBe(false)
        }
        const mismatch = await confirm(bytes.subarray(1))
        expect(await mismatch.json()).toMatchObject({ code: 'reset-backup-mismatch' })
        expect(await cutoverJournalExists(control)).toBe(false)
        expect(restart).not.toHaveBeenCalled()
        const accepted = await confirm(bytes)
        expect(accepted.status).toBe(202)
        expect(await accepted.json()).toEqual({ result: 'reset-accepted', id })
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(restart).toHaveBeenCalledOnce()
        expect(instanceWriteBarrier.enterRequest()).toBeNull()
        expect(auth.service.ownerExists()).toBe(true)
      } finally {
        await reset.stop()
        db.close()
        expect(await writer.release()).toBe(true)
      }

      await expect(runConfirmedBrowserRestore(work, { ...prior, control }, {}))
        .resolves.toEqual({ id, outcome: 'reset' })
      await expect(runConfirmedBrowserRestore(work, { ...prior, control }, {}))
        .resolves.toEqual({ id, outcome: 'reset' })
      const restored = openApplicationDatabase(path.join(prior.data, DB_NAME))
      try {
        const boot = () => createAuthRuntime({ db: restored, config: configuration, env: {},
          logger: () => { throw new Error('unexpected fallback token log') } })
        expect(boot).toThrow('Reset setup requires the explicitly configured operator token.')
        expect(() => createAuthRuntime({ db: restored, config: configuration, env: setup }))
          .toThrow('Reset setup requires the explicitly configured operator token.')
        const auth = createAuthRuntime({ db: restored, config: configuration, env })
        expect(auth.service.ownerExists()).toBe(false)
        expect(() => auth.service.authorizeSetupPackage(setup.NUVYN_SETUP_TOKEN)).toThrow()
        expect(() => auth.service.authorizeSetupPackage(env.NUVYN_SETUP_TOKEN)).not.toThrow()
        expect(auth.instanceGeneration).not.toBe(id)
        const fresh = await auth.service.setup({ bootstrapToken: env.NUVYN_SETUP_TOKEN,
          username: 'original-owner', password: 'synthetic-new-owner-secret' })
        installAuthRuntimeForTesting(auth)
        instanceWriteBarrier.start()
        const Cookie = `${auth.config.cookie.name}=${fresh.session.rawToken}`
        const stale = await api.request('/api/reset-generation-fixture', { method: 'POST', headers: { Cookie, Origin: origin } })
        expect(stale.status).toBe(409)
        expect(await stale.json()).toMatchObject({ code: 'instance-generation-changed' })
        const current = await api.request('/api/reset-generation-fixture', { method: 'POST',
          headers: { Cookie, Origin: origin, [NUVYN_INSTANCE_GENERATION_HEADER]: auth.instanceGeneration } })
        expect(current.status).toBe(200)
      } finally { restored.close() }
    }, 20_000,
  )

  it('resolves the key of the active Managed generation ahead of an older mount-root key', async () => {
    const mount = path.join(root, 'data')
    const active = path.join(mount, '.nuvyn-instance', 'active')
    await mkdir(active, { recursive: true, mode: 0o700 })
    const oldKey = randomBytes(32)
    const activeKey = randomBytes(32)
    const settings = new URL('../ai/settings.ts', import.meta.url).href
    const loader = fileURLToPath(import.meta.resolve('tsx'))
    const verifyKey = async (expected: Buffer) => {
      const result = await promisify(execFile)(process.execPath, ['--import', loader, '--input-type=module', '-e',
        `import { resolveExistingMasterKey } from ${JSON.stringify(settings)};
         process.exitCode = resolveExistingMasterKey({ NUVYN_STORAGE_LAYOUT: 'managed' })
           ?.equals(Buffer.from(process.env.NUVYN_TEST_EXPECTED_KEY, 'base64')) ? 0 : 1`], {
        cwd: root, env: { ...process.env, NUVYN_TEST_EXPECTED_KEY: expected.toString('base64') },
      })
      expect(result.stdout).toBe('')
    }
    await writeFile(path.join(mount, NUVYN_MASTER_KEY_FILE_NAME), oldKey.toString('base64'))
    await verifyKey(oldKey)
    await writeFile(path.join(active, NUVYN_MASTER_KEY_FILE_NAME), activeKey.toString('base64'))
    await verifyKey(activeKey)
  })

  it('does not alter a configured external key or write a fallback copy', async () => {
    const external = path.join(root, 'external.key')
    const value = randomBytes(32).toString('base64')
    await writeFile(external, value, { mode: 0o600 })
    const candidate = await prepareResetCandidate(job, { vault, data }, { ...setup, NUVYN_MASTER_KEY_FILE: external }, signal)
    expect(await readFile(external, 'utf8')).toBe(value)
    await expect(stat(path.join(candidate.data, NUVYN_MASTER_KEY_FILE_NAME))).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(external, randomBytes(32).toString('base64'))
    await expect(verifyResetCandidate(candidate, candidate.seal, { ...setup, NUVYN_MASTER_KEY_FILE: external }, signal))
      .rejects.toMatchObject({ code: 'reset-candidate-changed' })
  })

  it('does not stage anything without explicit secure Setup or in overlapping storage', async () => {
    for (const env of [{}, { NUVYN_SETUP_TOKEN: 'too-short' }]) {
      await expect(prepareResetCandidate(job, { vault, data }, env, signal)).rejects.toMatchObject({ code: 'reset-setup-token-required' })
    }
    await expect(stat(path.join(job, 'reset-candidate'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(prepareResetCandidate(vault, { vault, data }, setup, signal)).rejects.toMatchObject({ code: 'overlapping-storage' })
  })
})
