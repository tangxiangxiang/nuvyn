import type { LedgerTransferFeeMode } from './ledgerProtocol.js'

export const LEDGER_BOOKKEEPING_INPUT_LIMIT = 600

export const ledgerBookkeepingTypes = ['expense', 'income', 'transfer', 'repayment', 'withdrawal', 'adjustment'] as const
export type LedgerBookkeepingType = typeof ledgerBookkeepingTypes[number]

/** Absent uses the form default; unresolved must be completed by the user. */
export const ledgerBookkeepingUnresolved = 'unresolved' as const

export interface LedgerBookkeepingDraft {
  readonly type: LedgerBookkeepingType
  readonly amount: string | null
  readonly accountId: string | null
  readonly categoryId: string | null
  readonly fromAccountId: string | null
  readonly toAccountId: string | null
  readonly fee: string | null | typeof ledgerBookkeepingUnresolved
  readonly feeMode: LedgerTransferFeeMode | null | typeof ledgerBookkeepingUnresolved
  readonly date: string | null
  readonly time: string | null
  readonly needsDateTime: boolean
  readonly payee: string
  readonly location: string
  readonly note: string
}
