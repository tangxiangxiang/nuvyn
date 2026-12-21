/** Default changes take effect from their Ledger month forward. A null amount
 * disables budgeting; removing a month override is the only way to inherit. */
export type LedgerBudgetChange =
  | { kind: 'default'; amountMinor: number | null }
  | { kind: 'month'; month: string; amountMinor: number | null }
  | { kind: 'inherit'; month: string }

export type LedgerBudget = {
  month: string
  currentMonth: string
  currency: string
  source: 'default' | 'month'
  budgetMinor: number | null
  currentDefaultMinor: number | null
  spentMinor: number
  remainingMinor: number | null
  /** Exact percentage truncated to two decimal places, or null when undefined. */
  usagePercent: string | null
  progress: number
  daysRemaining: number | null
  dailyAllowanceMinor: number | null
}
