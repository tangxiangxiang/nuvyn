import { lstat, mkdir, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { applyVerifiedRestore, checkBrowserRestorePaths } from './cutover.js'
import { cutoverSlot } from './cutoverGate.js'
import { cutoverJournalExists, publishRestoreRecord, readRestoreRecord, syncRestoreCandidate, syncRestoreDirectory } from './cutoverJournal.js'
import { recoverConfiguredCutover, type RestoreConfiguration } from './cutoverRuntime.js'
import { requireMigration } from './errors.js'
import { MAX_MANIFEST_BYTES, requireCapacity } from './inventory.js'
import { acquireOnlineWorkspace } from './onlineWorkspace.js'
import { isPartialManifest, checkedManifest, verifyBrowserCandidate, type Manifest } from './package.js'
import { checkTargetKey, type RestoreKeyEnvironment } from './restore.js'

const MANIFEST = 'verified-manifest.json'
const CONFIRMED = 'confirmed.json'
const RESULT = 'restore-result.json'
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

type Workspace = Awaited<ReturnType<typeof acquireOnlineWorkspace>>
type Target = RestoreConfiguration & { control: string }
type TargetGenerations = [string, string, string]
type Marker = { id: string; packageId: string; roots: TargetGenerations }
type RetiredReset = { id: string; kind: 'reset' }
export type BrowserRestoreResult = { id: string; outcome: 'restored' | 'reset' | 'rolled-back' | 'failed' }

async function readMarker(workspace: Workspace): Promise<Marker | RetiredReset | undefined> {
  const raw = await readRestoreRecord(workspace.job, CONFIRMED, 4096)
  if (!raw) return
  const value = JSON.parse(raw)
  if (value?.kind === 'reset') {
    requireMigration(typeof value.id === 'string' && UUID.test(value.id), 'restore-confirmation-invalid')
    return { id: value.id, kind: 'reset' }
  }
  requireMigration(value?.kind === undefined, 'restore-confirmation-invalid')
  const marker = value as Partial<Marker>
  requireMigration(marker && typeof marker.id === 'string' && UUID.test(marker.id)
    && typeof marker.packageId === 'string' && Array.isArray(marker.roots), 'restore-confirmation-invalid')
  return marker as Marker
}

async function readResult(workspace: Workspace): Promise<BrowserRestoreResult | undefined> {
  const raw = await readRestoreRecord(workspace.root, RESULT, 4096)
  if (!raw) return
  const result = JSON.parse(raw) as Partial<BrowserRestoreResult>
  requireMigration(result && typeof result.id === 'string' && UUID.test(result.id)
    && (result.outcome === 'restored' || result.outcome === 'reset' || result.outcome === 'rolled-back' || result.outcome === 'failed'), 'restore-result-invalid')
  return result as BrowserRestoreResult
}

async function rememberResult(workspace: Workspace, result: BrowserRestoreResult, preserveWorkspace = false) {
  const prior = await readResult(workspace)
  if (!prior) await publishRestoreRecord(workspace.root, RESULT, JSON.stringify(result))
  else requireMigration(prior.id === result.id && prior.outcome === result.outcome, 'restore-result-conflict')
  if (!preserveWorkspace) await workspace.clean()
  return result
}

async function targetGenerations({ vault, data, control }: Target): Promise<TargetGenerations> {
  return Promise.all([vault, data, control].map(async directory => {
    const stat = await lstat(directory, { bigint: true })
    requireMigration(stat.isDirectory() && stat.uid === BigInt(process.getuid!())
      && await realpath(directory) === directory && stat.ino > 0n && stat.birthtimeNs > 0n, 'restore-target-changed')
    return [stat.dev, stat.ino, stat.birthtimeNs].join(':')
  })) as Promise<TargetGenerations>
}

async function refuseRetiredResetArtifacts(workspace: Workspace) {
  // Old browsers may have prepared an encrypted backup without confirming a
  // reset. Never discard it as abandoned import workspace data.
  for (const name of ['before-reset.nuvyn', 'reset-candidate']) {
    const stat = await lstat(path.join(workspace.job, name)).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    requireMigration(!stat, 'retired-reset-artifacts-present')
  }
}

export async function retainedCutover(target: Target) {
  if (await cutoverJournalExists(target.control)) return true
  for (const root of [target.vault, target.data]) {
    const slot = await lstat(cutoverSlot(root)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (slot) return true
  }
  return false
}

export async function reserveBrowserRestore(workDir: string, target: Target) {
  await checkBrowserRestorePaths(target, workDir)
  // Hold one separate job lease across upload, review, and confirmation.
  const workspace = await acquireOnlineWorkspace(workDir, target, 'restore')
  try {
    requireMigration(!await retainedCutover(target), 'cutover-control-already-used')
    // Do not discard a confirmed handoff because another upload arrived.
    requireMigration(!await readRestoreRecord(workspace.job, CONFIRMED, 4096), 'migration-job-busy')
    await refuseRetiredResetArtifacts(workspace)
    await workspace.clean()
    await rm(path.join(workspace.root, RESULT), { force: true })
    await mkdir(workspace.job, { mode: 0o700 })
    await syncRestoreDirectory(workspace.root)
    return { workspace, generations: await targetGenerations(target) }
  } catch (error) {
    await workspace.release()
    throw error
  }
}

export async function stageBrowserRestore(workspace: Workspace, filename: string, password: Buffer,
  target: RestoreConfiguration, targetKeyEnv: RestoreKeyEnvironment, signal: AbortSignal): Promise<Manifest> {
  const manifest = await verifyBrowserCandidate(filename, workspace.job, password, signal)
  const root = path.join(workspace.job, 'validated')
  if (!isPartialManifest(manifest)) {
    checkTargetKey(path.join(root, 'data'), targetKeyEnv)
    for (const name of ['vault', 'data'] as const) {
      const needed = manifest.entries.reduce((n, entry) =>
        n + (entry.kind === 'file' && entry.name.startsWith(name + '/') ? entry.size : 0), 0)
      await requireCapacity(path.dirname(target[name]), needed)
    }
  }
  await rm(filename)
  await syncRestoreCandidate(root, signal)
  const body = JSON.stringify(manifest)
  requireMigration(Buffer.byteLength(body) <= MAX_MANIFEST_BYTES, 'manifest-size-limit')
  await publishRestoreRecord(workspace.job, MANIFEST, body)
  return manifest
}

export async function confirmBrowserRestore(workspace: Workspace, target: Target, generations: TargetGenerations,
  id: string, packageId: string, signal: AbortSignal): Promise<void> {
  requireMigration(!await retainedCutover(target), 'cutover-control-already-used')
  const body = await readRestoreRecord(workspace.job, MANIFEST, MAX_MANIFEST_BYTES)
  requireMigration(body, 'restore-confirmation-invalid')
  const manifest = checkedManifest(Buffer.from(body))
  requireMigration(!isPartialManifest(manifest), 'partial-package-not-restorable')
  requireMigration(manifest.version === 3 || manifest.version === 5, 'storage-pairing-required')
  requireMigration(manifest.packageId === packageId, 'restore-confirmation-invalid')
  requireMigration(JSON.stringify(await targetGenerations(target)) === JSON.stringify(generations), 'restore-target-changed')
  signal.throwIfAborted()
  const marker = JSON.stringify({ id, packageId, roots: generations } satisfies Marker)
  await publishRestoreRecord(workspace.job, CONFIRMED, marker)
}

function isRetiredReset(marker: Marker | RetiredReset): marker is RetiredReset {
  return 'kind' in marker
}

export async function runConfirmedBrowserRestore(workDir: string, target: Target, targetKeyEnv: RestoreKeyEnvironment) {
  const workspace = await acquireOnlineWorkspace(workDir, target, 'restore')
  try {
    const marker = await readMarker(workspace)
    if (!marker) {
      await refuseRetiredResetArtifacts(workspace)
      await workspace.clean() // Expired/unconfirmed work cannot survive a restart.
      return await readResult(workspace)
    }
    const prior = await readResult(workspace)
    if (prior?.id === marker.id) {
      if (!isRetiredReset(marker)) await workspace.clean()
      return prior
    }
    // A durable cutover journal always owns recovery. Never replay the
    // browser job over it, including if the process exited before reporting.
    if (await cutoverJournalExists(target.control)) return 'recover-journal' as const
    // A retired reset without a durable swap must never be started by the
    // importer. Leave its folder intact for explicit operator recovery.
    requireMigration(!isRetiredReset(marker), 'retired-reset-confirmation')
    let admitted = false
    try {
      await applyVerifiedRestore({
        generationId: marker.id, roots: target, workspace: workspace.root, targetKeyEnv, signal: AbortSignal.timeout(30 * 60_000),
      }, async () => {
        admitted = true
        requireMigration(JSON.stringify(await targetGenerations(target)) === JSON.stringify(marker.roots), 'restore-target-changed')
        const body = await readRestoreRecord(workspace.job, MANIFEST, MAX_MANIFEST_BYTES)
        requireMigration(body, 'restore-confirmation-invalid')
        const manifest = checkedManifest(Buffer.from(body))
        requireMigration(manifest.packageId === marker.packageId, 'restore-confirmation-invalid')
        return { root: path.join(workspace.job, 'validated'), manifest }
      })
    } catch (error) {
      if (await cutoverJournalExists(target.control)) return 'recover-journal' as const
      if (!admitted) throw error // A competing writer or unsafe mount must remain blocked.
      return await rememberResult(workspace, { id: marker.id, outcome: 'failed' })
    }
    return await rememberResult(workspace, { id: marker.id, outcome: 'restored' })
  } finally {
    await workspace.release()
  }
}

export async function finalizeBrowserRestoreRecovery(workDir: string, target: Target) {
  const workspace = await acquireOnlineWorkspace(workDir, target, 'restore')
  try {
    // Caller has already acquired the instance fence and primary recovery.
    const marker = await readMarker(workspace)
    requireMigration(marker, 'restore-confirmation-invalid')
    const resolved = await recoverConfiguredCutover(target.control, target)
    requireMigration(resolved, 'cutover-journal-missing')
    return await rememberResult(workspace, { id: marker.id, outcome: resolved === 'committed' ? (isRetiredReset(marker) ? 'reset' : 'restored') : 'rolled-back' }, isRetiredReset(marker))
  } finally { await workspace.release() }
}
