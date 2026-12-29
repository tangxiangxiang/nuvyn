import type { LedgerAccountIcon } from './ledgerProtocol.js'

export type LedgerBudgetCycle = {
  /** Stable cycle key and inclusive start (Ledger civil date). */
  start: string
  /** Inclusive end for display. */
  end: string
}

export type LedgerBudgetCyclePreview = {
  previewToken: string
  /** The complete current cycle after applying the new anchor. */
  current: LedgerBudgetCycle
  conflicts: LedgerBudgetCycle[]
  moved: number
}

export type LedgerBudgetChange =
  | { kind: 'default'; amountMinor: number | null }
  | { kind: 'cycle'; cycleStart: string; cycleEnd: string; amountMinor: number | null }
  | { kind: 'inherit'; cycleStart: string; cycleEnd: string }
  | { kind: 'start-day'; startDay: number; previewToken: string }
  | { kind: 'resolve-conflict'; cycleStart: string; cycleEnd: string; keep: string; conflictToken: string }

export type LedgerBudget = {
  cycle: LedgerBudgetCycle
  previousStart: string | null
  nextStart: string | null
  currentStart: string
  startDay: number
  /** Collision from a legacy upgrade; no independent amount is applied until resolved. */
  unresolvedCycles: LedgerBudgetCycle[]
  overrideConflict: { token: string; entries: Array<{ cycleStart: string; amountMinor: number | null }> } | null
  currency: string
  source: 'default' | 'cycle'
  budgetMinor: number | null
  currentDefaultMinor: number | null
  spentMinor: number
  excludedMinor?: number
  actualExpenseMinor?: number
  remainingMinor: number | null
  /** Exact percentage truncated to two decimal places, or null when undefined. */
  usagePercent: string | null
  progress: number
  daysRemaining: number | null
  dailyAllowanceMinor: number | null
}

export type LedgerBudgetExpense = {
  id: string
  title: string
  date: string
  category: string
  icon?: LedgerAccountIcon
  /** Positive = spend; negative = a discount/credit against spend. */
  expenseMinor: number
}

export type LedgerBudgetExpenseCategory = { categoryId: string; name: string; amountMinor: number; icon?: LedgerAccountIcon }

/** Current cycle contributions counted toward the budget (excluding discretionary exclusions). */
export type LedgerBudgetExpenseOverview = {
  budget: LedgerBudget
  categories: LedgerBudgetExpenseCategory[]
  snapshot: string
}

export type LedgerBudgetExpensesPage = {
  budget: LedgerBudget
  rows: LedgerBudgetExpense[]
  /** Net spend for the entire selected cycle/category, independent of the page. */
  totalMinor: number
  /** Complete same-filter daily net spend, including transactions on later pages. */
  days: Array<{ date: string; amountMinor: number }>
  snapshot: string
  nextCursor: string | null
}

export const LEDGER_BUDGET_EXPENSE_PAGE_SIZE = 25
export const LEDGER_BUDGET_EXPENSE_REFRESH_LIMIT = 100
