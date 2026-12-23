import { Temporal } from '@js-temporal/polyfill'
import type { LedgerBudget } from '../../../shared/ledgerBudget'

type RingBudget = Pick<LedgerBudget, 'cycle' | 'currentStart' | 'daysRemaining' | 'budgetMinor' | 'spentMinor' | 'remainingMinor'>
type RingTone = 'normal' | 'near' | 'over'

/** Use the Ledger's civil-date snapshot (remaining days includes today), not
 * the browser's date, timezone, or a second budget-cycle definition. */
export function projectHomeBudgetRing(budget: RingBudget): { timeProgress: number; tone: RingTone } {
  const totalDays = Temporal.PlainDate.from(budget.cycle.start)
    .until(Temporal.PlainDate.from(budget.cycle.end)).days + 1
  const elapsedDays = budget.daysRemaining === null
    ? (budget.cycle.start < budget.currentStart ? totalDays : 0)
    : Math.max(0, Math.min(totalDays, totalDays - budget.daysRemaining))
  const timeProgress = totalDays > 0 ? elapsedDays / totalDays * 100 : 0

  if ((budget.remainingMinor ?? 0) < 0) return { timeProgress, tone: 'over' }
  if (budget.budgetMinor === null || budget.budgetMinor <= 0 || budget.spentMinor <= 0 || totalDays <= 0) {
    return { timeProgress, tone: 'normal' }
  }

  // Day one has no fully elapsed civil day. Use one day's allowance only for
  // the pace comparison; the blue ring still accurately shows zero elapsed.
  // Cross-multiply integer amounts so thresholds are exact without dividing
  // by zero, rounding the usage percentage, or changing financial totals.
  const consumed = BigInt(budget.spentMinor) * BigInt(totalDays)
  const allowance = BigInt(budget.budgetMinor) * BigInt(Math.max(1, elapsedDays))
  const tone = consumed <= allowance ? 'normal' : consumed * 5n <= allowance * 6n ? 'near' : 'over'
  return { timeProgress, tone }
}
