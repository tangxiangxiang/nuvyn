import { Temporal } from '@js-temporal/polyfill'

export function activityCalendar(year: number) {
  const first = Temporal.PlainDate.from({ year, month: 1, day: 1 })
  const offset = first.dayOfWeek - 1
  const weeks = Math.ceil((offset + first.daysInYear) / 7)
  const rows = Array.from({ length: 7 }, () => Array<string | null>(weeks).fill(null))
  const months: { date: string; column: number }[] = []
  for (let i = 0, date = first; i < first.daysInYear; i++, date = date.add({ days: 1 })) {
    const value = date.toString()
    const col = Math.floor((i + offset) / 7)
    rows[(i + offset) % 7]![col] = value
    if (date.day === 1) months.push({ date: value, column: col + 1 })
  }
  return { weeks, rows, months }
}

export function activityLevel(total: number): number {
  return total === 0 ? 0 : total === 1 ? 1 : total <= 3 ? 2 : total <= 5 ? 3 : 4
}
