import { inspectStoragePairing, PAIRING_VAULT_PATH, permitsPairingExport, requireUsablePairing, type PairingIdentity } from './pairing.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { captureSourceMasterKey, type SourceMasterKey } from './sourceMasterKey.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { backupDatabase, backupLiveDatabase, DB_NAME, finalizeSnapshotDatabase, SCHEMA_VERSION, validateDatabase, validatePairingCheckpointDatabase } from './database.js'
import Database, { type Database as DatabaseT } from 'better-sqlite3'
import { instanceWriteBarrier } from './barrier.js'
import type { HiddenDirectoryBinding } from './database.js'
import { requirePairingEligibility } from './pairingEligibility.js'
import { MigrationError, requireMigration } from './errors.js'
import { assertSameScan, canonicalDir, copyNodes, copyOrHash, MAX_BYTES, requireCapacity, scan, separateRoots } from './inventory.js'
import type { Classifier, Entry, Node } from './inventory.js'
import { scanDataIntegrity } from '../dataIntegrity.js'
import { canonicalPartialIssues, requireMigrationEligibility, type PartialIntegrityIssue } from './partialIntegrity.js'

const MASTER_KEY_NAME = '.nuvyn-master-key'
const OWNERSHIP = '.nuvyn/vault-writer.json'
const TAKEOVER = '.nuvyn/vault-writer.takeover'
const exec = promisify(execFile)
const gitDir = '.git/'

export type MigrationSnapshot = {
  schemaVersion: number
  snapshotAt: string
  historyVaultId: string | null
  sourceVaultKey: string
  hiddenDirectoryBindings: HiddenDirectoryBinding[]
  entries: Entry[]
  pairing?: PairingIdentity
  completeness?: 'partial'
  integrity?: { issues: PartialIntegrityIssue[] }
}
export type SnapshotSource = {
  vault: string
  data: string
  /** Pass the explicitly confirmed source values, not the CLI's ambient environment. */
  masterKeyEnv: Pick<NodeJS.ProcessEnv, 'NUVYN_MASTER_KEY' | 'NUVYN_MASTER_KEY_FILE'>
  offlineConfirmed: boolean
}

export function scanSourceVault(vault: string, signal: AbortSignal) {
  return scan(vault, (name, kind) => classifyVault(name, kind, true), signal)
}

function classifyVault(name: string, kind: 'file' | 'directory', source: boolean) {
  if (name === OWNERSHIP && source) return 'exclude'
  requireMigration(name !== TAKEOVER && name !== OWNERSHIP, 'source-owner-state-unresolved')
  const parts = name.split('/')
  requireMigration(!parts.some(p => /(?:^|\.)nuvyn-(?:folder-gate|journal|import|staged|rename|save|remove|delete|quarantine|ref|diary-migration)(?:-|$)/i.test(p)),
    'pending-cross-store-artifact')
  requireMigration(name !== '.git' || kind === 'directory', 'external-git-layout')
  requireMigration(parts.length === 1 || !parts.slice(1).includes('.git'), 'external-git-layout')
  if (name.startsWith(gitDir)) {
    requireMigration(!name.endsWith('.lock') && !name.startsWith('.git/worktrees') && !name.startsWith('.git/modules')
      && !name.endsWith('.promisor') && name !== '.git/shallow' && name !== '.git/info/grafts' && name !== '.git/commondir'
      && name !== '.git/gitdir' && name !== '.git/objects/info/alternates'
      && name !== '.git/objects/info/http-alternates' && name !== '.git/objects/info/commit-lock',
    'external-or-dirty-git-layout')
  }
  if (name.startsWith('.nuvyn/')) {
    requireMigration(name === '.nuvyn/vault-id' || name === PAIRING_VAULT_PATH && kind === 'file' || name === '.nuvyn/attachment-trash'
      || name.startsWith('.nuvyn/attachment-trash/'), 'unclassified-vault-state')
  }
  return 'keep'
}

function classifyData(name: string, kind: 'file' | 'directory', source: boolean) {
  if (source && (name === OWNERSHIP || name === 'cache/tts' || name === DB_NAME + '-shm')) return 'exclude'
  if (source && name === 'cache') return 'keep'
  if (source && name === '.nuvyn' && kind === 'directory') return 'keep'
  if (name === DB_NAME || (source && name === DB_NAME + '-wal') || name === MASTER_KEY_NAME) {
    requireMigration(kind === 'file', 'invalid-data-layout')
    return 'keep'
  }
  const [category, leaf, extra] = name.split('/')
  requireMigration((category === 'assets' || category === 'diary-attachments')
    && (!leaf ? kind === 'directory' : kind === 'file' && !extra), 'unclassified-data-path')
  return 'keep'
}

/** Files copied as Data payload, plus the effective key checked separately by
 * the caller. WAL representation is not part of the logical SQLite state. */
export async function scanAuthoritativeSourceData(data: string, signal: AbortSignal) {
  const nodes = await scan(data, (name, kind) => classifyData(name, kind, true), signal)
  return nodes.filter(n => n.name !== DB_NAME && n.name !== DB_NAME + '-wal' && n.name !== MASTER_KEY_NAME
    && n.name !== '.nuvyn' && n.name !== 'cache')
}

export function classifyPackagePath(name: string, kind: 'file' | 'directory'): 'keep' | 'exclude' {
  if (name === 'vault' || name === 'data') {
    requireMigration(kind === 'directory', 'invalid-data-layout')
    return 'keep'
  }
  requireMigration(name.startsWith('vault/') || name.startsWith('data/'), 'invalid-package-path')
  const split = name.indexOf('/')
  return name.startsWith('vault/') ? classifyVault(name.slice(split + 1), kind, false)
    : classifyData(name.slice(split + 1), kind, false)
}

export async function measureSnapshot(root: string, signal: AbortSignal): Promise<Entry[]> {
  const entries = await scan(root, classifyPackagePath as Classifier, signal)
  const result: Entry[] = []
  for (const node of entries) {
    signal.throwIfAborted()
    result.push(node.kind === 'file' ? await copyOrHash(root, node, signal) : { name: node.name, kind: 'directory' })
  }
  return result
}

export async function validateHistory(root: string, entries: Entry[], signal: AbortSignal) {
  const git = entries.some(e => e.name === 'vault/.git')
  const idEntry = entries.find(e => e.name === 'vault/.nuvyn/vault-id')
  let id: string | null = null
  if (idEntry) {
    requireMigration(idEntry.kind === 'file' && idEntry.size <= 256, 'invalid-history-vault-id')
    const text = await readFile(path.join(root, idEntry.name), 'utf8')
    let raw: { version?: number; id?: string }
    try { raw = JSON.parse(text) }
    catch (error) { throw new MigrationError('invalid-history-vault-id', { cause: error }) }
    requireMigration(raw?.version === 1 && typeof raw.id === 'string'
      && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(raw.id)
      && Object.keys(raw).length === 2, 'invalid-history-vault-id')
    id = raw.id.toLowerCase()
  }
  if (!git) return id
  const config = entries.find(e => e.name === 'vault/.git/config')
  requireMigration(config?.kind === 'file' && config.size <= 64 * 1024, 'invalid-git-configuration')
  const cwd = path.join(root, 'vault')
  // Do not load any external Git config or allow lazy network fetches.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
  const opts = {
    cwd, timeout: 120_000, maxBuffer: 4 * 1024 ** 2, signal,
    env: { ...env, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_PROTOCOL_FROM_USER: '0' },
  }
  try {
    const keys = (await exec('git', ['config', '--file', '.git/config', '--no-includes', '--null', '--name-only', '--list'], opts)).stdout.split('\0').filter(Boolean)
    requireMigration(!keys.some(key => /^include|^extensions\.|^fsck\.|^core\.(?:worktree|bare|fsmonitor|hooksPath)$|\.promisor$/i.test(key)
      && key.toLowerCase() !== 'core.bare'), 'unsupported-git-configuration')
    if (keys.some(k => k.toLowerCase() === 'core.bare')) {
      const bare = (await exec('git', ['config', '--file', '.git/config', '--no-includes', '--bool', '--get-all', 'core.bare'], opts)).stdout.trim()
      requireMigration(bare === 'false', 'unsupported-git-configuration')
    }
    await exec('git', ['--git-dir=.git', '--work-tree=.', 'fsck', '--full', '--strict', '--no-dangling'], opts)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof MigrationError) throw error
    throw new MigrationError('git-history-not-self-contained', { cause: error })
  }
  return id
}

export async function validateSnapshot(root: string, entries: Entry[], sourceVaultKey: string, signal: AbortSignal,
  physical?: { vaultKey: string; vaultNodes: Node[] }, expectedHidden?: HiddenDirectoryBinding[], declaredMissing: PartialIntegrityIssue[] = [], schemaVersion = SCHEMA_VERSION) {
  const hiddenDirectoryBindings = await validateDatabase(path.join(root, 'data'), entries, sourceVaultKey, physical, expectedHidden, declaredMissing, schemaVersion)
  signal.throwIfAborted()
  return { historyVaultId: await validateHistory(root, entries, signal), hiddenDirectoryBindings }
}

/** Estimate the payload size without hashing file contents. The capture path
 * repeats full inventory and capacity checks before publishing anything. */
export async function estimateSnapshotPayloadBytes(vault: string, data: string, signal: AbortSignal): Promise<number> {
  const vaultNodes = await scanSourceVault(vault, signal)
  const dataNodes = await scan(data, (name, kind) => classifyData(name, kind, true), signal)
  const bytes = [...vaultNodes, ...dataNodes].reduce((total, node) => total + (node.kind === 'file' ? Number(node.stat.size) : 0), 0)
  requireMigration(Number.isSafeInteger(bytes) && bytes <= MAX_BYTES, 'size-limit')
  return bytes
}

export async function inspectSnapshotPairing(vault: string, data: string) {
  const db = new Database(path.join(data, DB_NAME), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    return requireUsablePairing(await inspectStoragePairing(db, vault))
  } finally { db.close() }
}

export async function inspectSnapshotIntegrity(vault: string, data: string, vaultKey: string, signal: AbortSignal, expectedSchemaVersion: number) {
  const db = new Database(path.join(data, 'nuvyn.db'), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    return await scanDataIntegrity({ db, vault, data, vaultKey, signal, verifyPhysicalIdentity: false, expectedSchemaVersion })
  } finally {
    db.close()
  }
}

export type LiveSnapshotSource = Omit<SnapshotSource, 'offlineConfirmed'> & SourceMasterKey
type SourceRoots = LiveSnapshotSource
type CaptureGuard = <T>(work: () => Promise<T>) => Promise<T>

export function captureSnapshot(source: SnapshotSource, workspaceJob: string, signal: AbortSignal, onCaptured?: () => void,
  confirmedPartialIssueIds?: readonly string[]) {
  requireMigration(source.offlineConfirmed, 'offline-confirmation-required')
  const { vault, data, masterKeyEnv } = source
  return capture({ vault, data, masterKeyEnv }, workspaceJob, signal, async work => {
    let ownership: Awaited<ReturnType<typeof acquireInstanceWriterOwnership>>
    try {
      ownership = await acquireInstanceWriterOwnership(await canonicalDir(source.vault), await canonicalDir(source.data), { refuseExisting: true })
    } catch {
      throw new MigrationError('source-storage-not-exclusive')
    }
    try { return await work() }
    finally { requireMigration(await ownership.release(), 'source-ownership-release-failed') }
  }, onCaptured, undefined, confirmedPartialIssueIds)
}

/** Development adoption holds both source writer leases until publication,
 * not just while the snapshot is captured. Use the same full validation as
 * export; an incomplete snapshot cannot become writable storage. */
export async function captureDevelopmentAdoptionSnapshot(source: SourceRoots, workspaceJob: string, signal: AbortSignal) {
  const result = await capture(source, workspaceJob, signal, work => work())
  requireMigration(result.manifest.pairing && !result.manifest.completeness && result.manifest.historyVaultId,
    'dev-adoption-source-unverified')
  return result
}

/** The production entry point holds both filesystem leases for its lifetime.
 * A live capture must use that instance's connection, never copy its WAL.
 */
export function captureLiveSnapshot(source: SourceRoots, db: DatabaseT, workspaceJob: string, signal: AbortSignal,
  onSnapshotting: () => void, onCaptured: () => void, confirmedPartialIssueIds?: readonly string[]) {
  return captureWithConnection(source, db, workspaceJob, signal, onSnapshotting, onCaptured, confirmedPartialIssueIds, false)
}

/**
 * Bind reset preparation to the same quiescent interval as its backup. Normal
 * export and its partial-package contract do not change.
 */
export function captureResetLiveSnapshot(
  source: SourceRoots, db: DatabaseT, workspaceJob: string, signal: AbortSignal, recordSource: (keyFingerprint: string) => Promise<void>,
) {
  const guard = connectionGuard(source, db, signal, () => {})
  return capture(source, workspaceJob, signal, guard, undefined, db, undefined, false, recordSource)
}

/** The version-1 package comparison retains package-level validation. */
export function captureLegacyEnrollmentEvidence(source: SourceRoots, db: DatabaseT, workspaceJob: string, signal: AbortSignal) {
  return captureWithConnection(source, db, workspaceJob, signal, () => {}, () => {}, undefined, true)
}

/** Offline evidence, not a package candidate; the caller holds both writer
 * leases and must compare it to a separately trusted checkpoint. */
export async function captureLegacyCheckpointEvidence(source: SourceRoots, db: DatabaseT, workspaceJob: string, signal: AbortSignal) {
  return captureCheckpoint(source, db, workspaceJob, signal, connectionGuard(source, db, signal, () => {}), 'historical-evidence')
}

export function captureOwnerEnrollmentCheckpoint(source: SourceRoots, db: DatabaseT, workspaceJob: string, signal: AbortSignal) {
  return captureCheckpoint(source, db, workspaceJob, signal, connectionGuard(source, db, signal, () => {}), 'owner-enrollment')
}

/** Enrollment commit already holds the write barrier across both evidence
 * collection and journal publication. Acquiring it again would self-deadlock. */
export function captureQuiescedOwnerEnrollmentCheckpoint(source: SourceRoots, db: DatabaseT, workspaceJob: string, signal: AbortSignal) {
  return captureCheckpoint(source, db, workspaceJob, signal, async work => {
    requireMigration(await realpath(db.name) === path.join(await canonicalDir(source.data), DB_NAME), 'incorrect-live-database')
    return work()
  }, 'owner-enrollment')
}

async function captureCheckpoint(source: SourceRoots, db: DatabaseT, workspaceJob: string, signal: AbortSignal,
  guard: CaptureGuard, scope: Parameters<typeof requirePairingEligibility>[1]) {
  const storage = await captureStorage(source, workspaceJob, signal, guard, db)
  const { root, vaultKey, vaultNodes, verifySourceUnchanged } = storage
  const schemaVersion = await finalizeSnapshotDatabase(path.join(root, 'data', DB_NAME), true)
  requireMigration(!await inspectSnapshotPairing(path.join(root, 'vault'), path.join(root, 'data')), 'storage-pairing-not-unpaired')
  const entries = await measureSnapshot(root, signal)
  const integrity = await inspectSnapshotIntegrity(path.join(root, 'vault'), path.join(root, 'data'), vaultKey, signal, schemaVersion)
  const { missing, legacyDiaryRegistrations } = requirePairingEligibility(integrity, scope)
  const hiddenDirectoryBindings = await validatePairingCheckpointDatabase(path.join(root, 'data'), entries,
    { vaultKey, vaultNodes }, missing, schemaVersion, legacyDiaryRegistrations)
  const historyVaultId = await validateHistory(root, entries, signal)
  return { root, entries, integrity, schemaVersion, vaultKey, historyVaultId, hiddenDirectoryBindings, verifySourceUnchanged }
}

function connectionGuard(source: SourceRoots, db: DatabaseT, signal: AbortSignal, onSnapshotting: () => void): CaptureGuard {
  const drainDeadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)])
  return async work => {
    try {
      return await instanceWriteBarrier.freeze(drainDeadline, async () => {
        requireMigration(await realpath(db.name) === path.join(await canonicalDir(source.data), DB_NAME), 'incorrect-live-database')
        onSnapshotting()
        return work()
      })
    } catch (error) {
      if (!signal.aborted && drainDeadline.aborted && error === drainDeadline.reason) {
        throw new MigrationError('instance-drain-timeout')
      }
      throw error
    }
  }
}

function captureWithConnection(source: SourceRoots, db: DatabaseT, workspaceJob: string, signal: AbortSignal,
  onSnapshotting: () => void, onCaptured: () => void, confirmedPartialIssueIds: readonly string[] | undefined,
  legacyEvidence: boolean) {
  return capture(source, workspaceJob, signal, connectionGuard(source, db, signal, onSnapshotting),
    onCaptured, db, confirmedPartialIssueIds, legacyEvidence)
}

async function captureStorage(source: SourceRoots, workspaceJob: string, signal: AbortSignal, guard: CaptureGuard, liveDb?: DatabaseT, observeSource?: (keyFingerprint: string) => Promise<void>) {
  const job = await canonicalDir(workspaceJob)
  const vault = await canonicalDir(source.vault)
  const data = await canonicalDir(source.data)
  separateRoots(vault, data)
  separateRoots(vault, job)
  separateRoots(data, job)
  const vaultKey = attachmentVaultKey(source.vault)
  const root = path.join(job, 'snapshot')
  const rawDb = path.join(job, 'sqlite-source')
  await mkdir(root, { mode: 0o700 })
  for (const name of ['data', 'vault']) await mkdir(path.join(root, name), { mode: 0o700 })
  const vClass: Classifier = (name, kind) => classifyVault(name, kind, true)
  const dClass: Classifier = (name, kind) => classifyData(name, kind, true)
  const { vaultNodes, snapshotAt, verifySourceUnchanged } = await guard(async () => {
    signal.throwIfAborted()
    const rootGenerations = async (): Promise<Node[]> => Promise.all([vault, data].map(async name =>
      ({ name, kind: 'directory', stat: await lstat(name, { bigint: true }) })))
    const beforeRoots = await rootGenerations()
    const vaultNodes = await scan(vault, vClass, signal)
    const dataNodes = await scan(data, dClass, signal)
    const bytes = [...vaultNodes, ...dataNodes].reduce((sum, n) => sum + (n.kind === 'file' ? Number(n.stat.size) : 0), 0)
    requireMigration(bytes <= MAX_BYTES, 'size-limit')
    const databaseCopy = dataNodes.filter(n => n.name === DB_NAME || n.name === DB_NAME + '-wal')
    requireMigration(databaseCopy.some(n => n.name === DB_NAME && n.kind === 'file'), 'source-database-missing')
    await requireCapacity(job, bytes + databaseCopy.reduce((sum, n) => sum + Number(n.stat.size), 0) + 32 * 1024 ** 2)
    const snapshotDb = path.join(root, 'data', DB_NAME)
    if (liveDb) {
      await backupLiveDatabase(liveDb, snapshotDb, signal)
    } else {
      await mkdir(rawDb, { mode: 0o700 })
      await copyNodes(data, databaseCopy, rawDb, signal)
      await backupDatabase(path.join(rawDb, DB_NAME), snapshotDb, signal)
      await rm(rawDb, { recursive: true })
    }
    await copyNodes(data, dataNodes.filter(n => n.name !== DB_NAME && n.name !== DB_NAME + '-wal'
      && n.name !== MASTER_KEY_NAME && n.name !== '.nuvyn' && n.name !== 'cache'), path.join(root, 'data'), signal)
    await copyNodes(vault, vaultNodes, path.join(root, 'vault'), signal)
    const keyNode = dataNodes.find(n => n.name === MASTER_KEY_NAME)
    requireMigration(!keyNode || keyNode.stat.size <= 1024n, 'invalid-master-key-source')
    const keySource = captureSourceMasterKey(source, data)
    const { key } = keySource
    try {
      if (key) await writeFile(path.join(root, 'data', MASTER_KEY_NAME), key.toString('base64') + '\n', { mode: 0o600, flag: 'wx' })
    } finally {
      key?.fill(0)
    }
    const verifySourceUnchanged = async () => {
      assertSameScan(dataNodes, await scan(data, dClass, signal))
      assertSameScan(vaultNodes, await scan(vault, vClass, signal))
      assertSameScan(beforeRoots, await rootGenerations())
      keySource.assertUnchanged()
    }
    await observeSource?.(keySource.fingerprint)
    await verifySourceUnchanged()
    return { vaultNodes, snapshotAt: new Date().toISOString(), verifySourceUnchanged }
  })
  return { root, vaultKey, vaultNodes, snapshotAt, verifySourceUnchanged }
}

async function capture(source: SourceRoots, workspaceJob: string, signal: AbortSignal,
  guard: CaptureGuard, onCaptured?: () => void, liveDb?: DatabaseT, confirmedPartialIssueIds?: readonly string[],
  legacyEvidence = false, observeSource?: (keyFingerprint: string) => Promise<void>): Promise<{root: string; manifest: MigrationSnapshot; verifySourceUnchanged: () => Promise<void>}> {
  const { root, vaultKey, vaultNodes, snapshotAt, verifySourceUnchanged } = await captureStorage(source, workspaceJob, signal, guard, liveDb, observeSource)
  onCaptured?.()
  signal.throwIfAborted()
  const schemaVersion = await finalizeSnapshotDatabase(path.join(root, 'data', DB_NAME))
  const pairing = await inspectSnapshotPairing(path.join(root, 'vault'), path.join(root, 'data'))
  const entries = await measureSnapshot(root, signal)
  const integrity = await inspectSnapshotIntegrity(path.join(root, 'vault'), path.join(root, 'data'), vaultKey, signal, schemaVersion)
  const { allowedMissing } = requireMigrationEligibility(integrity)
  const partialIssues = canonicalPartialIssues(allowedMissing)
  const partialIds = allowedMissing.map(issue => issue.id).sort()
  if (partialIssues.length) {
    const approved = [...new Set(confirmedPartialIssueIds ?? [])].sort()
    requireMigration(approved.length === partialIds.length && approved.every((id, index) => id === partialIds[index]),
      confirmedPartialIssueIds?.length ? 'migration-preflight-changed' : 'migration-partial-confirmation-required')
  } else {
    requireMigration(!confirmedPartialIssueIds?.length, 'migration-preflight-changed')
  }
  const declaredMissing = partialIssues
  const { historyVaultId, hiddenDirectoryBindings } = await validateSnapshot(root, entries, vaultKey, signal,
    { vaultKey, vaultNodes }, undefined, declaredMissing, schemaVersion)
  requireMigration(legacyEvidence || permitsPairingExport(pairing ? 'paired' : 'unpaired',
    declaredMissing.length ? 'partial' : 'complete'), 'storage-pairing-required')
  return { root, verifySourceUnchanged, manifest: {
    schemaVersion, snapshotAt, historyVaultId, sourceVaultKey: vaultKey,
    hiddenDirectoryBindings, entries, ...(pairing ? { pairing } : {}),
    ...(declaredMissing.length ? { completeness: 'partial' as const, integrity: { issues: declaredMissing } } : {}),
  } }
}
