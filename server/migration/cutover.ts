import { lstat, mkdir, readFile, realpath, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { servingMasterKeySource } from '../storageLayout.js'
import { findSessionById } from '../auth/session.js'
import { acquireInstanceWriterOwnership, acquireVaultWriterOwnership, assertActiveVaultWriterOwnership, type VaultWriterOwnership } from '../vaultWriterOwnership.js'
import { assertNoPendingCutover, cutoverPlan, PENDING_CUTOVER } from './cutoverGate.js'
import { cutoverJournalExists, installCutover, publishCutoverGuard, syncRestoreCandidate } from './cutoverJournal.js'
import { configuredRestoreControl, recoverConfiguredCutover, type RestoreConfiguration } from './cutoverRuntime.js'
import { DB_NAME } from './database.js'
import { requireMigration } from './errors.js'
import { assertLocalApfsProfile } from './devResetFilesystem.js'
import { canonicalDir, copyNodes, requireCapacity, scan, separateRoots } from './inventory.js'
import { isPartialManifest, withVerifiedCandidate, type Manifest } from './package.js'
import { verifyResetCandidate } from './resetCandidate.js'
import { captureResetSourceProof } from './resetSourceProof.js'
import { rebindRestoreRoots, verifyInstalledRestore, type RestoreKeyEnvironment, type RestoreRoots } from './restore.js'

// Do not infer crash durability from a successful fsync on tmpfs, network
// filesystems or arbitrary FUSE mounts. The operator still owns mount options.
const LOCAL_FILESYSTEMS = new Set([0xef53, 0x58465342, 0x9123683e, 0x794c7630]) // ext, XFS, Btrfs, overlay

async function diskDirectory(dir: string): Promise<void> {
  const { type } = await statfs(dir)
  requireMigration(LOCAL_FILESYSTEMS.has(type >>> 0), 'cutover-filesystem-unsupported')
}

async function privateParent(dir: string): Promise<void> {
  requireMigration(await realpath(dir) === dir, 'cutover-path-not-canonical')
  const st = await lstat(dir)
  requireMigration(st.isDirectory() && st.uid === process.getuid!() && (st.mode & 0o077) === 0, 'cutover-directory-not-private')
}

async function strictTargets(roots: RestoreConfiguration, control: string, workspace: string, filename?: string, development = false) {
  const { vault, data } = roots
  if (development && process.platform === 'darwin') {
    requireMigration(!filename, 'cutover-filesystem-unsupported')
    return assertLocalApfsProfile(vault, data, control, workspace)
  }
  const mountinfo = await readFile('/proc/self/mountinfo', 'utf8')
  const mounts = new Set(mountinfo.trim().split('\n').map(line => (line.split(' ')[4] ?? '').replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)))))
  separateRoots(vault, data)
  for (const root of [vault, data]) {
    requireMigration(root === path.resolve(root) && await realpath(root) === root
      && ![...mounts].some(mount => mount === root || mount.startsWith(root + '/')), 'cutover-target-not-renameable')
    const current = await lstat(root)
    requireMigration(current.isDirectory() && current.uid === process.getuid!(), 'cutover-target-not-owned')
    await privateParent(path.dirname(root))
    await diskDirectory(path.dirname(root))
    separateRoots(root, control)
    separateRoots(root, workspace)
    if (filename) separateRoots(root, filename)
  }
  separateRoots(workspace, control)
  if (filename) {
    separateRoots(workspace, filename)
    separateRoots(control, filename)
  }
  await diskDirectory(workspace)
  await diskDirectory(control)
}

export async function checkBrowserRestorePaths(roots: RestoreConfiguration, workspace: string, env?: NodeJS.ProcessEnv, development = false) {
  const control = await configuredRestoreControl(roots, env, development)
  requireMigration(control, 'cutover-control-required')
  await strictTargets(roots, control, await canonicalDir(workspace), undefined, development)
}

type CutoverOptions = {
  roots: RestoreConfiguration
  workspace: string
  targetKeyEnv: RestoreKeyEnvironment
  signal: AbortSignal
}

type RestoreResult = { result: 'restored'; activeImages: number; recycledImages: number; schemaVersion: number }
type StageCutover = <T>(
  verified: string, prepare: (local: RestoreRoots) => Promise<{ result: T; verifyInstalled: () => Promise<unknown> }>,
  beforeIntent?: () => Promise<void>,
) => Promise<T>

export async function applyOfflineRestore(options: CutoverOptions & {
  input: string
  password: Buffer
  stoppedAndIsolatedConfirmed: boolean
}): Promise<RestoreResult> {
  requireMigration(options.stoppedAndIsolatedConfirmed, 'cutover-isolation-confirmation-required')
  const input = await realpath(options.input)
  return withCutoverFence(options, input, (workspace, stage) =>
    withVerifiedCandidate(input, workspace, options.password, options.signal,
      (root, manifest) => installRestore(options, stage, root, manifest)))
}

/** A managed startup may consume a verified candidate under the same
 * offline fence as the CLI. The installer rechecks copied content. */
export async function applyVerifiedRestore(options: CutoverOptions, loadCandidate: (workspace: string) =>
  Promise<{ root: string; manifest: Manifest }>): Promise<RestoreResult> {
  return withCutoverFence(options, undefined, async (workspace, stage) => {
    const { root, manifest } = await loadCandidate(workspace)
    return installRestore(options, stage, root, manifest)
  })
}

async function installRestore(options: CutoverOptions, stage: StageCutover, root: string, manifest: Manifest): Promise<RestoreResult> {
  const { roots, targetKeyEnv, signal } = options
  requireMigration(!isPartialManifest(manifest), 'partial-package-not-restorable')
  requireMigration(manifest.version === 3 || manifest.version === 5, 'storage-pairing-required')
  return stage(root, async local => {
    const rebound = await rebindRestoreRoots(local, roots.vault, manifest, targetKeyEnv, signal)
    return {
      result: {
        result: 'restored', schemaVersion: rebound.report.schemaVersion,
        activeImages: rebound.report.activeImages, recycledImages: rebound.report.recycledImages,
      },
      verifyInstalled: () => verifyInstalledRestore(roots, rebound.entries, rebound.bindings, targetKeyEnv,
        signal, manifest.pairing, manifest.schemaVersion),
    }
  })
}

/** Internal stopped-service seam. The caller must load this information from
 * a verified durable confirmation; none of it can be accepted from HTTP. */
export async function applyPreparedReset(
  options: Omit<CutoverOptions, 'targetKeyEnv'>,
  env: NodeJS.ProcessEnv,
  loadConfirmed: (workspace: string) => Promise<{ root: string; seal: string; sourceProof: string;
    owner: number; session: number; expiresAt: number; verifyCheckpoint?: () => Promise<void> }>,
  heldControl?: VaultWriterOwnership,
  interrupt?: (point: string) => Promise<void>,
) {
  const { roots, signal } = options
  const sourceKey = servingMasterKeySource(roots, env)
  const targetKeyEnv = sourceKey.masterKeyEnv
  return withCutoverFence({ ...options, targetKeyEnv }, undefined, async (workspace, stage) => {
    const confirmed = await loadConfirmed(workspace)
    const verifySource = async () => {
      await confirmed.verifyCheckpoint?.()
      const db = new Database(path.join(roots.data, DB_NAME), { readonly: true, fileMustExist: true })
      try {
        db.pragma('trusted_schema = OFF')
        const session = findSessionById(db, confirmed.session)
        requireMigration(Date.now() < confirmed.expiresAt && session.status === 'valid' && session.user?.id === confirmed.owner,
          'reset-plan-stale')
        requireMigration(await captureResetSourceProof({ ...roots, ...sourceKey }, db, signal)
          === confirmed.sourceProof, 'reset-source-changed')
      } finally { db.close() }
    }
    await verifySource()
    return stage(confirmed.root, async local => {
      const result = await verifyResetCandidate(local, confirmed.seal, env, signal)
      await Promise.all([local.vault, local.data].map(dir => syncRestoreCandidate(dir, signal)))
      return {
        result,
        verifyInstalled: () => verifyResetCandidate(roots, confirmed.seal, env, signal),
      }
    }, verifySource)
  }, heldControl, heldControl ? env : undefined, interrupt)
}

async function withCutoverFence<T>(options: CutoverOptions, input: string | undefined,
  candidate: (workspace: string, stage: StageCutover) => Promise<T>, heldControl?: VaultWriterOwnership, controlEnv?: NodeJS.ProcessEnv,
  interrupt?: (point: string) => Promise<void>): Promise<T> {
  const { roots, targetKeyEnv, signal } = options
  const development = !!heldControl && !!controlEnv
  const control = await configuredRestoreControl(roots, controlEnv, development)
  requireMigration(control, 'cutover-control-required')
  const workspace = await canonicalDir(options.workspace)
  await strictTargets(roots, control, workspace, input, development)
  const keyFile = targetKeyEnv.NUVYN_MASTER_KEY_FILE?.trim()
  if (keyFile) {
    const resolved = await realpath(keyFile)
    for (const root of [roots.vault, roots.data, workspace, control]) separateRoots(root, resolved)
  }

  if (heldControl) await assertActiveVaultWriterOwnership(heldControl, control)
  const external = heldControl ?? await acquireVaultWriterOwnership(control)
  const plan = cutoverPlan(control, roots.vault, roots.data)
  const created: string[] = []
  let old: Awaited<ReturnType<typeof acquireInstanceWriterOwnership>> | undefined
  try {
    requireMigration(!await cutoverJournalExists(control), 'cutover-control-already-used')
    // Prove no unfenced application is currently running at these paths.
    await Promise.all([roots.vault, roots.data].map(assertNoPendingCutover))
    old = await acquireInstanceWriterOwnership(roots.vault, roots.data, { refuseExisting: true })
    const result = await candidate(workspace, async (verified, prepare, beforeIntent) => {
      requireMigration(verified.startsWith(workspace + path.sep), 'cutover-candidate-outside-workspace')
      await privateParent(verified)
      const local: RestoreRoots = { vault: path.join(plan.vault.slot, 'incoming'), data: path.join(plan.data.slot, 'incoming') }
      for (const name of ['vault', 'data'] as const) {
        const slot = plan[name].slot
        // Exclusive reservation; never adopt pre-existing candidate/backup paths.
        await mkdir(slot, { mode: 0o700 })
        created.push(slot)
        await mkdir(local[name], { mode: 0o700 })
        const source = path.join(verified, name)
        const nodes = await scan(source, () => 'keep', signal)
        await requireCapacity(local[name], nodes.reduce((n, item) => n + (item.kind === 'file' ? Number(item.stat.size) : 0), 0))
        await copyNodes(source, nodes, local[name], signal)
      }
      const prepared = await prepare(local)
      await beforeIntent?.()
      await installCutover(plan, signal, async () => { await prepared.verifyInstalled() }, async () => {
        // Bootstrap guards while the previous roots are still exclusively
        // owned, then release only the inner ownership records before rename.
        for (const { slot } of [plan.vault, plan.data]) await publishCutoverGuard(slot, PENDING_CUTOVER)
        requireMigration(await old?.release(), 'cutover-target-release-failed')
        old = undefined
      }, interrupt, development)
      return prepared.result
    })
    requireMigration(await recoverConfiguredCutover(control, roots, undefined, development) === 'committed', 'cutover-not-committed')
    return result
  } catch (error) {
    if (await cutoverJournalExists(control)) {
      // Do not mutate unknown older work; only reconcile this invocation's
      // signed-off slots. The explicit recovery command handles older work.
      if (created.length === 2) await recoverConfiguredCutover(control, roots, undefined, development)
    } else {
      for (const slot of created) await rm(slot, { recursive: true })
    }
    throw error
  } finally {
    try { if (old) requireMigration(await old.release(), 'cutover-target-release-failed') }
    finally { if (!heldControl) requireMigration(await external.release(), 'cutover-control-release-failed') }
  }
}

export async function recoverOfflineRestore(roots: RestoreConfiguration, stoppedAndIsolatedConfirmed: boolean) {
  requireMigration(stoppedAndIsolatedConfirmed, 'cutover-isolation-confirmation-required')
  const control = await configuredRestoreControl(roots)
  requireMigration(control, 'cutover-control-required')
  const fence = await acquireVaultWriterOwnership(control)
  try {
    const result = await recoverConfiguredCutover(control, roots)
    requireMigration(result, 'cutover-journal-missing')
    return { result }
  } finally { requireMigration(await fence.release(), 'cutover-control-release-failed') }
}
