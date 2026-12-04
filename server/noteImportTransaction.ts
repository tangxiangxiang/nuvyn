import { NUVYN_NOTE_IMPORT_STAGE_PREFIX } from './technicalNamespace.js'
import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { NOTE_IMPORT_LIMITS, type NoteImportResult } from '../shared/noteImportProtocol.js'
import { sha256Hex, sha256HexBuffer, prepareAtomicTextCreate } from './atomicTextWrite.js'
import { removeCreatedDurableFile } from './durableCreateOnlyFile.js'
import { isDurableDirectoryIdentity, matchesDurableDirectoryIdentity, type DurableDirectoryIdentity } from './durableDirectoryIdentity.js'
import { createDocumentMetadataWithinTransaction } from './documentMetadata.js'
import { withDocumentWriteLocks, withVaultStructureLock } from './documentWriteLock.js'
import { NoteImportError, assertNoteImportFolder, inspectNoteImportFolder, type planNoteImport } from './noteImportPlan.js'
import { recordNewImportFrontmatter } from './metadataMigration.js'
import { isValidPathSyntax, readSafeRelativeFile, type SafePathResolution } from './paths.js'
import { withVaultMutation } from './vaultMutation.js'
import { bundleStageName, rollbackNoteBundle, validateBundleJournal, type BundleJournal } from './noteBundleJournal.js'
import type { planNoteBundle } from './noteBundlePlan.js'
import { writeBundlePlan } from './noteBundleTransaction.js'

type Plan = Awaited<ReturnType<typeof planNoteImport>>
type ImportPhase = 'planned' | 'staging' | 'prepared' | 'published'
type JournalFile = {
  path: string
  hash: string
  size: number
  phase?: ImportPhase
  generation?: DurableDirectoryIdentity
}
type Journal = {
  version: 1 | 2
  id: string
  folder: string
  directory: DurableDirectoryIdentity
  ancestors: SafePathResolution['identities']
  files: JournalFile[]
}

type ImportHook = (stage: 'after-plan' | 'before-prepared-checkpoint' | 'after-prepared' | 'after-publish' | 'before-metadata', index: number) => void | Promise<void>
let testHook: ImportHook | undefined
export function __setNoteImportHookForTesting(hook?: ImportHook): void { testHook = hook }

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u
const hash = /^[\da-f]{64}$/u

/** WAL NORMAL can lose recent SQLite commits after power loss. Only this
 * coordinator's synchronous checkpoints need FULL on the shared connection. */
function durableCheckpoint<T>(db: Database, operation: () => T): T {
  const synchronous = db.pragma('synchronous', { simple: true }) as number
  if (synchronous >= 2) return operation()
  db.pragma('synchronous = FULL')
  try { return operation() } finally { db.pragma('synchronous = ' + synchronous) }
}

function readJournal(db: Database): Journal | BundleJournal | null {
  const row = db.prepare('SELECT manifest FROM note_import_journal WHERE id = 1').get() as { manifest: string } | undefined
  if (!row) return null
  const parsed = JSON.parse(row.manifest) as Journal | BundleJournal | null
  if (parsed?.version === 3) return validateBundleJournal(parsed)
  const record = parsed
  if (!record || (record.version !== 1 && record.version !== 2)
    || typeof record.id !== 'string' || !uuid.test(record.id) || typeof record.folder !== 'string'
    || !isDurableDirectoryIdentity(record.directory)
    || !Array.isArray(record.ancestors) || !Array.isArray(record.files)
    || record.files.length > NOTE_IMPORT_LIMITS.files
    || record.files.some(file => !file || typeof file.path !== 'string' || !isValidPathSyntax(file.path) || path.posix.dirname(file.path) !== record.folder
      || typeof file.hash !== 'string' || !hash.test(file.hash) || !Number.isSafeInteger(file.size) || file.size < 0
      || file.size > NOTE_IMPORT_LIMITS.fileBytes
      || (file.generation !== undefined && !isDurableDirectoryIdentity(file.generation))
      || (record.version === 1
        ? file.phase !== undefined
        : file.phase === 'planned'
          ? file.generation !== undefined
          : !file.generation || (file.phase !== 'staging' && file.phase !== 'prepared' && file.phase !== 'published')))
    || new Set(record.files.map(file => file.path.toLowerCase())).size !== record.files.length) {
    throw new Error('Invalid Note import recovery record')
  }
  assertNoteImportFolder(record.folder)
  return record
}

export function pendingNoteImportPaths(db: Database): ReadonlySet<string> {
  const record = readJournal(db)
  return new Set(record?.version === 3
    ? record.files.filter(file => file.kind === 'document').map(file => file.path.slice(0, -3))
    : record?.files.map(file => file.path))
}

export function hasPendingNoteImport(db: Database): boolean {
  return db.prepare('SELECT 1 FROM note_import_journal WHERE id = 1').get() !== undefined
}

const fenceKey = (value: string) => value.normalize('NFC').toLowerCase()
const containsPath = (parent: string, child: string) => parent === child || parent === '' || child.startsWith(parent + '/')

/** Snapshot a journal's write reservations. Existing parents are not owned
 * subtrees; only changes that enclose an owned or planned entry conflict. */
export function pendingNoteImportFence(db: Database): (target: string, subtree?: boolean) => boolean {
  try {
    const record = readJournal(db)
    if (!record) return () => false
    if (record.version === 3) {
      const folders = record.directories.filter(dir => dir.owned).map(dir => fenceKey(dir.path))
      const files = record.files.flatMap((file, i) => [
        file.path,
        ...(file.kind === 'document' ? [file.path.slice(0, -3)] : []),
        path.posix.join(path.posix.dirname(file.path), bundleStageName(record, i)),
      ]).map(fenceKey)
      return (target, subtree = false) => {
        const key = fenceKey(target)
        return folders.some(dir => containsPath(dir, key) || (subtree && containsPath(key, dir)))
          || files.some(file => key === file || (subtree && containsPath(key, file)))
      }
    }
    const folder = fenceKey(record.folder)
    const files = new Set(record.files.flatMap((file, i) => [
      file.path, file.path + '.md', path.posix.join(record.folder, stageName(record, i)),
    ]).map(fenceKey))
    return (target, subtree = false) => {
      const key = fenceKey(target)
      return files.has(key) || (subtree && (containsPath(key, folder) || [...files].some(file => containsPath(key, file))))
    }
  } catch {
    // An unreadable journal cannot provide a safe subset of reservations.
    return () => true
  }
}

export function isPendingNoteImportPath(db: Database, target: string, subtree = false): boolean {
  return pendingNoteImportFence(db)(target, subtree)
}

async function checkedParent(root: string, record: Journal): Promise<string> {
  const { resolution, generation } = await inspectNoteImportFolder(root, record.folder)
  if (JSON.stringify(generation) !== JSON.stringify(record.directory)
    || JSON.stringify(resolution.identities) !== JSON.stringify(record.ancestors)) {
    throw new NoteImportError('stale', 409)
  }
  return resolution.absolute
}

/** Do not treat resource failure as lack of platform support. SQLite may
 * cross this boundary only after the directory change is durable where
 * the platform supports directory fsync. */
async function syncImportParent(root: string, record: Journal): Promise<void> {
  const parent = await checkedParent(root, record)
  let handle: Awaited<ReturnType<typeof fs.open>>
  try {
    handle = await fs.open(parent, 'r')
  } catch (error) {
    if (process.platform === 'win32' && ['EISDIR', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return
    throw error
  }
  try {
    if (!matchesDurableDirectoryIdentity(await handle.stat({ bigint: true }), record.directory)) {
      throw new NoteImportError('stale', 409)
    }
    try { await handle.sync() } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP'
        && !(process.platform === 'win32' && (code === 'EPERM' || code === 'EBADF'))) throw error
    }
    await checkedParent(root, record)
  } finally {
    await handle.close()
  }
}

function stageName(record: Journal, index: number): string {
  return NUVYN_NOTE_IMPORT_STAGE_PREFIX + record.id + '-' + index
}

async function artifactStat(root: string, record: Journal, basename: string): Promise<BigIntStats | null> {
  const parent = await checkedParent(root, record)
  return fs.lstat(path.join(parent, basename), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

function isOwnedGeneration(stat: BigIntStats, expected: JournalFile['generation']): boolean {
  return Boolean(expected && stat.isFile() && String(stat.dev) === expected.dev
    && String(stat.ino) === expected.ino && String(stat.birthtimeNs) === expected.birthtimeNs)
}

async function fileState(
  root: string,
  record: Journal,
  basename: string,
  proof: JournalFile,
  stat?: BigIntStats | null,
): Promise<'missing' | 'foreign' | 'modified' | 'owned'> {
  if (stat === undefined) stat = await artifactStat(root, record, basename)
  if (!stat) return 'missing'
  if (!isOwnedGeneration(stat, proof.generation)) return 'foreign'
  if (stat.size !== BigInt(proof.size)) return 'modified'
  const raw = await readSafeRelativeFile(root, record.folder + '/' + basename, undefined, { maxBytes: proof.size })
  const after = await artifactStat(root, record, basename)
  return Buffer.isBuffer(raw) && raw.length === proof.size && sha256HexBuffer(raw) === proof.hash
    && after && isOwnedGeneration(after, proof.generation)
    && after.size === stat.size && after.mtimeNs === stat.mtimeNs && after.ctimeNs === stat.ctimeNs
    ? 'owned' : 'modified'
}

/** Only exact-content generations may be removed. Keep the second proof
 * inside the existing durable unlink helper, including its race check. */
async function removeOwned(root: string, record: Journal, basename: string, proof: JournalFile): Promise<void> {
  const parentPath = await checkedParent(root, record)
  await removeCreatedDurableFile({
    path: path.join(parentPath, basename),
    parentPath,
    fileIdentity: proof.generation!,
    fileBirthtimeNs: proof.generation!.birthtimeNs,
    parentIdentity: record.directory,
    contentHash: proof.hash,
  })
}

async function rollbackFile(root: string, record: Journal, file: JournalFile, index: number): Promise<void> {
  const finalName = path.posix.basename(file.path) + '.md'
  const startedPublication = file.phase === undefined || file.phase === 'prepared' || file.phase === 'published'
  const final = await artifactStat(root, record, finalName)
  if (final && isOwnedGeneration(final, file.generation)) {
    if (!startedPublication || await fileState(root, record, finalName, file, final) !== 'owned') {
      throw new Error('Note import recovery could not verify published content: ' + file.path)
    }
    await removeOwned(root, record, finalName, file)
  }

  const name = stageName(record, index)
  const stage = await artifactStat(root, record, name)
  if (!stage) return

  // A crash before persisting the open handle's proof leaves no basis for
  // unlink. A regular, extensionless technical file can be retained in place
  // without exposing it as a Note or blocking a new import with a fresh UUID.
  // A directory is not safe to detach: the metadata walker might traverse it.
  if (file.phase === 'planned' && stage.isFile()) {
    console.warn('[nuvyn] Note import recovery retained unproven staging file:', record.folder + '/' + name)
    return
  }

  const state = await fileState(root, record, name, file, stage)
  if (state === 'owned' && (file.phase !== 'staging' || stage.nlink === 1n)) {
    await removeOwned(root, record, name, file)
    return
  }
  if (state === 'modified' && file.phase === 'staging' && stage.nlink === 1n) {
    // No code is allowed to link before PREPARED. Preserve the incomplete
    // bytes in the existing technical namespace: an external writer could
    // have edited this same inode, so do not guess or unlink it.
    const after = await artifactStat(root, record, name)
    if (after && isOwnedGeneration(after, file.generation) && after.nlink === 1n
      && after.size === stage.size && after.mtimeNs === stage.mtimeNs && after.ctimeNs === stage.ctimeNs) {
      console.warn('[nuvyn] Note import recovery isolated incomplete staging file:', record.folder + '/' + name)
      return
    }
  }
  // v1 has no evidence of the staging/publication boundary. Like PREPARED
  // and PUBLISHED, it retains the original strict identity and content checks.
  throw new Error('Note import recovery could not verify staging artifact: ' + record.folder + '/' + name)
}

async function rollbackImport(root: string, db: Database, record: Journal): Promise<void> {
  const failures: unknown[] = []
  for (const [index, file] of [...record.files.entries()].reverse()) {
    try { await rollbackFile(root, record, file, index) } catch (error) { failures.push(error) }
  }
  if (failures.length) throw new AggregateError(failures, 'Note import recovery requires review')
  await syncImportParent(root, record)
  durableCheckpoint(db, () => db.prepare('DELETE FROM note_import_journal WHERE id = 1').run())
}

function checkpointFile(db: Database, record: Journal, index: number, file: JournalFile): void {
  const files = [...record.files]
  files[index] = file
  durableCheckpoint(db, () => {
    db.prepare('UPDATE note_import_journal SET manifest = ? WHERE id = 1').run(JSON.stringify({ ...record, files }))
  })
  record.files[index] = file
}

export function pendingBundleFolders(db: Database): ReadonlySet<string> {
  const record = readJournal(db)
  return new Set(record?.version === 3 ? record.directories.filter(dir => dir.owned).map(dir => dir.path) : [])
}

export function pendingBundleResources(db: Database): ReadonlySet<string> {
  const pending = readJournal(db)
  return new Set(pending?.version === 3 ? pending.files.flatMap((file, i) => [
    file.path, path.posix.join(path.posix.dirname(file.path), bundleStageName(pending, i)),
  ]) : [])
}

export function isPendingBundleResource(db: Database, path: string): boolean {
  return isPendingNoteImportPath(db, path)
}

async function rollbackAnyImport(root: string, db: Database, pending: Journal | BundleJournal): Promise<void> {
  if (pending.version === 3) {
    await rollbackNoteBundle(root, pending)
    durableCheckpoint(db, () => db.prepare('DELETE FROM note_import_journal WHERE id = 1').run())
  } else await rollbackImport(root, db, pending)
}

export async function recoverNoteImport(root: string, db: Database): Promise<void> {
  await withVaultMutation(root, () => withVaultStructureLock(async () => {
    const pending = readJournal(db)
    if (pending) await withDocumentWriteLocks([...pendingNoteImportPaths(db)], () => rollbackAnyImport(root, db, pending))
  }))
}

type StoredNoteImportReceipt = NoteImportResult & { bundle?: { archiveHash: string; folder: string; strategy: string } }

function readStoredReceipt(db: Database, token: string, session: number): StoredNoteImportReceipt | null {
  const row = db.prepare('SELECT result FROM note_import_receipts WHERE token_hash = ? AND session_id = ? AND expires_at > ?')
    .get(sha256Hex(token), session, Date.now()) as { result: string } | undefined
  return row ? JSON.parse(row.result) as StoredNoteImportReceipt : null
}

export function readNoteImportReceipt(db: Database, token: string, session: number): NoteImportResult | null {
  const stored = readStoredReceipt(db, token, session)
  if (!stored || stored.bundle) return null
  return stored
}

export function readBundleImportReceipt(db: Database, token: string, session: number,
  bytes: Uint8Array, folder: string, strategy: string): NoteImportResult | null {
  const stored = readStoredReceipt(db, token, session)
  if (!stored?.bundle) return null
  const { bundle, ...receipt } = stored
  if (bundle.archiveHash !== sha256HexBuffer(bytes) || bundle.folder !== folder || bundle.strategy !== strategy) {
    throw new NoteImportError('stale', 409)
  }
  return receipt
}

/** Caller holds the Vault mutation and structure locks. Replaying a committed
 * token is handled before this function is entered. */
export async function executeNoteImport(
  root: string,
  db: Database,
  plan: Plan,
  token: string,
  session: number,
  deadline: number,
): Promise<NoteImportResult> {
  const accepted = plan.drafts.flatMap(item => item.entry.path && item.metadata
    ? [{ path: item.entry.path, raw: item.raw, metadata: item.metadata, verifiedFrontmatter: !item.entry.warnings.includes('metadata') }]
    : [])
  const record: Journal = {
    version: 2, id: randomUUID(), folder: plan.preview.folder,
    directory: plan.parent.generation, ancestors: plan.parent.resolution.identities,
    files: accepted.map(item => ({ path: item.path, hash: sha256Hex(item.raw), size: Buffer.byteLength(item.raw), phase: 'planned' })),
  }
  const result: NoteImportResult = {
    paths: accepted.map(item => item.path),
    skipped: plan.preview.skipCount,
    warnings: [...new Set(plan.drafts.flatMap(item => item.entry.warnings))],
  }

  return withDocumentWriteLocks(result.paths, async () => {
    if (readJournal(db)) throw new NoteImportError('recovery-required', 409)
    const checkDeadline = () => {
      if (Date.now() >= deadline) throw new NoteImportError('execution-limit', 503)
    }
    checkDeadline()
    await checkedParent(root, record)
    durableCheckpoint(db, () => {
      db.prepare('INSERT INTO note_import_journal (id, manifest) VALUES (1, ?)').run(JSON.stringify(record))
    })
    try {
      await testHook?.('after-plan', 0)
      const prepared = []
      for (const [index, item] of accepted.entries()) {
        checkDeadline()
        const parent = await checkedParent(root, record)
        const staged = await prepareAtomicTextCreate(path.join(parent, path.posix.basename(item.path) + '.md'), item.raw, {
          stage: {
            name: stageName(record, index),
            onOwned(owned, birthtimeNs) {
              if (owned.parentIdentity.dev !== record.directory.dev || owned.parentIdentity.ino !== record.directory.ino) {
                throw new NoteImportError('stale', 409)
              }
              const generation = { ...owned.fileIdentity, birthtimeNs }
              if (!isDurableDirectoryIdentity(generation)) throw new NoteImportError('write-failed', 500)
              checkpointFile(db, record, index, { ...record.files[index]!, generation, phase: 'staging' })
            },
          },
        })
        const file = record.files[index]!
        if (file.phase !== 'staging' || await fileState(root, record, stageName(record, index), file) !== 'owned') {
          throw new NoteImportError('stale', 409)
        }
        await syncImportParent(root, record)
        await testHook?.('before-prepared-checkpoint', index)
        checkpointFile(db, record, index, { ...file, phase: 'prepared' })
        await testHook?.('after-prepared', index)
        prepared.push(staged)
      }

      for (const [index, staged] of prepared.entries()) {
        checkDeadline()
        const parent = await checkedParent(root, record)
        const file = record.files[index]!
        const name = path.posix.basename(file.path)
        // Check the logical sibling directory and case aliases too. Exact
        // physical name races are resolved by the create-only hard link.
        const aliases = (await fs.readdir(parent)).map(item => item.toLowerCase())
        if (aliases.includes(name) || aliases.includes(name + '.md')) throw new NoteImportError('stale', 409)
        if (file.phase !== 'prepared' || await fileState(root, record, stageName(record, index), file) !== 'owned') {
          throw new NoteImportError('stale', 409)
        }
        await staged.commit()
        await syncImportParent(root, record)
        checkpointFile(db, record, index, { ...file, phase: 'published' })
        await testHook?.('after-publish', index)
      }

      await testHook?.('before-metadata', accepted.length)
      const names = new Map<string, number>()
      for (const entry of await fs.readdir(await checkedParent(root, record))) {
        const key = entry.toLowerCase()
        names.set(key, (names.get(key) ?? 0) + 1)
      }
      for (const file of record.files) {
        checkDeadline()
        const name = path.posix.basename(file.path)
        if (names.has(name) || names.get(name + '.md') !== 1
          || await fileState(root, record, name + '.md', file) !== 'owned') {
          throw new NoteImportError('stale', 409)
        }
      }
      durableCheckpoint(db, () => db.transaction(() => {
        const now = Date.now()
        for (const item of accepted) {
          createDocumentMetadataWithinTransaction(db, {
            ...item.metadata, path: item.path, updatedAt: Math.max(now, item.metadata.updatedAt ?? now),
          }, now)
          if (item.verifiedFrontmatter) recordNewImportFrontmatter(db, item.path, item.raw)
        }
        db.prepare('DELETE FROM note_import_receipts WHERE expires_at <= ?').run(Date.now())
        db.prepare('INSERT INTO note_import_receipts (token_hash, session_id, expires_at, result) VALUES (?, ?, ?, ?)')
          .run(sha256Hex(token), session, Date.now() + 24 * 60 * 60_000, JSON.stringify(result))
        db.prepare('DELETE FROM note_import_journal WHERE id = 1').run()
      }).immediate())
      return result
    } catch (error) {
      // The durable row, not an optimistic in-memory state, controls rollback
      // if a checkpoint or its SQLite configuration restore failed.
      try {
        const pending = readJournal(db)
        if (pending) await rollbackAnyImport(root, db, pending)
        else {
          const receipt = readNoteImportReceipt(db, token, session)
          if (receipt) return receipt
        }
      } catch (recoveryError) {
        const conflict = new NoteImportError('recovery-required', 409)
        conflict.cause = new AggregateError([error, recoveryError])
        throw conflict
      }
      if (error instanceof NoteImportError) throw error
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new NoteImportError('stale', 409)
      throw new NoteImportError('write-failed', 500)
    }
  })
}

/** Bundle and Markdown share one checkpoint row, one rollback dispatcher,
 * and one session-bound receipt table. Never publish while the other is pending. */
export function executeNoteBundle(
  root: string, db: Database, plan: Awaited<ReturnType<typeof planNoteBundle>>,
  token: string, session: number, deadline: number,
) {
  return writeBundlePlan(root, db, plan, deadline, {
    start(record) {
      if (readJournal(db)) throw new NoteImportError('recovery-required', 409)
      durableCheckpoint(db, () => {
        db.prepare('INSERT INTO note_import_journal (id, manifest) VALUES (1, ?)').run(JSON.stringify(record))
      })
    },
    save(record) {
      durableCheckpoint(db, () => {
        const result = db.prepare('UPDATE note_import_journal SET manifest = ? WHERE id = 1').run(JSON.stringify(record))
        if (result.changes !== 1) throw Error('Bundle journal disappeared')
      })
    },
    commit(result, writeMetadata) {
      const receipt = { ...result, resourceCount: plan.preview.skipped ? 0 : plan.preview.resourceCount }
      const stored = { ...receipt, bundle: { archiveHash: plan.archiveHash, folder: plan.preview.folder, strategy: plan.preview.strategy } }
      return durableCheckpoint(db, () => db.transaction(() => {
        writeMetadata()
        db.prepare('DELETE FROM note_import_receipts WHERE expires_at <= ?').run(Date.now())
        db.prepare('INSERT INTO note_import_receipts (token_hash, session_id, expires_at, result) VALUES (?, ?, ?, ?)')
          .run(sha256Hex(token), session, Date.now() + 24 * 60 * 60_000, JSON.stringify(stored))
        if (db.prepare('DELETE FROM note_import_journal WHERE id = 1').run().changes !== 1) throw Error('Bundle journal disappeared')
        return receipt
      }).immediate())
    },
    async recoverFailure(error) {
      try {
        const pending = readJournal(db)
        if (pending) await rollbackAnyImport(root, db, pending)
        else {
          const stored = readStoredReceipt(db, token, session)
          if (stored?.bundle?.archiveHash === plan.archiveHash) {
            const { bundle: _, ...receipt } = stored
            return receipt
          }
        }
      } catch (recoveryError) {
        const conflict = new NoteImportError('recovery-required', 409)
        conflict.cause = new AggregateError([error, recoveryError])
        throw conflict
      }
      if (error instanceof NoteImportError) throw error
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new NoteImportError('stale', 409)
      throw new NoteImportError('write-failed', 500)
    },
  })
}
