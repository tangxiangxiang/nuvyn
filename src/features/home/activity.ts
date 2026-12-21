import { addDays } from '../../../shared/diaryLife'
import { HOME_ACTIVITY_WINDOW_DAYS, type DiaryHomeActivity } from '../../../shared/homeActivity'
import { getLedgerFinanceCalendar } from '../ledger/api'

export type HomeLedgerActivity = {
  kind: 'ledger'
  date: string
  currency: string
  incomeMinor: number
  expenseMinor: number
  repaymentMinor: number
}
export type HomeActivity = DiaryHomeActivity | HomeLedgerActivity

const order = { diary: 0, event: 1, task: 2, ledger: 3 } as const
export function homeActivityKey(row: HomeActivity): string {
  if (row.kind === 'event') return `event:${row.date}:${row.eventId}`
  if (row.kind === 'task') return 'taskId' in row ? `task:${row.taskId}` : `task:${row.seriesId}:${row.occurrenceDate}`
  return `${row.kind}:${row.date}`
}

export function groupHomeActivity(rows: readonly HomeActivity[]) {
  const days = new Map<string, HomeActivity[]>()
  for (const row of rows) {
    const group = days.get(row.date)
    if (group) group.push(row)
    else days.set(row.date, [row])
  }
  const instant = (row: HomeActivity) => 'occurredAt' in row ? row.occurredAt ?? -1 : -1
  return [...days.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([date, entries]) => ({
    date,
    entries: entries.sort((a, b) => order[a.kind] - order[b.kind] || instant(a) - instant(b)
      || homeActivityKey(a).localeCompare(homeActivityKey(b))),
  }))
}

export function homeActivityWindow(end: string) {
  return { start: addDays(end, 1 - HOME_ACTIVITY_WINDOW_DAYS), end }
}

/** Use the existing calendar's canonical spend, repayment and exclusions,
 * preserving its configured civil dates rather than reclassifying rows. */
export async function readHomeLedgerActivity(start: string, end: string, today: string, signal: AbortSignal): Promise<HomeLedgerActivity[]> {
  if (start > today) return []
  end = end > today ? today : end
  const months = [...new Set([start.slice(0, 7), end.slice(0, 7)])]
  const results = await Promise.all(months.map(async month => {
    const first = `${month}-01`
    const result = await getLedgerFinanceCalendar(month, first, addDays(first, 41), signal)
    return result.days.filter(day => day.date.startsWith(month) && day.date >= start && day.date <= end
      && (day.incomeMinor || day.expenseMinor || day.repaymentMinor))
      .map((day): HomeLedgerActivity => ({
        kind: 'ledger', currency: result.currency, date: day.date,
        incomeMinor: day.incomeMinor, expenseMinor: day.expenseMinor, repaymentMinor: day.repaymentMinor,
      }))
  }))
  return results.flat()
}
