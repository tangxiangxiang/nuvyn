import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import Database from 'better-sqlite3'
import { cp, mkdir, open, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadAuthConfig } from '../auth/config.js'
import { createAuthRuntime } from '../auth/runtime.js'
import { openApplicationDatabase } from '../db.js'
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
  afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) })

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

  it.runIf(process.platform === 'linux' && !!process.getuid?.())(
    'restores an authenticated synthetic backup and switches both generations through the existing journal',
    async () => {
      const old = await prepareResetCandidate(job, { vault, data }, setup, signal)
      const original = '# synthetic retained note\n'
      await writeFile(path.join(old.vault, 'inbox', 'original.md'), original)
      const config = loadAuthConfig({ NUVYN_PUBLIC_ORIGIN: 'http://127.0.0.1:3000' })
      const db = openApplicationDatabase(path.join(old.data, DB_NAME))
      let oldSession: string
      try {
        const auth = createAuthRuntime({ db, config, env: setup })
        oldSession = (await auth.service.setup({
          bootstrapToken: setup.NUVYN_SETUP_TOKEN, username: 'original-owner', password: 'synthetic-original-password',
        })).session.rawToken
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
      const load = async () => ({ root: next.root, seal: next.seal, sourceProof: recorded! })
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
