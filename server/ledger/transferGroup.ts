import type { Database } from 'better-sqlite3'
import { ledgerTransactionFromRow, type LedgerTransaction, type TransferTransaction } from './domain.js'

/** Require the original pair before projecting or changing a grouped transfer. */
export function transferCompanion(
  parent: TransferTransaction,
  members: readonly LedgerTransaction[],
  categories: { findCategoryBySystemKey(key: 'interest' | 'fee'): { id: string } | null | undefined },
) {
  if (!parent.groupId || parent.transferKind === 'general' || members.length !== 2
    || !members.some(row => row.id === parent.id)) return
  const charge = members.find(row => row.id !== parent.id)
  if (!charge || (charge.type !== 'expense' && charge.type !== 'income')
    || charge.groupId !== parent.groupId || charge.deletedAt !== parent.deletedAt
    || charge.accountId !== parent.fromAccountId || charge.occurredAt !== parent.occurredAt
    || (parent.interestExcludedFromBudget && (parent.transferKind !== 'repayment' || charge.type !== 'expense'))
    || (charge.type === 'income' && (parent.transferKind !== 'repayment' || charge.amountMinor >= parent.amountMinor))) return
  const key = parent.transferKind === 'repayment' ? 'interest' : 'fee'
  if (charge.categoryId === categories.findCategoryBySystemKey(key)?.id) return charge
}

/** Deleted fee tombstones can legitimately outlive a detached parent. */
export function hasInvalidActiveTransferGroups(db: Database): boolean {
  const categories = db.prepare('SELECT id FROM ledger_categories WHERE system_key = ?')
  const lookup = { findCategoryBySystemKey: (key: string) => categories.get(key) as { id: string } | undefined }
  const rows = db.prepare(`SELECT * FROM ledger_transactions
    WHERE group_id IS NOT NULL AND deleted_at IS NULL ORDER BY group_id`)
  let group: LedgerTransaction[] = []
  function valid() {
    const parent = group.find(row => row.type === 'transfer')
    return parent && transferCompanion(parent, group, lookup)
  }
  for (const raw of rows.iterate()) {
    let row: LedgerTransaction
    try { row = ledgerTransactionFromRow(raw) } catch { return true }
    if (group.length && group[0]!.groupId !== row.groupId) {
      if (!valid()) return true
      group = []
    }
    group.push(row)
    if (group.length > 2) return true
  }
  return group.length > 0 && !valid()
}
