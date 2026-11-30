import type { LedgerCashflowSummary, LedgerTransactionType, LedgerTransferKind, LedgerTrendPoint } from './ledgerProtocol.js'

export const LEDGER_AI_ANALYSIS_KINDS = ['cashflow', 'spending', 'trend', 'repayment'] as const
export type LedgerAiAnalysisKind = typeof LEDGER_AI_ANALYSIS_KINDS[number]
export const LEDGER_FINANCE_READ_KINDS = ['accounts', 'categories', 'details', 'wealth', ...LEDGER_AI_ANALYSIS_KINDS] as const

export interface LedgerFinanceDetailsQuery {
  readonly kind: 'details'
  /** Inclusive Ledger-local dates. Omitted bounds are open. */
  readonly from?: string
  readonly to?: string
  readonly search?: string
  readonly accountId?: string
  readonly categoryId?: string
  readonly type?: LedgerTransactionType
  readonly transferKind?: LedgerTransferKind
  readonly offset: number
  readonly limit?: number
  readonly includeNote: boolean
}

export type LedgerFinanceQuery = LedgerFinanceDetailsQuery
  | { kind: 'accounts'; offset: number }
  | { kind: 'categories'; offset: number }
  | { kind: LedgerAiAnalysisKind | 'wealth'; from: string; to: string; offset: 0 }

export interface LedgerAiAnalysisScope {
  readonly kind: LedgerAiAnalysisKind
  /** Inclusive dates in the Ledger time zone. */
  readonly from: string
  readonly to: string
}

export interface LedgerAiAnalysisSnapshot {
  readonly version: 1
  readonly generatedAt: string
  readonly currency: string
  readonly currencyExponent: number
  readonly timezone: string
  readonly scope: LedgerAiAnalysisScope
  readonly activeTransactionCount: number
  readonly excludedFromStatisticsCount: number
  readonly summary: LedgerCashflowSummary & {
    readonly balanceAfterRepaymentMinor: number
    readonly repaymentInterestNetMinor: number
    readonly repaymentOutflowMinor: number
    readonly withdrawalFeeMinor: number
    /** Period cash movement including any repayments excluded from statistics. */
    readonly actualRepaymentOutflowMinor?: number
  }
  readonly expenseCategories?: readonly {
    readonly name: string
    readonly amountMinor: number
    /** Positive categories' share in hundredths of a percent; non-positive categories have no ordinary share. */
    readonly shareBasisPoints: number | null
  }[]
  readonly omittedExpenseCategoryCount?: number
  readonly trend?: readonly (LedgerTrendPoint & { readonly balanceAfterRepaymentMinor: number })[]
  readonly recurringExpenseExamples?: readonly {
    readonly payee: string
    readonly category: string
    readonly count: number
    readonly totalMinor: number
  }[]
  readonly largestExpenses?: readonly {
    readonly occurredAt: number
    readonly category: string | null
    readonly amountMinor: number
    readonly payee?: string
  }[]
}

/** Live execution phases. The chat stream's done/error events end the run. */
export const FINANCE_AGENT_PHASES = ['preparing', 'reading', 'analyzing'] as const
export type FinanceAgentPhase = typeof FINANCE_AGENT_PHASES[number]
export type FinanceAgentProgress = { type: 'finance_progress'; phase: FinanceAgentPhase }

/** Display metadata only. Never includes a tool's arguments or result. */
const financeOperations = [
  ...LEDGER_FINANCE_READ_KINDS,
  'memory_add', 'memory_update', 'memory_delete',
  'skill_monthly_review', 'skill_spending_analysis', 'skill_debt_analysis', 'skill_cashflow_analysis', 'skill_financial_planning',
  'skill_read', 'skill_create', 'skill_update',
  'query',
] as const
const financeStatuses = ['running', 'success', 'failed', 'cancelled', 'reused'] as const
export type FinanceActivity = {
  id: number
  operation: typeof financeOperations[number]
  status: typeof financeStatuses[number]
}
export type FinanceActivityEvent = { type: 'finance_activity'; activity: FinanceActivity }

export function financeOperation(kind: unknown): FinanceActivity['operation'] {
  return financeOperations.find(operation => operation === kind) ?? 'query'
}

export function parseFinanceActivity(value: unknown): FinanceActivity | undefined {
  if (!value || typeof value !== 'object' || !('id' in value) || !('status' in value) || !('operation' in value)) return
  const { id, status, operation } = value
  const recognizedStatus = financeStatuses.find(item => item === status)
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || !recognizedStatus) return
  return { id, operation: financeOperation(operation), status: recognizedStatus }
}
