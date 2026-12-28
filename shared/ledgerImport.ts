import type { LedgerExchangeBaselineReference, LedgerExchangeChangeSet } from './ledgerExchange.js'

export type LedgerImportRecordKind = 'account' | 'category' | 'transaction'
export type LedgerImportChangeSource = 'direct' | 'mapping' | 'derived'
export type LedgerImportFieldValue = string | number | boolean | null | readonly { id: string; name: string; amountMinor: number }[]
export interface LedgerImportDifference {
  readonly kind: LedgerImportRecordKind
  readonly id: string
  readonly expectedVersion: number
  readonly nextVersion: number
  readonly source: LedgerImportChangeSource
  readonly identity: string
  readonly transactionType?: 'income' | 'expense' | 'transfer' | 'adjustment'
  readonly occurredAt?: number
  readonly amountMinor?: number
  readonly fields: readonly { field: string; before: LedgerImportFieldValue; after: LedgerImportFieldValue; source: LedgerImportChangeSource }[]
}
export interface LedgerImportMapping {
  readonly fromCategoryId: string
  readonly toCategoryId: string
  readonly transactionIds: readonly string[]
  readonly excludedDeleted: number
  readonly excludedCompanions: number
}
export interface LedgerImportNoOp {
  readonly kind: LedgerImportRecordKind
  readonly id: string
  readonly expectedVersion: number
}
export interface LedgerImportCategoryTotal {
  readonly id: string
  readonly name: string
  readonly kind: 'income' | 'expense'
  readonly count: number
  readonly recordCount: number
  readonly amountMinor: number
}
export interface LedgerImportReconciliation {
  readonly accounts: readonly { id: string; balanceMinor: number }[]
  readonly totals: { incomeMinor: number; expenseMinor: number; repaymentMinor: number }
  readonly deductions: { count: number; amountMinor: number; grossMinor: number; netMinor: number }
  readonly transactions: { atomic: number; logical: number; deleted: number }
  readonly months: readonly { month: string; incomeMinor: number; expenseMinor: number; repaymentMinor: number }[]
  readonly accountMonths: readonly { accountId: string; month: string; increaseMinor: number; decreaseMinor: number }[]
  readonly budgetCycles: readonly { start: string; end: string; spentMinor: number }[]
  readonly activity: readonly { date: string; ledger: number }[]
  readonly projectReferences: number
  readonly recoveryBatches: number
  readonly archivedAccounts: number
  readonly archivedCategories: number
}
export interface LedgerImportPlan {
  readonly format: 'nuvyn-ledger-import-preview'
  readonly version: 1
  readonly baseline: LedgerExchangeBaselineReference
  readonly changeSetFingerprint: string
  readonly planFingerprint: string
  readonly asOf: string
  readonly overview: {
    readonly canContinue: boolean
    readonly accounts: number
    readonly categories: number
    readonly logicalTransactions: number
    readonly atomicTransactions: number
    readonly mappings: number
    readonly noOps: number
    readonly blockers: number
  }
  readonly differences: readonly LedgerImportDifference[]
  readonly mappings: readonly LedgerImportMapping[]
  readonly noOps: readonly LedgerImportNoOp[]
  readonly executionOrder: readonly LedgerImportNoOp[]
  readonly reconciliation: { readonly before: LedgerImportReconciliation; readonly after: LedgerImportReconciliation; readonly equal: true }
  readonly categoryDifferences: readonly { id: string; before: LedgerImportCategoryTotal; after: LedgerImportCategoryTotal }[]
  readonly affectedMonths: readonly string[]
  readonly affectedBudgetCycles: readonly string[]
  readonly warnings: readonly string[]
}

/** The user retains the complete authenticated instance backup independently.
 * This short-lived signed proof is not an instance restore credential. */
export interface LedgerImportBackupProof {
  readonly backupId: string
  readonly expiresAt: number
  readonly proof: string
}
export interface LedgerImportApplyRequest {
  readonly changeSet: LedgerExchangeChangeSet
  readonly confirmed: true
  readonly confirmedChangeSetFingerprint: string
  readonly confirmedPlanFingerprint: string
  readonly asOf: string
  readonly backup: LedgerImportBackupProof
}
export interface LedgerImportApplyResult {
  readonly status: 'applied'
  readonly idempotencyKey: string
  readonly originalFingerprint: string
  readonly resultFingerprint: string
  readonly planFingerprint: string
  readonly changed: Omit<LedgerImportPlan['overview'], 'canContinue' | 'blockers'>
  readonly reconciliationPassed: true
  readonly backupId: string
  readonly committedAt: string
}
export const LEDGER_IMPORT_BACKUP_PATH = '/api/ledger/exchange-backup-verify'
