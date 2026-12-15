import { missingResourceInventoryPath } from './resourceInventoryPath.js'
import { assertPackagePairing, isPairingIdentity, type PairingIdentity } from './pairing.js'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, open, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { extract, pack } from 'tar-stream'
import type { Headers } from 'tar-stream'
import { authenticateArchive, encryptArchive, MAX_ENVELOPE_BYTES } from './envelope.js'
import { rebindStagedSnapshot, type RestoreReport, type RestoreKeyEnvironment } from './restore.js'
import { supportsMigrationSchemaVersion } from '../databaseSchema.js'
import { validateArchivedPairingCheckpointDatabase } from './database.js'
import { MAX_BYTES, MAX_ENTRIES, MAX_MANIFEST_BYTES, canonicalDir, portableKey, requireCapacity, safeName, separateRoots } from './inventory.js'
import { MigrationError, requireMigration } from './errors.js'
import { type captureOwnerEnrollmentCheckpoint, captureSnapshot, classifyPackagePath, inspectSnapshotIntegrity, inspectSnapshotPairing, validateHistory, validateSnapshot } from './snapshot.js'
import { requirePairingEligibility } from './pairingEligibility.js'
import type { DataIntegrityReport } from '../../shared/dataIntegrity.js'
import type { MigrationSnapshot, SnapshotSource } from './snapshot.js'
import {
  canonicalPartialIssues, requireMigrationEligibility, samePartialIssues,
  type PartialIntegrityIssue,
} from './partialIntegrity.js'

const FORMAT = 'nuvyn-instance'
type ManifestBase = Omit<MigrationSnapshot, 'completeness' | 'integrity' | 'pairing'> & { format: typeof FORMAT; packageId: string }
type CompleteManifest = (ManifestBase & { version: 1; pairing?: never })
  | (ManifestBase & { version: 3 | 5; pairing: PairingIdentity })
type PartialManifest = ManifestBase & { completeness: 'partial'; integrity: { issues: PartialIntegrityIssue[] } } &
  ({ version: 2; pairing?: never } | { version: 4 | 6; pairing: PairingIdentity })
export type Manifest = CompleteManifest | PartialManifest

export function isPartialManifest(manifest: Manifest): manifest is PartialManifest {
  return manifest.version === 2 || manifest.version === 4 || manifest.version === 6
}

function checkedPartialIssues(value: unknown): value is { issues: PartialIntegrityIssue[] } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const integrity = value as { issues?: unknown }
  if (Object.keys(value).length !== 1 || !Array.isArray(integrity.issues) || integrity.issues.length > MAX_ENTRIES) return false
  const issues = integrity.issues as unknown[]
  if (!issues.every(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const issue = item as Record<string, unknown>
    return Object.keys(issue).length === 3 && typeof issue.domain === 'string'
      && typeof issue.code === 'string' && typeof issue.resource === 'string'
    && Boolean(partialIssuePath(issue as unknown as PartialIntegrityIssue))
  })) return false
  const canonical = canonicalPartialIssues(issues as PartialIntegrityIssue[])
  return JSON.stringify(canonical) === JSON.stringify(issues)
}

function partialIssuePath(issue: PartialIntegrityIssue): string | undefined {
  return missingResourceInventoryPath(issue)
}

export function checkedManifest(input: Buffer): Manifest {
  const json = new TextDecoder('utf-8', { fatal: true }).decode(input)
  const parsed = JSON.parse(json) as Partial<Manifest>
  requireMigration(JSON.stringify(parsed) === json, 'noncanonical-package-manifest')
  const baseKeys = ['format', 'version', 'schemaVersion', 'packageId', 'snapshotAt', 'sourceVaultKey', 'historyVaultId', 'hiddenDirectoryBindings', 'entries']
  const ownerEnrolled = parsed.version === 5 || parsed.version === 6
  const paired = ownerEnrolled || parsed.version === 3 || parsed.version === 4
  const partial = (parsed.version === 2 || parsed.version === 4 || parsed.version === 6) && parsed.completeness === 'partial' && checkedPartialIssues(parsed.integrity)
  const complete = (parsed.version === 1 || parsed.version === 3 || parsed.version === 5) && !('completeness' in parsed) && !('integrity' in parsed)
  requireMigration(parsed?.format === FORMAT && (complete || partial) && supportsMigrationSchemaVersion(parsed.schemaVersion)
    && typeof parsed.packageId === 'string' && /^[a-f0-9-]{36}$/.test(parsed.packageId)
    && typeof parsed.snapshotAt === 'string' && Number.isFinite(Date.parse(parsed.snapshotAt))
    && typeof parsed.sourceVaultKey === 'string' && /^[a-f0-9]{64}$/.test(parsed.sourceVaultKey)
    && (parsed.historyVaultId === null || typeof parsed.historyVaultId === 'string' && /^[a-f0-9-]{36}$/.test(parsed.historyVaultId))
    && Array.isArray(parsed.hiddenDirectoryBindings) && parsed.hiddenDirectoryBindings.length <= MAX_ENTRIES
    && Array.isArray(parsed.entries) && parsed.entries.length <= MAX_ENTRIES
    && (paired ? isPairingIdentity(parsed.pairing) && (parsed.pairing.origin === 'owner-enrolled') === ownerEnrolled : !('pairing' in parsed))
    && Object.keys(parsed).every(key => baseKeys.includes(key) || paired && key === 'pairing' || partial && (key === 'completeness' || key === 'integrity'))
    && (complete || partial),
  'invalid-package-manifest')
  checkEntryInventory(parsed.entries)
  return parsed as Manifest
}

function checkEntryInventory(entries: Manifest['entries']): void {
  let bytes = 0
  const seen = new Set<string>()
  const directories = new Set<string>()
  for (const entry of entries) {
    requireMigration(entry && typeof entry.name === 'string' && (entry.kind === 'file' || entry.kind === 'directory'), 'invalid-package-manifest')
    safeName(entry.name)
    classifyPackagePath(entry.name, entry.kind)
    const key = portableKey(entry.name)
    requireMigration(!seen.has(key), 'duplicate-package-path')
    seen.add(key)
    const parent = path.posix.dirname(entry.name)
    requireMigration(parent === '.' || directories.has(parent), 'missing-package-parent')
    if (entry.kind === 'file') {
      requireMigration(Object.keys(entry).length === 4 && Number.isSafeInteger(entry.size) && entry.size >= 0
        && typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256), 'invalid-package-manifest')
      bytes += entry.size
      requireMigration(bytes <= MAX_BYTES, 'archive-size-limit')
    } else {
      requireMigration(Object.keys(entry).length === 2, 'invalid-package-manifest')
      directories.add(entry.name)
    }
  }
  requireMigration(directories.has('vault') && directories.has('data'), 'missing-package-root')
}

function tarArchive<M extends Pick<Manifest, 'entries'>>(root: string, manifest: M, signal: AbortSignal,
  check: (input: Buffer) => M): Readable {
  const tar = pack()
  const encoded = Buffer.from(JSON.stringify(manifest))
  requireMigration(encoded.length <= MAX_MANIFEST_BYTES, 'manifest-size-limit')
  check(encoded)
  const add = (header: Headers, data?: Buffer) => new Promise<void>((resolve, reject) => {
    const done = (err?: Error | null) => err ? reject(err) : resolve()
    if (data) tar.entry(header, data, done)
    else tar.entry(header, done)
  })
  void (async () => {
    await add({ name: 'manifest.json', type: 'file', mode: 0o600, size: encoded.length }, encoded)
    for (const e of manifest.entries) {
      signal.throwIfAborted()
      if (e.kind === 'directory') await add({ name: e.name, type: 'directory', mode: 0o700, size: 0 })
      else await pipeline(createReadStream(path.join(root, e.name)),
        tar.entry({ name: e.name, size: e.size, type: 'file', mode: 0o600 }), { signal })
    }
    tar.finalize()
  })().catch(error => tar.destroy(error))
  return tar
}

function tarSize(block: Buffer): number {
  const size = block.subarray(124, 136)
  if (size[0] === 0x80) {
    const value = BigInt('0x' + size.subarray(1).toString('hex'))
    requireMigration(value <= BigInt(MAX_BYTES), 'archive-size-limit')
    return Number(value)
  }
  const octal = size.toString('ascii').replace(/\0.*$/s, '').trim()
  requireMigration(/^[0-7]{1,11}$/.test(octal), 'invalid-tar-header')
  return Number.parseInt(octal, 8)
}

/** Apply caps before tar-stream can buffer extension headers; require canonical end-of-archive. */
async function checkTarFraming(filename: string, signal: AbortSignal): Promise<void> {
  const fd = await open(filename, 'r')
  try {
    const bytes = (await fd.stat()).size
    requireMigration(bytes <= MAX_BYTES && bytes % 512 === 0, 'invalid-tar-size')
    const block = Buffer.alloc(512)
    const empty = Buffer.alloc(512)
    let position = 0
    let metadata = false
    let headers = 0
    for (;;) {
      signal.throwIfAborted()
      requireMigration(++headers <= MAX_ENTRIES * 2 + 4 && position + 512 <= bytes
        && (await fd.read(block, 0, 512, position)).bytesRead === 512, 'invalid-tar-framing')
      position += 512
      if (block.equals(empty)) {
        requireMigration(!metadata && position + 512 === bytes
          && (await fd.read(block, 0, 512, position)).bytesRead === 512 && block.equals(empty), 'invalid-tar-terminator')
        return
      }
      requireMigration(block.subarray(257, 262).toString('ascii') === 'ustar', 'invalid-tar-header')
      const type = block[156]!
      const size = tarSize(block)
      if (type === 120) { // local PAX extension, only path allowed downstream
        requireMigration(!metadata && size > 0 && size <= 4096, 'invalid-tar-extension')
        metadata = true
      } else {
        requireMigration(type === 48 || type === 53 && size === 0, 'unsupported-tar-entry')
        metadata = false
      }
      position += Math.ceil(size / 512) * 512
    }
  } finally {
    await fd.close()
  }
}

async function unpackArchive<M extends Pick<Manifest, 'entries'>>(filename: string, root: string, signal: AbortSignal,
  check: (input: Buffer) => M): Promise<M> {
  await checkTarFraming(filename, signal)
  const parser = extract()
  let manifest: M | undefined
  let cursor = 0
  parser.on('entry', (header, stream, next) => {
    void (async () => {
      signal.throwIfAborted()
      const pax = (header as Headers & { pax?: Record<string, string> }).pax
      requireMigration(!header.linkname && (!pax || Object.keys(pax).every(key => key === 'path')), 'invalid-tar-extension')
      if (!manifest) {
        requireMigration(header.name === 'manifest.json' && header.type === 'file' && header.size
          && header.size <= MAX_MANIFEST_BYTES, 'invalid-package-manifest')
        const blocks: Buffer[] = []
        let size = 0
        for await (const chunk of stream) {
          size += chunk.length
          requireMigration(size <= MAX_MANIFEST_BYTES, 'manifest-size-limit')
          blocks.push(chunk)
        }
        requireMigration(size === header.size, 'invalid-package-manifest')
        manifest = check(Buffer.concat(blocks))
        return
      }
      const e = manifest.entries[cursor++]
      requireMigration(e && e.name === header.name && e.kind === header.type, 'unexpected-package-entry')
      const target = path.join(root, e.name)
      if (e.kind === 'directory') {
        requireMigration(header.size === 0, 'unexpected-package-entry')
        await mkdir(target, { mode: 0o700 })
        stream.resume()
        return
      }
      requireMigration(e.size === header.size, 'package-entry-size-mismatch')
      const hash = createHash('sha256')
      const hashing = new Transform({ transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk)
        done(null, chunk)
      } })
      await pipeline(stream, hashing, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal })
      requireMigration(hash.digest('hex') === e.sha256, 'package-checksum-mismatch')
    })().then(() => next(), next)
  })
  await pipeline(createReadStream(filename), parser, { signal })
  requireMigration(manifest && cursor === manifest.entries.length, 'missing-package-entry')
  return manifest
}

async function privateJob<T>(workspace: string, task: (directory: string) => Promise<T>, retainOnSuccess = false): Promise<T> {
  const stat = await lstat(workspace)
  requireMigration(process.platform === 'win32' || (stat.mode & 0o022) === 0
    && (process.getuid === undefined || stat.uid === process.getuid()), 'unsafe-staging-parent')
  const directory = await mkdtemp(path.join(workspace, 'nuvyn-migration-'))
  let retained = false
  try {
    await chmod(directory, 0o700)
    const result = await task(directory)
    retained = retainOnSuccess
    return result
  } finally {
    if (!retained) await rm(directory, { recursive: true, force: true })
  }
}

async function authenticateAndUnpack<M extends Pick<Manifest, 'entries'>>(filename: string, job: string,
  password: Buffer, signal: AbortSignal, root: string, check: (input: Buffer) => M) {
  const size = (await lstat(filename)).size
  requireMigration(size <= MAX_ENVELOPE_BYTES, 'invalid-package-size')
  await requireCapacity(job, 2 * size + 32 * 1024 ** 2)
  const archive = path.join(job, 'authenticated.tar')
  await mkdir(root, { mode: 0o700 })
  await authenticateArchive(filename, archive, password, signal)
  const manifest = await unpackArchive(archive, root, signal, check)
  await rm(archive)
  return manifest
}

async function verifyInJob(filename: string, job: string, password: Buffer, signal: AbortSignal,
  root = path.join(job, 'validated')): Promise<Manifest> {
  const manifest = await authenticateAndUnpack(filename, job, password, signal, root, checkedManifest)
  const pairing = await inspectSnapshotPairing(path.join(root, 'vault'), path.join(root, 'data'))
  assertPackagePairing(pairing, manifest.pairing)
  const declaredMissing = isPartialManifest(manifest) ? manifest.integrity.issues : []
  const report = await inspectSnapshotIntegrity(path.join(root, 'vault'), path.join(root, 'data'), manifest.sourceVaultKey, signal, manifest.schemaVersion)
  const eligibility = requireMigrationEligibility(report)
  if (isPartialManifest(manifest)) {
    requireMigration(eligibility.partialExportAvailable && samePartialIssues(eligibility.allowedMissing, declaredMissing),
      'partial-integrity-manifest-mismatch')
  } else {
    requireMigration(eligibility.completeExportAvailable, 'declared-resource-missing')
  }
  const { historyVaultId } = await validateSnapshot(root, manifest.entries, manifest.sourceVaultKey, signal,
    undefined, manifest.hiddenDirectoryBindings, declaredMissing, manifest.schemaVersion)
  requireMigration(historyVaultId === manifest.historyVaultId, 'history-vault-id-mismatch')
  return manifest
}

export async function withVerifiedCandidate<T>(
  filename: string, workspace: string, password: Buffer, signal: AbortSignal,
  consume: (root: string, manifest: Manifest) => Promise<T>,
): Promise<T> {
  return privateJob(await canonicalDir(workspace), async job => {
    const root = path.join(job, 'validated')
    const manifest = await verifyInJob(filename, job, password, signal, root)
    return consume(root, manifest)
  })
}

/** Caller owns the exclusively reserved private job and disposes it on failure. */
export function verifyBrowserCandidate(filename: string, job: string, password: Buffer, signal: AbortSignal): Promise<Manifest> {
  return verifyInJob(filename, job, password, signal)
}

export async function verifyPackage(filename: string, workspace: string, password: Buffer, signal: AbortSignal): Promise<Manifest> {
  return privateJob(await canonicalDir(workspace), job => verifyInJob(filename, job, password, signal))
}

/** Extract only to a fresh private job and leave there on success. This cannot
 * replace either live root; moving the candidate invalidates its path binding. */
export async function stageRestorePackage(filename: string, workspace: string, password: Buffer, signal: AbortSignal,
  targetKeyEnv: RestoreKeyEnvironment): Promise<RestoreReport | PartialPackageStageReport> {
  const parent = await canonicalDir(workspace)
  // Deliberately require a dedicated, empty directory. Neither existing Vault,
  // Data nor an earlier candidate can become the extraction destination.
  requireMigration((await readdir(parent)).length === 0, 'restore-staging-not-empty')
  return privateJob(parent, async job => {
    const root = path.join(job, 'candidate')
    const manifest = await verifyInJob(filename, job, password, signal, root)
    if (isPartialManifest(manifest)) {
      return {
        result: 'partial-package-staged',
        directory: root,
        completeness: 'partial',
        issues: manifest.integrity.issues,
      }
    }
    return rebindStagedSnapshot(root, manifest, targetKeyEnv, signal)
  }, true)
}

type ExportOptions = { workspace: string; output: string; password: Buffer; signal: AbortSignal }
type PreparedCapture = (job: string, confirmedPartialIssueIds?: readonly string[]) => ReturnType<typeof captureSnapshot>
export type PartialPackageStageReport = {
  result: 'partial-package-staged'
  directory: string
  completeness: 'partial'
  issues: PartialIntegrityIssue[]
}

export function exportPackage(options: ExportOptions & { source: SnapshotSource; onCaptured?: () => void; confirmedPartialIssueIds?: readonly string[] }): Promise<Manifest> {
  return exportCapturedPackage(options, options.source,
    (job, confirmed) => captureSnapshot(options.source, job, options.signal, options.onCaptured, confirmed),
    undefined, undefined, options.confirmedPartialIssueIds)
}

export async function exportCapturedPackage(options: ExportOptions, source: Pick<SnapshotSource, 'vault' | 'data'>,
  capture: PreparedCapture, onVerifying?: () => void, onEncrypting?: () => void,
  confirmedPartialIssueIds?: readonly string[]): Promise<Manifest> {
  const { password, signal } = options
  const workspace = await canonicalDir(options.workspace)
  const outDir = await canonicalDir(path.dirname(options.output))
  const output = path.join(outDir, path.basename(options.output))
  requireMigration(output.endsWith('.nuvyn'), 'invalid-output-filename')
  try {
    await lstat(output)
    throw new MigrationError('destination-already-exists')
  } catch (error) {
    if (error instanceof MigrationError || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  for (const dir of [source.vault, source.data]) {
    const root = await canonicalDir(dir)
    separateRoots(root, workspace)
    separateRoots(root, outDir)
  }
  return privateJob(workspace, async job => {
    const { root, manifest: snapshot } = await capture(job, confirmedPartialIssueIds)
    const { completeness, integrity, pairing, ...base } = snapshot
    requireMigration(completeness === 'partial' || pairing, 'storage-pairing-required')
    const head = { ...base, format: FORMAT, packageId: randomUUID() } as const
    const ownerEnrolled = pairing?.origin === 'owner-enrolled'
    const manifest: Manifest = completeness === 'partial'
      ? pairing ? { ...head, version: ownerEnrolled ? 6 : 4, pairing, completeness, integrity: integrity! }
        : { ...head, version: 2, completeness, integrity: integrity! }
      : { ...head, version: ownerEnrolled ? 5 : 3, pairing: pairing! }
    const payloadBytes = manifest.entries.reduce((sum, e) => sum + (e.kind === 'file' ? e.size : 0), 0)
    await requireCapacity(outDir, payloadBytes + manifest.entries.length * 4096 + MAX_MANIFEST_BYTES)
    return privateJob(outDir, async partial => {
      const file = path.join(partial, 'encrypted.partial')
      onEncrypting?.()
      await encryptArchive(tarArchive(root, manifest, signal, checkedManifest), file, password, signal)
      // Drop the plaintext snapshot as soon as it is no longer needed.
      await rm(root, { recursive: true })
      onVerifying?.()
      const verified = await verifyInJob(file, job, password, signal)
      signal.throwIfAborted()
      const outputHandle = await open(file, 'r+')
      try { await outputHandle.sync() } finally { await outputHandle.close() }
      // Same filesystem, create-only: never replace an existing destination.
      await link(file, output)
      return verified
    })
  })
}


const PRE_ENROLLMENT_FORMAT = 'nuvyn-pre-enrollment-backup'
type PreEnrollmentBackup = Omit<ManifestBase, 'format' | 'packageId' | 'snapshotAt'> & {
  format: typeof PRE_ENROLLMENT_FORMAT; version: 1
  findings: ReturnType<typeof enrollmentFindings>
}
type LegacyCapture = Awaited<ReturnType<typeof captureOwnerEnrollmentCheckpoint>>

function enrollmentFindings(report: DataIntegrityReport, undecryptedDiaryAttachments: readonly string[]) {
  const findings = report.issues.map(({ domain, code, resource, status, severity, occurrences }) =>
    ({ domain, code, resource, status, severity, occurrences }))
  // Keep the v1 authenticated backup manifest compatible with existing
  // readers and backups. Coverage records are not public report findings.
  for (const resource of undecryptedDiaryAttachments) {
    findings.push({ domain: 'diary', code: 'diary-attachment-encrypted-content-unverified',
      resource, status: 'unverified', severity: 'informational', occurrences: 1 })
  }
  return findings.sort((a, b) => {
    const left = JSON.stringify(a), right = JSON.stringify(b)
    return left < right ? -1 : left > right ? 1 : 0
  })
}

function checkedPreEnrollmentBackup(input: Buffer): PreEnrollmentBackup {
  const json = new TextDecoder('utf-8', { fatal: true }).decode(input)
  const manifest = JSON.parse(json) as PreEnrollmentBackup
  const keys = ['format', 'version', 'schemaVersion', 'historyVaultId', 'sourceVaultKey', 'hiddenDirectoryBindings', 'entries', 'findings']
  requireMigration(manifest && JSON.stringify(manifest) === json
    && Object.keys(manifest).length === keys.length && Object.keys(manifest).every(key => keys.includes(key))
    && manifest.format === PRE_ENROLLMENT_FORMAT && manifest.version === 1 && supportsMigrationSchemaVersion(manifest.schemaVersion)
    && typeof manifest.sourceVaultKey === 'string' && /^[a-f0-9]{64}$/.test(manifest.sourceVaultKey)
    && (manifest.historyVaultId === null || typeof manifest.historyVaultId === 'string' && /^[a-f0-9-]{36}$/.test(manifest.historyVaultId))
    && Array.isArray(manifest.hiddenDirectoryBindings) && manifest.hiddenDirectoryBindings.length <= MAX_ENTRIES
    && Array.isArray(manifest.findings) && manifest.findings.length <= MAX_ENTRIES
    && Array.isArray(manifest.entries) && manifest.entries.length <= MAX_ENTRIES,
  'invalid-pre-enrollment-backup')
  checkEntryInventory(manifest.entries)
  return manifest
}

async function verifyPreEnrollmentInJob(filename: string, job: string, root: string, password: Buffer, signal: AbortSignal) {
  const manifest = await authenticateAndUnpack(filename, job, password, signal, root, checkedPreEnrollmentBackup)
  const vault = path.join(root, 'vault'), data = path.join(root, 'data')
  requireMigration(!await inspectSnapshotPairing(vault, data), 'storage-pairing-not-unpaired')
  const undecryptedDiaryAttachments: string[] = []
  const integrity = await inspectSnapshotIntegrity(vault, data, manifest.sourceVaultKey, signal,
    manifest.schemaVersion, resource => undecryptedDiaryAttachments.push(resource))
  const { missing, legacyDiaryRegistrations } = requirePairingEligibility(integrity, 'owner-enrollment')
  requireMigration(JSON.stringify(enrollmentFindings(integrity, undecryptedDiaryAttachments)) === JSON.stringify(manifest.findings),
    'pre-enrollment-backup-findings-mismatch')
  await validateArchivedPairingCheckpointDatabase(data, manifest.entries, manifest.sourceVaultKey,
    manifest.hiddenDirectoryBindings, missing, manifest.schemaVersion, legacyDiaryRegistrations)
  requireMigration(await validateHistory(root, manifest.entries, signal) === manifest.historyVaultId, 'history-vault-id-mismatch')
  return manifest
}

/** Ciphertext in a caller-owned private job. Keep this distinct from formal
 * migration and never use a newly created backup as historical evidence. */
export async function writePreEnrollmentBackup(capture: LegacyCapture, output: string, job: string, password: Buffer, signal: AbortSignal) {
  const { root, entries, integrity, undecryptedDiaryAttachments, schemaVersion, vaultKey, historyVaultId, hiddenDirectoryBindings } = capture
  requirePairingEligibility(integrity, 'owner-enrollment')
  const manifest: PreEnrollmentBackup = { format: PRE_ENROLLMENT_FORMAT, version: 1, schemaVersion,
    sourceVaultKey: vaultKey, historyVaultId, hiddenDirectoryBindings, entries, findings: enrollmentFindings(integrity, undecryptedDiaryAttachments) }
  const parent = await canonicalDir(job)
  requireMigration(await canonicalDir(path.dirname(output)) === parent && output.endsWith('.nuvyn-enrollment-backup'),
    'invalid-pre-enrollment-backup-destination')
  await capture.verifySourceUnchanged()
  signal.throwIfAborted()
  const payloadBytes = entries.reduce((sum, e) => sum + (e.kind === 'file' ? e.size : 0), 0)
  await requireCapacity(parent, payloadBytes + entries.length * 4096 + MAX_MANIFEST_BYTES)
  return privateJob(parent, async partial => {
    const file = path.join(partial, 'encrypted.partial')
    await encryptArchive(tarArchive(root, manifest, signal, checkedPreEnrollmentBackup), file, password, signal)
    const verified = await verifyPreEnrollmentInJob(file, partial, path.join(partial, 'pre-enrollment-verified'), password, signal)
    await capture.verifySourceUnchanged()
    signal.throwIfAborted()
    const fd = await open(file, 'r+')
    try { await fd.sync() } finally { await fd.close() }
    await link(file, output)
    return verified
  })
}

/** Recovery is extraction to a fresh private directory only. Preserves the
 * recorded rows and files, not an authorization for live restore or a claim
 * that inode bindings survive copying. */
export async function stagePreEnrollmentBackup(filename: string, workspace: string, password: Buffer, signal: AbortSignal) {
  const parent = await canonicalDir(workspace)
  requireMigration((await readdir(parent)).length === 0, 'restore-staging-not-empty')
  return privateJob(parent, async job => {
    const root = path.join(job, 'candidate')
    const manifest = await verifyPreEnrollmentInJob(filename, job, root, password, signal)
    return { root, manifest }
  }, true)
}
