import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { Database } from 'better-sqlite3'
import { dataIntegrityIssueId } from './dataIntegrity.js'
import { isIntegrityNotePath } from './knowledgeIntegrity.js'
import { instanceWriteBarrier } from './migration/barrier.js'
import { authenticateArchive, encryptArchive } from './migration/envelope.js'
import { MigrationError, requireMigration } from './migration/errors.js'
import { requireCapacity } from './migration/inventory.js'
import { acquireOnlineWorkspace, type MigrationWorkspace } from './migration/onlineWorkspace.js'
import { DB_NAME } from './migration/database.js'
import { inspectStoragePairing } from './migration/pairing.js'
import { resolveSafeRelativePathDetailed, verifySafePathResolution } from './paths.js'
import type { MissingNoteRepairPlan } from '../shared/dataIntegrity.js'

const PLAN_TTL = 5 * 60_000
const MAX_PLANS = 16
const MAX_BACKUP = 1024 * 1024
const MAX_RELATED_ROWS = 2048
type Owner = { user: number; session: number }
type Source = { vault: string; data: string; db: Database }
type Preview = { plan: MissingNoteRepairPlan; owner: Owner; expected: string }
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
  const tags = db.prepare(`SELECT t.* FROM tags t JOIN document_tags d ON d.tag_id = t.id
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
  return { rows, binding, expected: digest(json) }
}

export class MissingNoteRepairPreparation {
  private readonly plans = new Map<string, Preview>()
  private readonly now: () => number

  constructor(now = Date.now) { this.now = now }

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

  async backup(options: { source: Source; owner: Owner; planId: string; workspace: MigrationWorkspace; password: Buffer;
    authorize: () => Promise<void>; sessionValid: () => boolean; signal: AbortSignal }) {
    const { source, owner, planId, workspace, password, signal } = options
    const entry = this.plans.get(planId)
    requireMigration(entry && entry.owner.session === owner.session && entry.owner.user === owner.user, 'data-repair-plan-not-found')
    const check = () => {
      requireMigration(options.sessionValid(), 'auth-session-required')
      requireMigration(this.plans.get(planId) === entry && entry.plan.expiresAt > this.now(), 'data-repair-plan-stale')
    }
    check()
    await options.authorize()
    const revalidate = async () => instanceWriteBarrier.freeze(signal, async () => {
      check()
      const current = await evidence(source, entry.plan.resource, signal)
      requireMigration(current.expected === entry.expected, 'data-repair-plan-stale')
      return current
    })
    const current = await revalidate()
    const bytes = Buffer.from(exactJson({ format: 'nuvyn-note-repair-backup', version: 1, plan: entry.plan,
      expected: entry.expected, rows: current.rows, binding: current.binding }) + '\n')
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
      check()
      this.plans.delete(planId)
      return result
    } catch (error) {
      if (signal.aborted && !(error instanceof MigrationError)) throw new MigrationError('data-repair-cancelled')
      throw error
    } finally {
      bytes.fill(0)
      try { await lease?.clean() } finally { await lease?.release() }
    }
  }
}
