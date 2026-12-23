import { Temporal } from '@js-temporal/polyfill'
import type { LedgerBudget } from '../../../shared/ledgerBudget'

type RingBudget = Pick<LedgerBudget, 'cycle' | 'currentStart' | 'daysRemaining' | 'budgetMinor' | 'remainingMinor'>
type RingTone = 'normal' | 'depleted'

/** Use the Ledger's civil-date snapshot (remaining days includes today), not
 * the browser's date, timezone, or a second budget-cycle definition. */
export function projectHomeBudgetRing(budget: RingBudget): {
  timeProgress: number
  remainingProgress: number
  remainingPercent: string | null
  tone: RingTone
} {
  const totalDays = Temporal.PlainDate.from(budget.cycle.start)
    .until(Temporal.PlainDate.from(budget.cycle.end)).days + 1
  const elapsedDays = budget.daysRemaining === null
    ? (budget.cycle.start < budget.currentStart ? totalDays : 0)
    : Math.max(0, Math.min(totalDays, totalDays - budget.daysRemaining))
  const timeProgress = totalDays > 0 ? elapsedDays / totalDays * 100 : 0
  const { budgetMinor, remainingMinor } = budget

  // Preserve the undefined-ratio presentation for zero/unset budgets and
  // overflowed remaining amounts. Never infer an imprecise amount from spend.
  if (budgetMinor === null || budgetMinor <= 0 || remainingMinor === null) {
    return { timeProgress, remainingProgress: 0, remainingPercent: null,
      tone: (remainingMinor ?? 0) < 0 ? 'depleted' : 'normal' }
  }

  // Match Ledger's two-decimal percentage precision using exact minor units,
  // but do not clamp the label: overspend is negative and rebates may exceed 100%.
  const basis = BigInt(remainingMinor) * 10000n / BigInt(budgetMinor)
  const absolute = basis < 0 ? -basis : basis
  const fraction = String(absolute % 100n).padStart(2, '0').replace(/0+$/, '')
  const remainingPercent = `${remainingMinor < 0 ? '-' : ''}${absolute / 100n}${fraction ? '.' + fraction : ''}`
  const remainingProgress = Math.max(0, Math.min(100, remainingMinor / budgetMinor * 100))
  return { timeProgress, remainingProgress, remainingPercent, tone: remainingMinor > 0 ? 'normal' : 'depleted' }
}
