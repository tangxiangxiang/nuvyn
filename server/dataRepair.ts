import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { Database } from 'better-sqlite3'
import { prepareAtomicTextCreate } from './atomicTextWrite.js'
import { notifyAttachmentReferencesChanged } from './attachmentReferenceEvents.js'
import { dataIntegrityIssueId } from './dataIntegrity.js'
import { findNoteRepairHistory } from './dataRepairHistory.js'
import { validateDocumentMutation } from './documentMutationPolicy.js'
import { withDocumentWriteLock, withVaultStructureLock } from './documentWriteLock.js'
import { writeCreateOnlyDurableFile } from './durableCreateOnlyFile.js'
import { assertPathNotOwnedByFolderMove } from './folderMoveJournalOwnership.js'
import { isIntegrityNotePath } from './knowledgeIntegrity.js'
import { getIndex } from './linkIndex.js'
import { instanceWriteBarrier } from './migration/barrier.js'
import { authenticateArchive, encryptArchive, ENVELOPE_OVERHEAD_BYTES } from './migration/envelope.js'
import { MigrationError, requireMigration } from './migration/errors.js'
import { requireCapacity } from './migration/inventory.js'
import { acquireOnlineWorkspace, type MigrationWorkspace } from './migration/onlineWorkspace.js'
import { DB_NAME } from './migration/database.js'
import { inspectStoragePairing } from './migration/pairing.js'
import { isPendingNoteImportPath } from './noteImportJournalRead.js'
import { readSafeRelativeFile, resolveSafeRelativePathDetailed, verifySafePathResolution } from './paths.js'
import { recoveryMarkerPrefix } from './technicalNamespace.js'
import { withVaultMutation } from './vaultMutation.js'
import { DATA_REPAIR_MAX_BACKUP_BYTES, type MissingNoteRepairPlan } from '../shared/dataIntegrity.js'

const PLAN_TTL = 5 * 60_000
const MAX_PLANS = 16
const MAX_BACKUP = DATA_REPAIR_MAX_BACKUP_BYTES
const MAX_RELATED_ROWS = 2048
type Owner = { user: number; session: number }
type Source = { vault: string; data: string; db: Database }
type Preview = { plan: MissingNoteRepairPlan; owner: Owner; expected: string; seen?: Map<string, string>;
  backup?: { digest: string; commitSha: string; bodySha: string } }
type Guard = { source: Source; owner: Owner; planId: string; sessionValid: () => boolean; signal: AbortSignal }
const digest = (input: string | Buffer) => createHash('sha256').update(input).digest('hex')
const exactJson = (value: unknown) => JSON.stringify(value, (_key, entry: unknown) => {
  if (typeof entry !== 'bigint') return entry
  const n = Number(entry)
  return Number.isSafeInteger(n) ? n : { sqliteInteger: entry.toString() }
})

async function evidence(source: Source, resource: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const { db, vault, data } = source
  requireMigration(resource.endsWith('.md') && isIntegrityNotePath(resource.slice(0, -3)), 'data-repair-not-supported')
  requireMigration(await realpath(db.name) === path.join(await realpath(data), DB_NAME), 'data-repair-storage-unverified')
  const pathname = resource.slice(0, -3)
  const pairing = await inspectStoragePairing(db, vault)
  requireMigration(pairing.state === 'paired' || pairing.state === 'unpaired', 'data-repair-storage-unverified')
  const directory = async (filename: string, isDatabase = false) => {
    const stat = await lstat(filename, { bigint: true })
    requireMigration(isDatabase ? stat.isFile() && stat.nlink === 1n : stat.isDirectory(), 'data-repair-storage-unverified')
    return [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]
  }
  const identity = [vault, data, await directory(vault), await directory(data), await directory(db.name, true)]
  const target = await resolveSafeRelativePathDetailed(vault, resource, { allowMissingAncestor: true, signal })
  requireMigration(target.missingAt, 'data-repair-target-present')
  await verifySafePathResolution(target)
  const missing = await lstat(target.missingAt).then(() => false, error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  })
  requireMigration(missing, 'data-repair-target-present')
  await verifySafePathResolution(target)

  const document = db.prepare('SELECT * FROM documents WHERE path = ?').safeIntegers().get(pathname) as { id: string } | undefined
  requireMigration(document, 'data-repair-issue-not-found')
  const tags = db.prepare(`SELECT t.*, d.association_id FROM tags t JOIN document_tags d ON d.tag_id = t.id
    WHERE d.document_id = ? ORDER BY t.id LIMIT ?`).safeIntegers().all(document.id, MAX_RELATED_ROWS + 1)
  requireMigration(tags.length <= MAX_RELATED_ROWS, 'data-repair-backup-too-large')
  const hidden = Boolean(db.prepare('SELECT 1 FROM hidden_note_documents WHERE document_id = ?').get(document.id))
  // This checkpoint describes restoring a missing body in place, not removing
  // its document registration. Derived rows and unrelated records are not changed.
  const rows = { document, tags, hidden }
  const binding = { identity, pairing, missingAt: path.relative(vault, target.missingAt),
    ancestors: target.identities.map(item => [path.relative(vault, item.path), item.dev, item.ino]) }
  const json = exactJson({ rows, binding })
  requireMigration(Buffer.byteLength(json) <= MAX_BACKUP, 'data-repair-backup-too-large')
  return { rows, binding, target, expected: digest(json) }
}

export class MissingNoteRepairPreparation {
  private readonly plans = new Map<string, Preview>()
  private readonly now: () => number

  constructor(now = Date.now) { this.now = now }

  private entry({ owner, planId }: Guard) {
    const entry = this.plans.get(planId)
    requireMigration(entry && entry.owner.session === owner.session && entry.owner.user === owner.user, 'data-repair-plan-not-found')
    return entry
  }

  private check(options: Guard, entry: Preview) {
    options.signal.throwIfAborted()
    requireMigration(options.sessionValid(), 'auth-session-required')
    requireMigration(this.plans.get(options.planId) === entry && entry.plan.expiresAt > this.now(), 'data-repair-plan-stale')
  }

  private async revalidate(options: Guard, entry: Preview) {
    this.check(options, entry)
    const current = await evidence(options.source, entry.plan.resource, options.signal)
    requireMigration(current.expected === entry.expected, 'data-repair-plan-stale')
    return current
  }

  async preview(source: Source, owner: Owner, issueId: string, resource: string, signal: AbortSignal) {
    requireMigration(issueId === dataIntegrityIssueId({ domain: 'note', code: 'document-file-missing', resource }), 'data-repair-issue-not-found')
    return instanceWriteBarrier.freeze(signal, async () => {
      const current = await evidence(source, resource, signal)
      const now = this.now()
      for (const [id, entry] of this.plans) if (entry.plan.expiresAt <= now) this.plans.delete(id)
      requireMigration(this.plans.size < MAX_PLANS, 'data-repair-plan-limit')
      const plan: MissingNoteRepairPlan = { id: randomUUID(), issueId, resource, expiresAt: now + PLAN_TTL,
        operation: 'restore-missing-note-body', impact: { documentRecords: 1, tags: current.rows.tags.length, body: 'missing' },
        backupRequired: true, appliesChanges: false }
      this.plans.set(plan.id, { plan, owner: { ...owner }, expected: current.expected })
      return plan
    })
  }

  async candidates(options: Guard) {
    const entry = this.entry(options)
    return instanceWriteBarrier.freeze(options.signal, async () => {
      const current = await this.revalidate(options, entry)
      const result = (await findNoteRepairHistory(options.source.db, options.source.vault, entry.plan.resource,
        current.rows.document.id, options.signal)).map(item => item.candidate)
      this.check(options, entry)
      entry.seen = new Map(result.map(item => [item.commitSha, item.sha256]))
      return result
    })
  }

  async backup(options: Guard & { workspace: MigrationWorkspace; password: Buffer; commitSha?: string; authorize: () => Promise<void> }) {
    const { source, planId, workspace, password, signal, commitSha } = options
    const entry = this.entry(options)
    this.check(options, entry)
    const bodySha = commitSha ? entry.seen?.get(commitSha) : undefined
    requireMigration(!commitSha || bodySha, 'data-repair-source-not-previewed')
    await options.authorize()
    const revalidate = () => instanceWriteBarrier.freeze(signal, async () => {
      const current = await this.revalidate(options, entry)
      if (commitSha) {
        const [selected] = await findNoteRepairHistory(source.db, source.vault, entry.plan.resource, current.rows.document.id, signal, commitSha)
        requireMigration(selected && selected.candidate.sha256 === bodySha, 'data-repair-source-unverified')
      }
      return current
    })
    const current = await revalidate()
    const selection = commitSha && bodySha ? { commitSha, bodySha } : undefined
    const bytes = Buffer.from(exactJson({ format: 'nuvyn-note-repair-backup', version: 1, plan: entry.plan,
      expected: entry.expected, rows: current.rows, binding: current.binding, ...(selection ? { selection } : {}) }) + '\n')
    let lease: Awaited<ReturnType<typeof acquireOnlineWorkspace>> | undefined
    try {
      requireMigration(bytes.length <= MAX_BACKUP, 'data-repair-backup-too-large')
      lease = await acquireOnlineWorkspace(workspace, source, 'repair')
      await lease.clean()
      await requireCapacity(lease.root, 3 * MAX_BACKUP)
      await mkdir(lease.job, { mode: 0o700 })
      const encrypted = path.join(lease.job, 'repair.enc')
      const verified = path.join(lease.job, 'repair.verified')
      await encryptArchive(Readable.from([bytes]), encrypted, password, signal)
      await authenticateArchive(encrypted, verified, password, signal)
      const opened = await readFile(verified)
      try { requireMigration(opened.equals(bytes), 'data-repair-backup-verification-failed') }
      finally { opened.fill(0) }
      const result = await readFile(encrypted)
      await revalidate()
      this.check(options, entry)
      if (selection) entry.backup = { ...selection, digest: digest(result) }
      else this.plans.delete(planId)
      return result
    } catch (error) {
      if (signal.aborted && !(error instanceof MigrationError)) throw new MigrationError('data-repair-cancelled')
      throw error
    } finally {
      bytes.fill(0)
      try { await lease?.clean() } finally { await lease?.release() }
    }
  }

  async restore(options: Guard & { workspace: MigrationWorkspace; backup: Buffer; commitSha: string; authorize: () => Promise<void> }) {
    const { source, workspace, signal, backup, commitSha } = options
    const entry = this.entry(options)
    const verified = entry.backup
    this.check(options, entry)
    requireMigration(verified?.commitSha === commitSha && backup.length <= MAX_BACKUP + ENVELOPE_OVERHEAD_BYTES
      && digest(backup) === verified.digest, 'data-repair-backup-mismatch')
    await options.authorize()
    this.check(options, entry)
    const lease = await acquireOnlineWorkspace(workspace, source, 'repair')
    try {
      await lease.clean()
      await requireCapacity(lease.root, backup.length + 1024 * 1024)
      await mkdir(lease.job, { mode: 0o700 })
      await writeCreateOnlyDurableFile(path.join(lease.job, 'confirmed.nuvyn-repair'), backup, { mode: 0o600 })
      const resource = entry.plan.resource
      const logicalPath = resource.slice(0, -3)
      return await instanceWriteBarrier.freeze(signal, () => withVaultMutation(source.vault,
        () => withVaultStructureLock(() => withDocumentWriteLock(logicalPath, async () => {
          const current = await this.revalidate(options, entry)
          requireMigration(entry.backup === verified, 'data-repair-backup-mismatch')
          requireMigration(current.target.missingAt === current.target.absolute, 'data-repair-parent-missing')
          requireMigration(!isPendingNoteImportPath(source.db, logicalPath)
            && !source.db.prepare("SELECT 1 FROM history_metadata_operations WHERE state IN ('prepared','compensating','ambiguous') LIMIT 1").get(),
          'data-repair-recovery-pending')
          await assertPathNotOwnedByFolderMove(source.vault, resource)
          const leaf = path.basename(resource)
          const protectedPrefixes = (['journal', 'staged', 'save', 'rename', 'remove', 'delete', 'quarantine-reuse'] as const)
            .map(kind => recoveryMarkerPrefix(kind, leaf))
          requireMigration(!(await readdir(path.dirname(current.target.absolute)))
            .some(name => protectedPrefixes.some(prefix => name.startsWith(prefix))), 'data-repair-recovery-pending')
          validateDocumentMutation({ operation: 'history-restore', destinationPath: logicalPath })
          const [selected] = await findNoteRepairHistory(source.db, source.vault, resource, current.rows.document.id, signal, commitSha)
          requireMigration(selected && selected.candidate.sha256 === verified.bodySha, 'data-repair-source-unverified')
          await verifySafePathResolution(current.target)
          this.check(options, entry)
          const target = current.target.absolute
          const staged = await prepareAtomicTextCreate(target, selected.raw)
          try {
            await verifySafePathResolution(current.target)
            await staged.commit(undefined, () => this.check(options, entry))
            const restored = await readSafeRelativeFile(source.vault, resource, 'utf8', { maxBytes: selected.candidate.bytes })
            requireMigration(restored === selected.raw, 'data-repair-restore-verification-failed')
          } catch (error) {
            await staged.rollback().catch(() => {})
            await staged.rollbackCreatedGenerationIfStillOwned().catch(() => {})
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new MigrationError('data-repair-target-present')
            throw error
          }
          this.plans.delete(options.planId)
          try {
            const index = await getIndex()
            index.applyWrite(logicalPath, selected.raw)
            const title = (current.rows.document as { title?: unknown }).title
            if (typeof title === 'string') index.setTitle(logicalPath, title)
          } catch { notifyAttachmentReferencesChanged() }
          return { result: 'note-body-restored', resource, documentId: current.rows.document.id, sha256: verified.bodySha }
        }))))
    } finally {
      try { await lease.clean() } finally { await lease.release() }
    }
  }
}
