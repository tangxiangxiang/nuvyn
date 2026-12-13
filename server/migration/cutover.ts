import { lstat, mkdir, readFile, realpath, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { acquireInstanceWriterOwnership, acquireVaultWriterOwnership } from '../vaultWriterOwnership.js'
import { assertNoPendingCutover, cutoverPlan, PENDING_CUTOVER } from './cutoverGate.js'
import { cutoverJournalExists, installCutover, publishCutoverGuard } from './cutoverJournal.js'
import { configuredRestoreControl, recoverConfiguredCutover, type RestoreConfiguration } from './cutoverRuntime.js'
import { requireMigration } from './errors.js'
import { canonicalDir, copyNodes, requireCapacity, scan, separateRoots } from './inventory.js'
import { isPartialManifest, withVerifiedCandidate, type Manifest } from './package.js'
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

async function strictTargets(roots: RestoreConfiguration, control: string, workspace: string, filename?: string) {
  const { vault, data } = roots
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

export async function checkBrowserRestorePaths(roots: RestoreConfiguration, workspace: string) {
  const control = await configuredRestoreControl(roots)
  requireMigration(control, 'cutover-control-required')
  await strictTargets(roots, control, await canonicalDir(workspace))
}

type CutoverOptions = {
  roots: RestoreConfiguration
  workspace: string
  targetKeyEnv: RestoreKeyEnvironment
  signal: AbortSignal
}

type RestoreResult = { result: 'restored'; activeImages: number; recycledImages: number; schemaVersion: number }
type InstallCandidate<T> = (root: string, manifest: Manifest) => Promise<T>

export async function applyOfflineRestore(options: CutoverOptions & {
  input: string
  password: Buffer
  stoppedAndIsolatedConfirmed: boolean
}): Promise<RestoreResult> {
  requireMigration(options.stoppedAndIsolatedConfirmed, 'cutover-isolation-confirmation-required')
  const input = await realpath(options.input)
  return withCutoverFence(options, input, (workspace, install) =>
    withVerifiedCandidate(input, workspace, options.password, options.signal, install))
}

/** A managed startup may consume a verified candidate under the same
 * offline fence as the CLI. The caller supplies only a private, canonical
 * workspace; the installer rechecks every copied file against the manifest. */
export async function applyVerifiedRestore(options: CutoverOptions, loadCandidate: (workspace: string) =>
  Promise<{ root: string; manifest: Manifest }>): Promise<RestoreResult> {
  return withCutoverFence(options, undefined, async (workspace, install) => {
    const { root, manifest } = await loadCandidate(workspace)
    requireMigration(root.startsWith(workspace + path.sep), 'cutover-candidate-outside-workspace')
    await privateParent(root)
    return install(root, manifest)
  })
}

type InstallReport = Awaited<ReturnType<typeof rebindRestoreRoots>>['report']

async function withCutoverFence(options: CutoverOptions, input: string | undefined,
  candidate: (workspace: string, install: InstallCandidate<InstallReport>) => Promise<InstallReport>): Promise<RestoreResult> {
  const { roots, targetKeyEnv, signal } = options
  const control = await configuredRestoreControl(roots)
  requireMigration(control, 'cutover-control-required')
  const workspace = await canonicalDir(options.workspace)
  await strictTargets(roots, control, workspace, input)
  const keyFile = targetKeyEnv.NUVYN_MASTER_KEY_FILE?.trim()
  if (keyFile) {
    const resolved = await realpath(keyFile)
    for (const root of [roots.vault, roots.data, workspace, control]) separateRoots(root, resolved)
  }

  const external = await acquireVaultWriterOwnership(control)
  const plan = cutoverPlan(control, roots.vault, roots.data)
  const created: string[] = []
  let old: Awaited<ReturnType<typeof acquireInstanceWriterOwnership>> | undefined
  try {
    requireMigration(!await cutoverJournalExists(control), 'cutover-control-already-used')
    // Prove no unfenced application is currently running at these paths.
    await Promise.all([roots.vault, roots.data].map(assertNoPendingCutover))
    old = await acquireInstanceWriterOwnership(roots.vault, roots.data, { refuseExisting: true })
    const report = await candidate(workspace, async (verified, manifest) => {
      requireMigration(!isPartialManifest(manifest), 'partial-package-not-restorable')
      requireMigration(manifest.version === 3 || manifest.version === 5, 'storage-pairing-required')
      const local: RestoreRoots = { vault: path.join(plan.vault.slot, 'incoming'), data: path.join(plan.data.slot, 'incoming') }
      for (const name of ['vault', 'data'] as const) {
        const slot = plan[name].slot
        // Exclusive reservation; never adopt pre-existing candidate/backup paths.
        await mkdir(slot, { mode: 0o700 })
        created.push(slot)
        await mkdir(local[name], { mode: 0o700 })
        const entries = manifest.entries.filter(entry => entry.kind === 'file' && entry.name.startsWith(name + '/'))
        await requireCapacity(local[name], entries.reduce((n, entry) => n + (entry.kind === 'file' ? entry.size : 0), 0))
        const source = path.join(verified, name)
        await copyNodes(source, await scan(source, () => 'keep', signal), local[name], signal)
      }
      const rebound = await rebindRestoreRoots(local, roots.vault, manifest, targetKeyEnv, signal)
      await installCutover(plan, signal, () => verifyInstalledRestore(roots, rebound.entries, rebound.bindings, targetKeyEnv, signal, manifest.pairing, manifest.schemaVersion), async () => {
        // Bootstrap guards while the previous roots are still exclusively
        // owned, then release only the inner ownership records before rename.
        for (const { slot } of [plan.vault, plan.data]) await publishCutoverGuard(slot, PENDING_CUTOVER)
        requireMigration(await old?.release(), 'cutover-target-release-failed')
        old = undefined
      })
      return rebound.report
    })
    requireMigration(await recoverConfiguredCutover(control, roots) === 'committed', 'cutover-not-committed')
    return { result: 'restored', schemaVersion: report.schemaVersion, activeImages: report.activeImages, recycledImages: report.recycledImages }
  } catch (error) {
    if (await cutoverJournalExists(control)) {
      // Do not mutate unknown older work; only reconcile this invocation's
      // signed-off slots. The explicit recovery command handles older work.
      if (created.length === 2) await recoverConfiguredCutover(control, roots)
    } else {
      for (const slot of created) await rm(slot, { recursive: true })
    }
    throw error
  } finally {
    try { if (old) requireMigration(await old.release(), 'cutover-target-release-failed') }
    finally { requireMigration(await external.release(), 'cutover-control-release-failed') }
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
