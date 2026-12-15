import { createHash, randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { DATA_REPAIR_MAX_BACKUP_BYTES, type AttachmentRebindPlan } from '../shared/dataIntegrity.js'
import { managedNoteImage } from './attachments/managedNoteImage.js'
import { AttachmentReferenceIndex } from './attachments/references.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { notifyAttachmentReferencesChanged } from './attachmentReferenceEvents.js'
import { dataIntegrityIssueId } from './dataIntegrity.js'
import { createVerifiedRepairBackup } from './dataRepairBackup.js'
import { readExistingNuvynVaultId } from './history/git.js'
import { instanceWriteBarrier } from './migration/barrier.js'
import { assertNoPendingCutover } from './migration/cutoverGate.js'
import { checkDatabase, DB_NAME } from './migration/database.js'
import { ENVELOPE_OVERHEAD_BYTES } from './migration/envelope.js'
import { MigrationError, requireMigration } from './migration/errors.js'
import { copyOrHash, sameStat } from './migration/inventory.js'
import { acquireOnlineWorkspace, type MigrationWorkspace } from './migration/onlineWorkspace.js'
import { withVerifiedCandidate } from './migration/package.js'
import { inspectStoragePairing, type PairingIdentity } from './migration/pairing.js'
import { resolveSafeRelativePathDetailed, verifySafePathResolution } from './paths.js'
import { withVaultMutation } from './vaultMutation.js'

type Source = { db: Database.Database; vault: string; data: string }
type Owner = { user: number; session: number }
type Guard = { source: Source; owner: Owner; planId: string; sessionValid: () => boolean; signal: AbortSignal }
type Image = { vault_key: string; path: string; resource_id: string; mime_type: string; sha256: string; byte_size: number;
  dev: string; ino: string; mtime: string }
type Proof = { pairing: PairingIdentity; history: string; packageDigest: string; row: Image }
type Pending = { owner: Owner; proof: Proof; plan: AttachmentRebindPlan; expected: string; backup?: string }
const MAX_BACKUP = DATA_REPAIR_MAX_BACKUP_BYTES
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const queryImage = (db: Database.Database, key: string, resource: string) =>
  db.prepare('SELECT * FROM note_image_identity WHERE vault_key = ? AND path = ?').get(key, resource) as Image | undefined

function rejectTrash(db: Database.Database, row: Image) {
  // Even a restored row may be meaningful history. This operation never
  // rewrites or infers ownership of any recycle-bin record.
  requireMigration(!db.prepare('SELECT 1 FROM attachment_trash WHERE path = ? COLLATE NOCASE OR resource_id = ? COLLATE NOCASE LIMIT 1')
    .get(row.path, row.resource_id), 'data-repair-attachment-trash-conflict')
}

async function verifiedProof(filename: string, workspace: string, password: Buffer, trustedDigest: string,
  resource: string, signal: AbortSignal): Promise<Proof> {
  requireMigration(managedNoteImage(resource) && /^[a-f0-9]{64}$/.test(trustedDigest), 'data-repair-source-unverified')
  const stat = await lstat(filename, { bigint: true })
  requireMigration(stat.isFile() && stat.nlink === 1n, 'data-repair-source-unverified')
  const envelope = await copyOrHash(path.dirname(filename), { name: path.basename(filename), kind: 'file', stat }, signal)
  requireMigration(envelope.sha256 === trustedDigest, 'data-repair-source-unverified')
  return withVerifiedCandidate(filename, workspace, password, signal, async (root, manifest) => {
    requireMigration(manifest.version === 3 && manifest.historyVaultId, 'data-repair-source-unverified')
    requireMigration(sameStat(stat, await lstat(filename, { bigint: true })), 'data-repair-source-unverified')
    const db = new Database(path.join(root, 'data', DB_NAME), { readonly: true, fileMustExist: true })
    try {
      db.pragma('trusted_schema = OFF')
      const row = queryImage(db, manifest.sourceVaultKey, resource)
      requireMigration(row && manifest.entries.some(f => f.kind === 'file' && f.name === 'vault/' + row.path
        && f.sha256 === row.sha256 && f.size === row.byte_size), 'data-repair-source-unverified')
      rejectTrash(db, row)
      return { row, pairing: manifest.pairing, history: manifest.historyVaultId, packageDigest: trustedDigest }
    } finally { db.close() }
  })
}

function verifyRegistration(db: Database.Database, proof: Proof) {
  const row = proof.row
  const actual = queryImage(db, row.vault_key, row.path)
  requireMigration(actual && JSON.stringify(actual) === JSON.stringify(row), 'data-repair-source-unverified')
  requireMigration(!db.prepare(`SELECT 1 FROM note_image_identity
    WHERE (path = ? COLLATE NOCASE OR resource_id = ? COLLATE NOCASE) AND NOT (vault_key = ? AND path = ?) LIMIT 1`)
    .get(row.path, row.resource_id, row.vault_key, row.path), 'data-repair-attachment-conflict')
  rejectTrash(db, row)
}

async function observe(source: Source, proof: Proof, signal: AbortSignal) {
  const { db, vault, data } = source
  const row = proof.row
  const vaultKey = attachmentVaultKey(vault)
  requireMigration(await realpath(vault) === vault && await realpath(data) === data
    && db.name === path.join(data, DB_NAME) && vaultKey !== row.vault_key, 'data-repair-storage-unverified')
  await Promise.all([vault, data].map(assertNoPendingCutover))
  checkDatabase(db)
  const pairing = await inspectStoragePairing(db, vault)
  requireMigration(pairing.state === 'paired' && pairing.identity?.id === proof.pairing.id
    && pairing.identity.origin === proof.pairing.origin && await readExistingNuvynVaultId(vault) === proof.history,
  'data-repair-storage-unverified')
  verifyRegistration(db, proof)
  const target = await resolveSafeRelativePathDetailed(vault, row.path, { signal }).catch(error => {
    signal.throwIfAborted()
    throw new MigrationError('data-repair-attachment-unverifiable', { cause: error })
  })
  const stat = await lstat(target.absolute, { bigint: true })
  const dbStat = await lstat(db.name, { bigint: true })
  const dbIdentity = [String(dbStat.dev), String(dbStat.ino), String(dbStat.birthtimeNs)]
  requireMigration(stat.isFile() && stat.nlink === 1n && stat.ino > 0n && stat.size === BigInt(row.byte_size)
    && dbStat.isFile() && dbStat.nlink === 1n && dbStat.ino > 0n, 'data-repair-attachment-unverifiable')
  const bytes = await copyOrHash(vault, { name: row.path, kind: 'file', stat }, signal)
  requireMigration(bytes.sha256 === row.sha256, 'data-repair-attachment-unverifiable')
  const index = new AttachmentReferenceIndex(db, { root: () => vault })
  const refs = await index.query({ kind: 'vault-file', path: row.path }, 0, 100)
  requireMigration(!refs.stale && refs.coverage.currentNotes === 'complete' && refs.coverage.boardReferences === 'complete'
    && refs.nextOffset === null, 'data-repair-attachment-references-unverified')
  await verifySafePathResolution(target)
  requireMigration(sameStat(stat, await lstat(target.absolute, { bigint: true })), 'data-repair-attachment-unverifiable')
  const next = { ...row, vault_key: vaultKey, dev: String(stat.dev), ino: String(stat.ino), mtime: String(stat.mtimeNs) }
  const expected = digest(JSON.stringify({ next, dbIdentity, ancestors: target.identities, birthtime: String(stat.birthtimeNs),
    ctime: String(stat.ctimeNs), references: refs.references }))
  return { expected, next, target, stat, dbIdentity, references: refs.referenceCount }
}

/** Single active Note image only. Pairing itself never grants this operation. */
export class AttachmentRebindPreparation {
  private readonly plans = new Map<string, Pending>()

  private check(options: Guard, entry?: Pending) {
    options.signal.throwIfAborted()
    requireMigration(options.sessionValid(), 'auth-session-required')
    requireMigration(entry && entry.owner.user === options.owner.user && entry.owner.session === options.owner.session
      && this.plans.get(options.planId) === entry, 'data-repair-plan-not-found')
    requireMigration(entry.plan.expiresAt > Date.now(), 'data-repair-plan-stale')
    return entry
  }

  private async revalidate(options: Guard, entry: Pending) {
    this.check(options, entry)
    const state = await observe(options.source, entry.proof, options.signal)
    requireMigration(state.expected === entry.expected, 'data-repair-plan-stale')
    return state
  }

  async preview(options: Omit<Guard, 'planId'> & { resource: string; issueId: string; password: Buffer;
    trustedDigest: string; workspace: MigrationWorkspace; receive: (job: string) => Promise<string> }) {
    const { source, owner, signal, resource, issueId, workspace } = options
    requireMigration(issueId === dataIntegrityIssueId({ domain: 'attachments', code: 'foreign-vault-registration', resource: 'other-vaults' }),
      'data-repair-issue-not-found')
    const lease = await acquireOnlineWorkspace(workspace, source, 'repair')
    let proof: Proof
    try {
      await lease.clean()
      await mkdir(lease.job, { mode: 0o700 })
      const filename = await options.receive(lease.job)
      proof = await verifiedProof(filename, lease.job, options.password, options.trustedDigest, resource, signal)
    } finally { try { await lease.clean() } finally { await lease.release() } }
    return instanceWriteBarrier.freeze(signal, () => withVaultMutation(source.vault, async () => {
      const state = await observe(source, proof, signal)
      signal.throwIfAborted()
      requireMigration(options.sessionValid(), 'auth-session-required')
      const now = Date.now()
      for (const [id, entry] of this.plans) if (entry.plan.expiresAt <= now) this.plans.delete(id)
      requireMigration(this.plans.size < 16, 'data-repair-plan-limit')
      const plan: AttachmentRebindPlan = { id: randomUUID(), issueId, resource, resourceId: proof.row.resource_id,
        originalVaultKey: proof.row.vault_key, targetVaultKey: state.next.vault_key, mimeType: proof.row.mime_type,
        sha256: proof.row.sha256, bytes: proof.row.byte_size, references: state.references, expiresAt: now + 5 * 60_000,
        operation: 'rebind-note-image', backupRequired: true, appliesChanges: false }
      this.plans.set(plan.id, { plan, proof, owner, expected: state.expected })
      return plan
    }))
  }

  async backup(options: Guard & { workspace: MigrationWorkspace; password: Buffer; authorize: () => Promise<void> }) {
    const { source, signal, workspace, password } = options
    const entry = this.check(options, this.plans.get(options.planId))
    await options.authorize()
    const verify = () => instanceWriteBarrier.freeze(signal, () => withVaultMutation(source.vault, () => this.revalidate(options, entry)))
    const current = await verify()
    // The repair never writes image bytes. The independent recovery file
    // contains the entire original row and the exact expected replacement.
    const bytes = Buffer.from(JSON.stringify({ format: 'nuvyn-attachment-rebind-backup', version: 1, plan: entry.plan,
      original: entry.proof.row, replacement: current.next, pairing: entry.proof.pairing, history: entry.proof.history,
      packageDigest: entry.proof.packageDigest, expected: entry.expected }) + '\n')
    const backup = await createVerifiedRepairBackup({ workspace, source, password, signal, bytes, validate: async () => {
      await verify()
      this.check(options, entry)
    } })
    this.check(options, entry)
    entry.backup = digest(backup)
    return backup
  }

  async apply(options: Guard & { backup: Buffer; authorize: () => Promise<void> }) {
    const { source, signal, backup } = options
    const entry = this.check(options, this.plans.get(options.planId))
    const verified = entry.backup
    requireMigration(verified && backup.length <= MAX_BACKUP + ENVELOPE_OVERHEAD_BYTES && digest(backup) === verified,
      'data-repair-backup-mismatch')
    await options.authorize()
    return instanceWriteBarrier.freeze(signal, () => withVaultMutation(source.vault, async () => {
      const current = await this.revalidate(options, entry)
      const { db } = source
      const { row } = entry.proof
      const { next, stat, target, dbIdentity } = current
      db.transaction(() => {
        this.check(options, entry)
        requireMigration(entry.backup === verified, 'data-repair-backup-mismatch')
        verifyRegistration(db, entry.proof)
        const dbStat = lstatSync(db.name, { bigint: true })
        requireMigration(JSON.stringify([String(dbStat.dev), String(dbStat.ino), String(dbStat.birthtimeNs)]) === JSON.stringify(dbIdentity)
          && sameStat(stat, lstatSync(target.absolute, { bigint: true })), 'data-repair-plan-stale')
        const result = db.prepare(`UPDATE note_image_identity SET vault_key = ?, dev = ?, ino = ?, mtime = ?
          WHERE vault_key = ? AND path = ?`).run(next.vault_key, next.dev, next.ino, next.mtime, row.vault_key, row.path)
        requireMigration(result.changes === 1
          && JSON.stringify(queryImage(db, next.vault_key, row.path)) === JSON.stringify(next)
          && !queryImage(db, row.vault_key, row.path) && sameStat(stat, lstatSync(target.absolute, { bigint: true })),
        'data-repair-attachment-verification-failed')
      }).immediate()
      this.plans.delete(options.planId)
      notifyAttachmentReferencesChanged()
      return { result: 'note-image-rebound', resource: row.path, resourceId: row.resource_id, sha256: row.sha256 }
    }))
  }
}
