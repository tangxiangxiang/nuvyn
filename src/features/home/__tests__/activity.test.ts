import { describe, expect, it, vi } from 'vitest'
import { getLedgerFinanceCalendar } from '../../ledger/api'
import { homeActivityKey, readHomeLedgerMonth } from '../activity'
import { dayPosition, positionDay, rangeMonths, timelineDate, timelineDay, timelineRange, timelineScale } from '../timelineGeometry'

vi.mock('../../ledger/api', () => ({ getLedgerFinanceCalendar: vi.fn() }))

describe('Home timeline', () => {
  it('maps civil days reversibly across DST, the leap day and a new year', () => {
    const origin = timelineDay('2023-12-31')
    for (const scale of ['day', 'week', 'month'] as const) {
      for (const date of ['2023-12-31', '2024-01-01', '2024-02-29', '2024-03-10', '2024-03-11']) {
        const ordinal = timelineDay(date)
        const x = dayPosition(ordinal, origin, scale)
        expect(timelineDate(positionDay(x, origin, scale))).toBe(date)
        expect(dayPosition(ordinal + 1, origin, scale) - x).toBe(timelineScale[scale])
      }
    }
    expect(rangeMonths(timelineDay('2023-12-31'), timelineDay('2024-02-29'))).toEqual(['2023-12', '2024-01', '2024-02'])
  })

  it('renders only a bounded viewport and buffer regardless of total span', () => {
    const first = timelineDay('2023-12-01')
    const last = timelineDay('2026-05-01')
    const day = timelineDay('2024-02-29')
    const range = timelineRange(dayPosition(day, first, 'week'), 430, first, last, 'week', 3)
    expect(range).toEqual({ first: day - 3, last: day + 9 })
    expect(timelineRange(0, 430, first, last, 'week', 3).first).toBe(first)
  })

  it('keeps each completed recurrence identity even when multiple completions share a day', () => {
    const event = { kind: 'task', seriesId: 'one', date: '2024-03-01', title: '', occurredAt: 10 } as const
    expect(homeActivityKey({ ...event, occurrenceDate: '2024-02-28' }))
      .not.toBe(homeActivityKey({ ...event, occurrenceDate: '2024-02-29' }))
  })

  it('uses canonical Ledger aggregates without overlapping months or reporting future dates', async () => {
    const makeDay = (date: string, incomeMinor: number, expenseMinor: number, repaymentMinor: number) =>
      ({ date, incomeMinor, expenseMinor, repaymentMinor, netMinor: 1 })
    const read = vi.mocked(getLedgerFinanceCalendar)
    read.mockImplementation(async (month, visibleStartDate, visibleEndDate) => ({
      month, visibleStartDate, visibleEndDate, currencyExponent: 2, timezone: 'Asia/Shanghai',
      incomeMinor: 900, expenseMinor: 250, repaymentMinor: 110, currency: 'CNY', days: [
        makeDay('2024-02-29', 900, 250, 110), makeDay('2024-03-01', 0, 0, 0),
        makeDay('2024-03-02', 90, 0, 0), makeDay('2024-03-03', 20, 0, 0),
      ],
    }))
    const signal = new AbortController().signal
    expect(await readHomeLedgerMonth('2024-02', '2024-03-02', signal)).toEqual([
      { date: '2024-02-29', currency: 'CNY', incomeMinor: 900, expenseMinor: 250, repaymentMinor: 110 },
    ])
    expect(await readHomeLedgerMonth('2024-03', '2024-03-02', signal)).toEqual([
      { date: '2024-03-02', currency: 'CNY', incomeMinor: 90, expenseMinor: 0, repaymentMinor: 0 },
    ])
    expect(read).toHaveBeenCalledTimes(2)
  })
})
