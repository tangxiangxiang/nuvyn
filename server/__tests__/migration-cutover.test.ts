import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertNoPendingCutover, cutoverPlan, PENDING_CUTOVER } from '../migration/cutoverGate.js'
import { installCutover, publishCutoverGuard, recoverCutover } from '../migration/cutoverJournal.js'
import { acquireRuntimeInstanceWriterOwnership, recoverConfiguredCutover, RESTORE_CONTROL_ENV } from '../migration/cutoverRuntime.js'
import { retainedCutover, runConfirmedBrowserRestore } from '../migration/browserRestoreCandidate.js'
import { acquireOnlineWorkspace } from '../migration/onlineWorkspace.js'
import { acquireVaultWriterOwnership } from '../vaultWriterOwnership.js'

const run = promisify(execFile)
const temp: string[] = []
const supported = process.platform === 'linux' && !!process.getuid?.()
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const root of temp.splice(0)) await rm(root, { recursive: true, force: true })
})

async function makeParent(base: string) {
  const dir = await mkdtemp(path.join(base, 'nuvyn-cutover-fixture-'))
  temp.push(dir)
  return dir
}

async function fixture(distinctStorage = false) {
  const vaultParent = await makeParent(distinctStorage ? process.cwd() : os.tmpdir())
  const dataParent = await makeParent(os.tmpdir())
  const control = path.join(await makeParent(os.tmpdir()), 'state')
  await mkdir(control, { mode: 0o700 })
  const plan = cutoverPlan(control, path.join(vaultParent, 'vault'), path.join(dataParent, 'data'))
  for (const [name, slot] of [['vault', plan.vault], ['data', plan.data]] as const) {
    await mkdir(slot.target, { mode: 0o700 })
    await mkdir(slot.slot, { mode: 0o700 })
    await mkdir(path.join(slot.slot, 'incoming'), { mode: 0o700 })
    await writeFile(path.join(slot.target, 'contents'), 'old-' + name)
    await writeFile(path.join(slot.slot, 'incoming', 'contents'), 'new-' + name)
  }
  return plan
}
it('blocks another web restore while a slot exists without a journal', async () => {
  const plan = await fixture()
  const target = { vault: plan.vault.target, data: plan.data.target, control: plan.control }
  expect(await retainedCutover(target)).toBe(true)
  expect(await readFile(path.join(plan.vault.slot, 'incoming/contents'), 'utf8')).toBe('new-vault')
})

it.skipIf(!supported)('keeps retired reset backups and refuses to launch an old confirmation', async () => {
  const plan = await fixture()
  const work = await makeParent(os.tmpdir())
  const target = { vault: plan.vault.target, data: plan.data.target, control: plan.control }
  const lease = await acquireOnlineWorkspace(work, target, 'restore')
  const backup = path.join(lease.job, 'before-reset.nuvyn')
  try {
    await mkdir(lease.job, { mode: 0o700 })
    await writeFile(backup, 'legacy fixture backup', { mode: 0o600 })
  } finally { await lease.release() }
  await expect(runConfirmedBrowserRestore(work, target, {})).rejects.toThrow('retired-reset-artifacts-present')
  expect(await readFile(backup, 'utf8')).toBe('legacy fixture backup')
  await writeFile(path.join(lease.job, 'confirmed.json'), JSON.stringify({
    kind: 'reset', id: '12345678-1234-4123-8123-123456789012',
  }), { mode: 0o600 })
  await expect(runConfirmedBrowserRestore(work, target, {})).rejects.toThrow('retired-reset-confirmation')
  expect(await readFile(backup, 'utf8')).toBe('legacy fixture backup')
  expect(await readFile(path.join(target.vault, 'contents'), 'utf8')).toBe('old-vault')
  expect(await readFile(path.join(target.data, 'contents'), 'utf8')).toBe('old-data')
})

type Plan = Awaited<ReturnType<typeof fixture>>
const signal = new AbortController().signal
async function publishGuards(plan: Plan) {
  for (const { slot } of [plan.vault, plan.data]) await publishCutoverGuard(slot, PENDING_CUTOVER)
}
function roots(plan: Plan) { return { vault: plan.vault.target, data: plan.data.target } }
async function assertPair(plan: Plan, which: 'old' | 'new') {
  for (const [name, slot] of [['vault', plan.vault], ['data', plan.data]] as const) {
    expect(await readFile(path.join(slot.target, 'contents'), 'utf8')).toBe(which + '-' + name)
    expect(await readFile(path.join(slot.slot, which === 'old' ? 'incoming' : 'previous', 'contents'), 'utf8'))
      .toBe((which === 'old' ? 'new-' : 'old-') + name)
  }
}

const crashSource = `
  import { installCutover, publishCutoverGuard } from "./server/migration/cutoverJournal.ts";
  import { acquireVaultWriterOwnership } from "./server/vaultWriterOwnership.ts";
  const plan = JSON.parse(process.argv[1]);
  const stop = process.argv[2];
  const fence = await acquireVaultWriterOwnership(plan.control);
  try {
    await installCutover(plan, new AbortController().signal, async () => {}, async () => {
      for (const { slot } of [plan.vault, plan.data]) await publishCutoverGuard(slot, "pending");
    }, async step => { if (step === stop) process.kill(process.pid, "SIGKILL") });
    console.log("Unexpected completion");
  } finally { await fence.release() }
`

describe('offline cutover journal', () => {
  it('refuses to manipulate roots outside its supported non-root Linux boundary', async () => {
    if (supported) {
      const plan = await fixture()
      const noncanonical = { ...plan, control: plan.control + '/..' }
      await expect(installCutover(noncanonical, signal, async () => {}, async () => {})).rejects.toThrow('cutover-path-invalid')
      await assertPair(plan, 'old')
    } else {
      await expect(installCutover(cutoverPlan('/unused', '/vault', '/data'), signal, async () => {}, async () => {}))
        .rejects.toThrow('cutover-platform-unsupported')
    }
  })

  describe.runIf(supported)('on Linux as a non-root operator', () => {
    it.each(['journal', 'ready-to-move', 'vault-backup-renamed', 'vault-incoming-renamed', 'data-backup-renamed',
      'data-incoming-renamed', 'data-installed', 'committed'])('recovers after a real SIGKILL at %s', async step => {
      const plan = await fixture()
      await expect(run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', crashSource, JSON.stringify(plan), step]))
        .rejects.toMatchObject({ signal: 'SIGKILL' })
      if (step !== 'journal') {
        await expect(assertNoPendingCutover(plan.vault.target)).rejects.toThrow('cutover-recovery-required')
        await expect(assertNoPendingCutover(plan.data.target)).rejects.toThrow('cutover-recovery-required')
      }
      vi.stubEnv(RESTORE_CONTROL_ENV, plan.control)
      const writer = await acquireRuntimeInstanceWriterOwnership(plan.vault.target, plan.data.target)
      try {
        await assertPair(plan, step === 'committed' ? 'new' : 'old')
        await expect(assertNoPendingCutover(plan.vault.target)).resolves.toBeUndefined()
        await expect(assertNoPendingCutover(plan.data.target)).resolves.toBeUndefined()
      } finally { expect(await writer.release()).toBe(true) }
      await expect(recoverCutover(plan)).resolves.toBe(step === 'committed' ? 'committed' : 'rolled-back')
    })

    it('rolls back immediately when final installed validation fails and keeps both original bindings', async () => {
      const plan = await fixture()
      const old = await Promise.all(Object.values(roots(plan)).map(root => stat(root, { bigint: true })))
      await expect(installCutover(plan, signal, async () => {
        await assertPair(plan, 'new')
        throw new Error('invalid-installed-fixture')
      }, () => publishGuards(plan))).rejects.toThrow('invalid-installed-fixture')
      await expect(recoverConfiguredCutover(plan.control, roots(plan))).resolves.toBe('rolled-back')
      await assertPair(plan, 'old')
      const current = await Promise.all(Object.values(roots(plan)).map(root => stat(root, { bigint: true })))
      expect(current.map(x => [x.dev, x.ino, x.birthtimeNs])).toEqual(old.map(x => [x.dev, x.ino, x.birthtimeNs]))
    })

    it('resumes rollback after a second process crash before directory sync', async () => {
      const plan = await fixture()
      await expect(run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', crashSource,
        JSON.stringify(plan), 'data-installed'])).rejects.toMatchObject({ signal: 'SIGKILL' })
      const recovery = `
        import { recoverCutover } from "./server/migration/cutoverJournal.ts";
        import { acquireVaultWriterOwnership } from "./server/vaultWriterOwnership.ts";
        const plan = JSON.parse(process.argv[1]);
        const fence = await acquireVaultWriterOwnership(plan.control);
        try {
          await recoverCutover(plan, async step => {
            if (step === "data-previous-returned") process.kill(process.pid, "SIGKILL");
          });
        } finally { await fence.release() }
      `
      await expect(run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', recovery, JSON.stringify(plan)]))
        .rejects.toMatchObject({ signal: 'SIGKILL' })
      await expect(assertNoPendingCutover(plan.vault.target)).rejects.toThrow('cutover-recovery-required')
      vi.stubEnv(RESTORE_CONTROL_ENV, plan.control)
      const writer = await acquireRuntimeInstanceWriterOwnership(plan.vault.target, plan.data.target)
      try { await assertPair(plan, 'old') } finally { expect(await writer.release()).toBe(true) }
    })

    it('rejects an unknown target generation without moving the other root', async () => {
      const plan = await fixture()
      await expect(run(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', crashSource,
        JSON.stringify(plan), 'data-installed'])).rejects.toMatchObject({ signal: 'SIGKILL' })
      await rename(plan.vault.target, plan.vault.target + '-displaced')
      await mkdir(plan.vault.target, { mode: 0o700 })
      await expect(recoverCutover(plan)).rejects.toThrow('cutover-generation-ambiguous')
      expect(await readFile(path.join(plan.data.target, 'contents'), 'utf8')).toBe('new-data')
      await expect(assertNoPendingCutover(plan.data.target)).rejects.toThrow('cutover-recovery-required')
    })

    it('uses independent parent directories, preserving an old and new binding on each storage boundary', async () => {
      const plan = await fixture(true)
      const previous = await Promise.all(Object.values(roots(plan)).map(root => stat(root)))
      const fence = await acquireVaultWriterOwnership(plan.control)
      try {
        await installCutover(plan, signal, async () => { await assertPair(plan, 'new') }, () => publishGuards(plan))
        await expect(recoverConfiguredCutover(plan.control, roots(plan))).resolves.toBe('committed')
        const current = await Promise.all(Object.values(roots(plan)).map(root => stat(root)))
        expect(current.map(entry => entry.dev)).toEqual(previous.map(entry => entry.dev))
        expect(current.every((entry, i) => entry.ino !== previous[i]!.ino)).toBe(true)
      } finally { expect(await fence.release()).toBe(true) }
    })
  })
})
