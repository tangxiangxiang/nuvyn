import { Temporal } from '@js-temporal/polyfill'

type Date = Temporal.PlainDate
const compare = Temporal.PlainDate.compare

function anchor(date: Date, startDay: number): Date {
  return date.with({ day: Math.min(startDay, date.daysInMonth) })
}

/** One global monthly anchor; short months use their last civil day. */
export function naturalBudgetCycle(date: Date, startDay: number) {
  const candidate = anchor(date, startDay)
  const start = compare(date, candidate) < 0 ? anchor(date.subtract({ months: 1 }), startDay) : candidate
  return { start, until: anchor(start.add({ months: 1 }), startDay) }
}

export type BudgetOverrideRow = { cycleStart: string; amountMinor: number | null }

/** Assign each old anchor to exactly one new cycle, without combining amounts. */
export function groupBudgetOverrides(rows: readonly BudgetOverrideRow[], startDay: number) {
  const groups = new Map<string, BudgetOverrideRow[]>()
  for (const row of rows) {
    const target = naturalBudgetCycle(Temporal.PlainDate.from(row.cycleStart), startDay).start.toString()
    const group = groups.get(target)
    if (group) group.push(row)
    else groups.set(target, [row])
  }
  return groups
}
