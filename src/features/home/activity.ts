import { addDays } from '../../../shared/diaryLife'
import type { DiaryHomeActivity } from '../../../shared/homeActivity'
import { getLedgerFinanceCalendar } from '../ledger/api'

export type HomeLedgerActivity = {
  date: string
  currency: string
  incomeMinor: number
  expenseMinor: number
  repaymentMinor: number
}

export function homeActivityKey(row: DiaryHomeActivity): string {
  if (row.kind === 'event') return `event:${row.date}:${row.eventId}`
  if (row.kind === 'task') return 'taskId' in row ? `task:${row.taskId}` : `task:${row.seriesId}:${row.occurrenceDate}`
  return `diary:${row.date}`
}

/** Use the Ledger calendar projection, including its spend exclusions,
 * currency, repayment principal and configured civil dates. */
export async function readHomeLedgerMonth(month: string, today: string, signal: AbortSignal): Promise<HomeLedgerActivity[]> {
  if (month > today.slice(0, 7)) return []
  const first = `${month}-01`
  const result = await getLedgerFinanceCalendar(month, first, addDays(first, 41), signal)
  return result.days.filter(day => day.date.startsWith(month) && day.date <= today
    && (day.incomeMinor || day.expenseMinor || day.repaymentMinor))
    .map(day => ({
      currency: result.currency, date: day.date,
      incomeMinor: day.incomeMinor, expenseMinor: day.expenseMinor, repaymentMinor: day.repaymentMinor,
    }))
}
