import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { NOTE_IMPORT_LIMITS, type NoteImportResult } from '../shared/noteImportProtocol.js'
import { sha256Hex, prepareAtomicTextCreate } from './atomicTextWrite.js'
import { removeCreatedDurableFile } from './durableCreateOnlyFile.js'
import { isDurableDirectoryIdentity, type DurableDirectoryIdentity } from './durableDirectoryIdentity.js'
import { createDocumentMetadataWithinTransaction } from './documentMetadata.js'
import { withDocumentWriteLocks, withVaultStructureLock } from './documentWriteLock.js'
import { NoteImportError, assertNoteImportFolder, inspectNoteImportFolder, type planNoteImport } from './noteImportPlan.js'
import { recordNewImportFrontmatter } from './metadataMigration.js'
import { isValidPathSyntax, readSafeRelativeFile, type SafePathResolution } from './paths.js'
import { withVaultMutation } from './vaultMutation.js'

type Plan = Awaited<ReturnType<typeof planNoteImport>>
type JournalFile = {
  path: string
  hash: string
  size: number
  generation?: { dev: string; ino: string; birthtimeNs: string }
}
type Journal = {
  version: 1
  id: string
  folder: string
  directory: DurableDirectoryIdentity
  ancestors: SafePathResolution['identities']
  files: JournalFile[]
}

type ImportHook = (stage: 'after-publish' | 'before-metadata', index: number) => void | Promise<void>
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

function readJournal(db: Database): Journal | null {
  const row = db.prepare('SELECT manifest FROM note_import_journal WHERE id = 1').get() as { manifest: string } | undefined
  if (!row) return null
  const record = JSON.parse(row.manifest) as Journal
  if (record.version !== 1 || !uuid.test(record.id) || !isDurableDirectoryIdentity(record.directory)
    || !Array.isArray(record.ancestors) || !Array.isArray(record.files)
    || record.files.length > NOTE_IMPORT_LIMITS.files
    || record.files.some(file => !isValidPathSyntax(file.path) || path.posix.dirname(file.path) !== record.folder
      || !hash.test(file.hash) || !Number.isSafeInteger(file.size) || file.size < 0
      || file.size > NOTE_IMPORT_LIMITS.fileBytes
      || (file.generation !== undefined && !isDurableDirectoryIdentity(file.generation)))) {
    throw new Error('Invalid Note import recovery record')
  }
  assertNoteImportFolder(record.folder)
  return record
}

export function pendingNoteImportPaths(db: Database): ReadonlySet<string> {
  return new Set(readJournal(db)?.files.map(file => file.path))
}

export function hasPendingNoteImport(db: Database): boolean {
  return db.prepare('SELECT 1 FROM note_import_journal WHERE id = 1').get() !== undefined
}

/** Only pending import paths (or their containing folders) need fencing. */
export function isPendingNoteImportPath(db: Database, target: string, folder = false): boolean {
  try {
    const record = readJournal(db)
    return Boolean(record && (folder
      ? record.folder === target || record.folder.startsWith(target + '/')
      : record.files.some(file => file.path === target)))
  } catch {
    return true
  }
}

async function checkedParent(root: string, record: Journal): Promise<string> {
  const { resolution, generation } = await inspectNoteImportFolder(root, record.folder)
  if (JSON.stringify(generation) !== JSON.stringify(record.directory)
    || JSON.stringify(resolution.identities) !== JSON.stringify(record.ancestors)) {
    throw new NoteImportError('stale', 409)
  }
  return resolution.absolute
}

function stageName(record: Journal, index: number): string {
  return '.nuvyn-import-' + record.id + '-' + index
}

async function fileState(
  root: string,
  record: Journal,
  basename: string,
  proof: JournalFile,
): Promise<'missing' | 'foreign' | 'modified' | 'owned'> {
  const parent = await checkedParent(root, record)
  const stat = await fs.lstat(path.join(parent, basename), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return 'missing'
  const expected = proof.generation
  if (!expected || !stat.isFile() || String(stat.dev) !== expected.dev || String(stat.ino) !== expected.ino
    || String(stat.birthtimeNs) !== expected.birthtimeNs) return 'foreign'
  if (stat.size !== BigInt(proof.size)) return 'modified'
  const raw = await readSafeRelativeFile(root, record.folder + '/' + basename, 'utf8', { maxBytes: proof.size })
  const after = await fs.lstat(path.join(await checkedParent(root, record), basename), { bigint: true })
  return typeof raw === 'string' && sha256Hex(raw) === proof.hash
    && after.dev === stat.dev && after.ino === stat.ino && after.birthtimeNs === stat.birthtimeNs
    && after.mtimeNs === stat.mtimeNs && after.ctimeNs === stat.ctimeNs ? 'owned' : 'modified'
}

async function removeOwned(
  root: string,
  record: Journal,
  basename: string,
  proof: JournalFile,
  stage: boolean,
): Promise<void> {
  const state = await fileState(root, record, basename, proof)
  if (state === 'missing' || (state === 'foreign' && !stage)) return
  if (state !== 'owned') throw new Error('Note import recovery could not establish file ownership')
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

async function rollbackImport(root: string, db: Database, record: Journal): Promise<void> {
  const failures: unknown[] = []
  for (const [index, file] of [...record.files.entries()].reverse()) {
    for (const [name, stage] of [[path.posix.basename(file.path) + '.md', false], [stageName(record, index), true]] as const) {
      try { await removeOwned(root, record, name, file, stage) } catch (error) { failures.push(error) }
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Note import recovery requires review')
  durableCheckpoint(db, () => db.prepare('DELETE FROM note_import_journal WHERE id = 1').run())
}

export async function recoverNoteImport(root: string, db: Database): Promise<void> {
  await withVaultMutation(root, () => withVaultStructureLock(async () => {
    const pending = readJournal(db)
    if (pending) await withDocumentWriteLocks(pending.files.map(file => file.path), () => rollbackImport(root, db, pending))
  }))
}

export function readNoteImportReceipt(db: Database, token: string, session: number): NoteImportResult | null {
  const row = db.prepare('SELECT result FROM note_import_receipts WHERE token_hash = ? AND session_id = ? AND expires_at > ?')
    .get(sha256Hex(token), session, Date.now()) as { result: string } | undefined
  return row ? JSON.parse(row.result) as NoteImportResult : null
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
    version: 1, id: randomUUID(), folder: plan.preview.folder,
    directory: plan.parent.generation, ancestors: plan.parent.resolution.identities,
    files: accepted.map(item => ({ path: item.path, hash: sha256Hex(item.raw), size: Buffer.byteLength(item.raw) })),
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
      const prepared = []
      for (const [index, item] of accepted.entries()) {
        checkDeadline()
        const parent = await checkedParent(root, record)
        prepared.push(await prepareAtomicTextCreate(path.join(parent, path.posix.basename(item.path) + '.md'), item.raw, {
          stage: {
            name: stageName(record, index),
            onOwned(owned, birthtimeNs) {
              if (owned.parentIdentity.dev !== record.directory.dev || owned.parentIdentity.ino !== record.directory.ino) {
                throw new NoteImportError('stale', 409)
              }
              record.files[index]!.generation = { ...owned.fileIdentity, birthtimeNs }
              durableCheckpoint(db, () => {
                db.prepare('UPDATE note_import_journal SET manifest = ? WHERE id = 1').run(JSON.stringify(record))
              })
            },
          },
        }))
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
        if (await fileState(root, record, stageName(record, index), file) !== 'owned') {
          throw new NoteImportError('stale', 409)
        }
        await staged.commit()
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
      try { await rollbackImport(root, db, record) } catch { throw new NoteImportError('recovery-required', 409) }
      if (error instanceof NoteImportError) throw error
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new NoteImportError('stale', 409)
      throw new NoteImportError('write-failed', 500)
    }
  })
}
