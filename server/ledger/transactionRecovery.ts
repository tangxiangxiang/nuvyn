import { randomUUID } from 'node:crypto'
import type { Database as DatabaseT } from 'better-sqlite3'
import type {
  LedgerTransactionCleanupFailure,
  LedgerTransactionCleanupResult,
  LedgerTransactionRecycleBinQuery,
  LedgerTransactionRecoveryBlockedReason,
  LedgerTransactionRecoveryCommand,
  LedgerTransferBundleSummary,
} from '../../shared/ledgerProtocol.js'
import type { LedgerTransaction, TransferTransaction } from './domain.js'
import { LedgerError } from './errors.js'
import { PURGED_TRANSACTION_REPLAY_STATUS } from './idempotency.js'
import { projectTransferBundle } from './projections.js'
import type { LedgerRepository } from './repository.js'
import { runLedgerWrite } from './writeTransaction.js'

type DeletedTransaction = LedgerTransaction & { readonly deletedAt: number }

export const LEDGER_RECYCLE_BIN_DAY_MS = 24 * 60 * 60 * 1000
export const LEDGER_TRANSACTION_RETENTION_MS = 30 * LEDGER_RECYCLE_BIN_DAY_MS

interface DeletionBatch {
  readonly id: string
  readonly root_transaction_id: string
  readonly deleted_at: number
  readonly member_count: number
}

interface DeletionMember {
  readonly transaction_id: string
  readonly deleted_version: number
}

interface RecoveryTarget {
  readonly transaction: DeletedTransaction
  readonly batchId: string | null
  readonly members: readonly DeletedTransaction[]
  readonly blockedReason: LedgerTransactionRecoveryBlockedReason | null
}

interface CleanupCandidate {
  readonly id: string
  readonly deleted_at: number
  readonly version: number
}

const recycleBinRows = `
  FROM ledger_transactions t
  LEFT JOIN ledger_transaction_deletion_batches b ON b.root_transaction_id = t.id
  WHERE t.deleted_at IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM ledger_transaction_deletion_members m
      JOIN ledger_transaction_deletion_batches batch ON batch.id = m.batch_id
      JOIN ledger_transactions root ON root.id = batch.root_transaction_id
      WHERE m.transaction_id = t.id AND root.deleted_at IS NOT NULL AND b.id IS NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM ledger_transactions parent
      WHERE t.type IN ('income', 'expense') AND parent.group_id = t.group_id
        AND parent.type = 'transfer' AND parent.deleted_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM ledger_transaction_deletion_batches batch WHERE batch.root_transaction_id = parent.id
        )
    )
`

const recoveryBlockedMessages: Record<LedgerTransactionRecoveryBlockedReason, string> = {
  'adjustment-history': 'Balance adjustments must remain in account history',
  'inconsistent-batch': 'The deletion batch is incomplete or its members have changed',
  'inconsistent-group': 'The historical transaction group is ambiguous or still has active members',
  'group-parent-required': 'Use the grouped transfer to permanently delete these historical records',
}

export function assertTransactionRecoveryAllowed(reason: LedgerTransactionRecoveryBlockedReason | null): void {
  if (reason !== null) {
    throw new LedgerError('ledger-transaction-recovery-blocked', 409, recoveryBlockedMessages[reason], { reason })
  }
}

function isDeleted(transaction: LedgerTransaction | null): transaction is DeletedTransaction {
  return transaction !== null && transaction.deletedAt !== null
}

export function purgeBlockedReason(target: RecoveryTarget): LedgerTransactionRecoveryBlockedReason | null {
  return target.blockedReason ?? (target.transaction.type === 'adjustment' ? 'adjustment-history' : null)
}

function latestDeletionTime(target: RecoveryTarget): number {
  return target.members.reduce((latest, member) => Math.max(latest, member.deletedAt), target.transaction.deletedAt)
}

export function remainingTransactionRetentionDays(target: RecoveryTarget, now: number): number {
  return Math.max(0, Math.ceil((latestDeletionTime(target) - now + LEDGER_TRANSACTION_RETENTION_MS) / LEDGER_RECYCLE_BIN_DAY_MS))
}

export function projectDeletedTransferBundle(target: RecoveryTarget): LedgerTransferBundleSummary | undefined {
  const { transaction, batchId, blockedReason, members } = target
  // Historical cleanup membership does not prove which charge was paid.
  if (!isGroupTransfer(transaction) || batchId === null || blockedReason !== null) return undefined
  try {
    const bundle = projectTransferBundle(transaction, members)
    return bundle && bundle.totalMinor > 0 ? bundle : undefined
  } catch (error) {
    // An unrepresentable total should not stop the owner from reading the bin.
    if (!(error instanceof LedgerError) || error.code !== 'ledger-money-overflow') throw error
    return undefined
  }
}

function isCompanion(transaction: LedgerTransaction): boolean {
  return transaction.groupId !== undefined && (transaction.type === 'expense' || transaction.type === 'income')
}

function isGroupTransfer(transaction: LedgerTransaction): transaction is TransferTransaction {
  return transaction.type === 'transfer' && transaction.groupId !== undefined
    && transaction.transferKind !== 'general'
}

function matchesCompanion(parent: TransferTransaction, companion: LedgerTransaction): boolean {
  return companion.groupId === parent.groupId
    && (companion.type === 'expense' || (companion.type === 'income' && parent.transferKind === 'repayment'))
    && companion.accountId === parent.fromAccountId
    && companion.occurredAt === parent.occurredAt
}

export function assertTransactionDeletionMembers(root: LedgerTransaction, members: readonly LedgerTransaction[]): void {
  const valid = root.groupId === undefined
    ? members.length === 1 && members[0]?.id === root.id
    : isGroupTransfer(root) && members.length === 2
      && members.some((member) => member.id === root.id)
      && members.some((member) => matchesCompanion(root, member))
  if (!valid) assertTransactionRecoveryAllowed('inconsistent-group')
}

export function createLedgerTransactionRecovery(db: DatabaseT, repository: LedgerRepository) {
  function recordDeletion(root: DeletedTransaction, members: readonly DeletedTransaction[]): void {
    const batchId = randomUUID()
    db.prepare(`
      INSERT INTO ledger_transaction_deletion_batches (id, root_transaction_id, deleted_at, member_count)
      VALUES (?, ?, ?, ?)
    `).run(batchId, root.id, root.deletedAt, members.length)
    const insertMember = db.prepare(`
      INSERT INTO ledger_transaction_deletion_members (batch_id, transaction_id, deleted_version)
      VALUES (?, ?, ?)
    `)
    for (const member of members) insertMember.run(batchId, member.id, member.version)
  }

  function findBatch(transactionId: string): DeletionBatch | undefined {
    return db.prepare<[string, string], DeletionBatch>(`
      SELECT b.* FROM ledger_transaction_deletion_batches b
      WHERE b.root_transaction_id = ?
         OR b.id = (
           SELECT batch_id FROM ledger_transaction_deletion_members WHERE transaction_id = ?
         )
    `).get(transactionId, transactionId)
  }

  function inspectBatch(transaction: DeletedTransaction, batch: DeletionBatch): RecoveryTarget {
    const target: RecoveryTarget = { transaction, batchId: batch.id, members: [], blockedReason: 'inconsistent-batch' }
    const snapshots = db.prepare<[string], DeletionMember>(`
      SELECT transaction_id, deleted_version FROM ledger_transaction_deletion_members WHERE batch_id = ?
    `).all(batch.id)
    if (batch.root_transaction_id !== transaction.id || snapshots.length !== batch.member_count
      || !snapshots.some((member) => member.transaction_id === transaction.id)) return target

    const members: DeletedTransaction[] = []
    for (const snapshot of snapshots) {
      const member = repository.getTransaction(snapshot.transaction_id)
      if (!isDeleted(member) || member.version !== snapshot.deleted_version || member.deletedAt !== batch.deleted_at) {
        return target
      }
      members.push(member)
    }
    if (transaction.groupId === undefined) {
      if (members.length !== 1) return target
    } else {
      const companion = members.find((member) => member.id !== transaction.id)
      if (!isGroupTransfer(transaction) || members.length !== 2 || !companion
        || !matchesCompanion(transaction, companion)) return target
      const group = repository.listTransactionsByGroupId(transaction.groupId, true)
      if (group.some((member) => member.deletedAt === null
        || (member.type === 'transfer' && member.id !== transaction.id))) return target
    }
    return { ...target, members, blockedReason: null }
  }

  function inspectLegacy(transaction: DeletedTransaction): RecoveryTarget {
    const target: RecoveryTarget = { transaction, batchId: null, members: [transaction], blockedReason: null }
    if (transaction.groupId === undefined) return target

    const group = repository.listTransactionsByGroupId(transaction.groupId, true)
    const parents = group.filter((member) => member.type === 'transfer')
    if (parents.length === 0 && group.every((member) => isCompanion(member) && isDeleted(member))) {
      // Removing a fee detaches the parent from the group and tombstones the old companion.
      return target
    }
    const parent = parents[0]
    if (parents.length !== 1 || !parent || !isGroupTransfer(parent)) {
      return { ...target, blockedReason: 'inconsistent-group' }
    }
    const companions = group.filter((member) => member.id !== parent.id)
    if (companions.length === 0 || companions.some((member) => !isCompanion(member))) {
      return { ...target, blockedReason: 'inconsistent-group' }
    }
    if (parent.deletedAt === null) {
      const active = companions.filter((member) => member.deletedAt === null)
      return active.length === 1 && matchesCompanion(parent, active[0]!)
        ? target
        : { ...target, blockedReason: 'inconsistent-group' }
    }
    if (parent.id !== transaction.id) {
      const parentBatch = findBatch(parent.id)
      if (parentBatch && isDeleted(parent) && inspectBatch(parent, parentBatch).blockedReason === null) return target
      return { ...target, blockedReason: 'group-parent-required' }
    }
    if (!group.every(isDeleted) || !companions.some((member) => matchesCompanion(parent, member))
      || group.some((member) => findBatch(member.id) !== undefined)) {
      return { ...target, blockedReason: 'inconsistent-group' }
    }
    return { ...target, members: group }
  }

  function inspect(transaction: DeletedTransaction): RecoveryTarget {
    const batch = findBatch(transaction.id)
    return batch ? inspectBatch(transaction, batch) : inspectLegacy(transaction)
  }

  function inspectBinRow(id: string): RecoveryTarget {
    const transaction = repository.getTransaction(id)
    if (!isDeleted(transaction)) throw new Error('Expected a deleted Ledger transaction in the recycle bin snapshot')
    return inspect(transaction)
  }

  function list(query: LedgerTransactionRecycleBinQuery): { targets: RecoveryTarget[]; total: number; canClear: boolean } {
    const from = `${recycleBinRows} AND ${query.legacy ? 'b.id IS NULL' : 'b.id IS NOT NULL'}`
    const rows = db.prepare<[number, number], { id: string }>(`
      SELECT t.id ${from} ORDER BY t.deleted_at DESC, t.id DESC LIMIT ? OFFSET ?
    `).all(query.limit, query.offset)
    const targets = rows.map(({ id }) => inspectBinRow(id))
    return {
      targets,
      total: db.prepare<[], number>(`SELECT COUNT(*) ${from}`).pluck().get() ?? 0,
      canClear: targets.some((target) => purgeBlockedReason(target) === null) || canClearAny(),
    }
  }

  function canClearAny(): boolean {
    const rows = db.prepare<[], { id: string }>(`SELECT t.id ${recycleBinRows} AND t.type <> 'adjustment'`)
    for (const { id } of rows.iterate()) {
      if (purgeBlockedReason(inspectBinRow(id)) === null) return true
    }
    return false
  }

  function requireTarget(id: string, command: LedgerTransactionRecoveryCommand): RecoveryTarget {
    const transaction = repository.getTransaction(id)
    if (transaction === null) throw new LedgerError('ledger-not-found', 404, 'Ledger Transaction was not found')
    if (!isDeleted(transaction)) {
      throw new LedgerError('ledger-transaction-recovery-blocked', 409, 'Only deleted transactions can be recovered or purged', { reason: 'active-transaction' })
    }
    const target = inspect(transaction)
    if (transaction.version !== command.expectedVersion || target.batchId !== command.batchId) {
      throw new LedgerError('ledger-version-conflict', 409, 'The deletion identity or version has changed')
    }
    assertTransactionRecoveryAllowed(target.blockedReason)
    return target
  }

  function removeBatch(batchId: string): void {
    db.prepare('DELETE FROM ledger_transaction_deletion_batches WHERE id = ?').run(batchId)
  }

  function restoreMember(member: DeletedTransaction, version: number, timestamp: number): void {
    const changes = db.prepare(`
      UPDATE ledger_transactions SET deleted_at = NULL, version = ?, updated_at = ?
      WHERE id = ? AND deleted_at = ? AND version = ?
    `).run(version, timestamp, member.id, member.deletedAt, member.version).changes
    if (changes !== 1) throw new LedgerError('ledger-version-conflict', 409, 'A deletion batch member changed')
  }

  function purge(target: RecoveryTarget): void {
    assertTransactionRecoveryAllowed(purgeBlockedReason(target))
    if (target.batchId !== null) removeBatch(target.batchId)
    const removeMember = db.prepare(`
      DELETE FROM ledger_transactions WHERE id = ? AND deleted_at = ? AND version = ?
    `)
    // Keep the key and fingerprint, while discarding the stored transaction DTO.
    const retireReplay = db.prepare(`
      UPDATE ledger_idempotency
      SET response_status = ?, response_body_json = '{}', result_id = NULL
      WHERE result_type = 'transaction' AND result_id = ?
    `)
    for (const member of target.members) {
      if (removeMember.run(member.id, member.deletedAt, member.version).changes !== 1) {
        throw new LedgerError('ledger-version-conflict', 409, 'A deletion batch member changed')
      }
      retireReplay.run(PURGED_TRANSACTION_REPLAY_STATUS, member.id)
    }
  }

  function cleanup(cutoff: number | null): LedgerTransactionCleanupResult {
    const candidates = db.prepare<number[], CleanupCandidate>(`
      SELECT t.id, t.deleted_at, t.version ${recycleBinRows}
      ${cutoff === null ? '' : 'AND t.deleted_at <= ?'}
      ORDER BY t.deleted_at ASC, t.id ASC
    `).all(...(cutoff === null ? [] : [cutoff]))
    let purgedCount = 0
    const failures: LedgerTransactionCleanupFailure[] = []
    for (const candidate of candidates) {
      try {
        const outcome = runLedgerWrite(db, () => {
          const transaction = repository.getTransaction(candidate.id)
          if (!isDeleted(transaction) || transaction.version !== candidate.version || transaction.deletedAt !== candidate.deleted_at) {
            return cutoff === null ? 'changed' : 'deferred'
          }
          const target = inspect(transaction)
          const blocked = purgeBlockedReason(target)
          if (blocked !== null) return blocked
          // A historical group can contain members deleted at different times.
          if (cutoff !== null && latestDeletionTime(target) > cutoff) return 'deferred'
          purge(target)
          return 'purged'
        })
        if (outcome === 'purged') purgedCount += 1
        else if (outcome !== 'deferred') failures.push({ transactionId: candidate.id, reason: outcome })
      } catch (cause) {
        const reason = cause instanceof LedgerError && cause.code === 'ledger-write-busy' ? 'write-busy' : 'write-failed'
        failures.push({ transactionId: candidate.id, reason })
      }
    }
    return { purgedCount, failures }
  }

  return { recordDeletion, list, requireTarget, removeBatch, restoreMember, purge, cleanup }
}
