/** Ledger Exchange v1. A baseline is read-only; proposals are separate files.
 * These are transport contracts, not SQLite schemas or mutation DTOs. */
import type {
  LedgerAccountDto, LedgerCategoryDto, LedgerSettingsDto,
  LedgerIncomeTransactionDto, LedgerExpenseTransactionDto,
  LedgerTransferTransactionDto, LedgerAdjustmentTransactionDto,
} from './ledgerProtocol.js'

export const LEDGER_EXCHANGE_FORMAT = 'nuvyn-ledger-exchange' as const
export const LEDGER_CHANGESET_FORMAT = 'nuvyn-ledger-changeset' as const
export const LEDGER_EXCHANGE_VERSION = 1 as const

export type LedgerExchangeAccount = Omit<LedgerAccountDto, 'icon' | 'cardNumber'>
export type LedgerExchangeCategory = Omit<LedgerCategoryDto, 'icon'> & {
  readonly isDefault: boolean
  readonly sortOrder: number
}
type Atomic<T> = Omit<T, 'budgetExpenseMinor' | 'bundle'>
export type LedgerExchangeTransaction =
  | Atomic<LedgerIncomeTransactionDto> | Atomic<LedgerExpenseTransactionDto>
  | Atomic<LedgerTransferTransactionDto> | Atomic<LedgerAdjustmentTransactionDto>

export interface LedgerExchangeBaselineReference {
  readonly sourceLedgerId: string
  readonly fingerprint: string
}

export interface LedgerExchangeBudget {
  readonly startDay: number
  readonly amounts: readonly { readonly cycleStart: string; readonly kind: 'default' | 'cycle'; readonly amountMinor: number | null }[]
}

export interface LedgerExchangeRecoveryBatch {
  readonly id: string
  readonly rootTransactionId: string
  readonly deletedAt: number
  readonly memberCount: number
}

export interface LedgerExchangeRecoveryMember {
  readonly transactionId: string
  readonly batchId: string
  readonly deletedVersion: number
}

export interface LedgerExchangeState {
  readonly sourceLedgerId: string
  readonly revision: number
  readonly settings: Omit<LedgerSettingsDto, 'accountIcons'>
  readonly accounts: readonly LedgerExchangeAccount[]
  readonly categories: readonly LedgerExchangeCategory[]
  readonly transactions: readonly LedgerExchangeTransaction[]
  readonly budget: LedgerExchangeBudget
  readonly recovery: {
    readonly batches: readonly LedgerExchangeRecoveryBatch[]
    readonly members: readonly LedgerExchangeRecoveryMember[]
  }
  readonly projectReferences: readonly { readonly projectId: string; readonly transactionId: string; readonly createdAt: number }[]
  readonly checks: {
    readonly incomeMinor: number
    readonly expenseMinor: number
    readonly repaymentMinor: number
  }
}

export interface LedgerExchangeSnapshot {
  readonly format: typeof LEDGER_EXCHANGE_FORMAT
  readonly version: typeof LEDGER_EXCHANGE_VERSION
  readonly exportedAt: string
  readonly fingerprint: string
  readonly state: LedgerExchangeState
}

/** No financial fields are representable in a proposal. Deductions only
 * have a name in the existing model, not a note. Rename by stable item ID. */
export type LedgerExchangeChange =
  | { readonly kind: 'account'; readonly id: string; readonly expectedVersion: number; readonly name: string }
  | { readonly kind: 'category'; readonly id: string; readonly expectedVersion: number; readonly name: string }
  | { readonly kind: 'transaction'; readonly id: string; readonly expectedVersion: number; readonly fields: {
    readonly payee?: string; readonly location?: string; readonly note?: string; readonly categoryId?: string
    readonly deductionNames?: readonly { readonly id: string; readonly name: string }[]
  } }

/** A merge means reassigning eligible transactions, not deleting the source
 * category or its historical references. Phase 2 expands and previews it. */
export interface LedgerExchangeChangeSet {
  readonly format: typeof LEDGER_CHANGESET_FORMAT
  readonly version: typeof LEDGER_EXCHANGE_VERSION
  readonly baseline: LedgerExchangeBaselineReference
  readonly changes: readonly LedgerExchangeChange[]
  readonly categoryMappings: readonly { readonly fromCategoryId: string; readonly toCategoryId: string }[]
}
