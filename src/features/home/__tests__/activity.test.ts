import { describe, expect, it, vi } from 'vitest'
import { getLedgerFinanceCalendar } from '../../ledger/api'
import { groupHomeActivity, homeActivityWindow, readHomeLedgerActivity } from '../activity'

vi.mock('../../ledger/api', () => ({ getLedgerFinanceCalendar: vi.fn() }))

describe('Home activity', () => {
  it('uses consecutive civil date windows without shifting leap day in browser time', () => {
    expect(homeActivityWindow('2024-03-03')).toEqual({ start: '2024-02-19', end: '2024-03-03' })
    expect(homeActivityWindow('2024-02-18')).toEqual({ start: '2024-02-05', end: '2024-02-18' })
  })

  it('groups by module business dates, with stable intra-day ordering', () => {
    const date = '2024-02-29'
    const journal = { kind: 'diary', date } as const
    const older = { kind: 'diary', date: '2024-02-28' } as const
    const event = { kind: 'event', date, eventId: 'one', title: 'event', emoji: '🎯', occurredAt: null } as const
    const earlier = { kind: 'task', date, taskId: 'one', title: 'first', occurredAt: 1 } as const
    const later = { kind: 'task', date, seriesId: 'one', occurrenceDate: '2024-02-27', title: 'later', occurredAt: 2 } as const
    expect(groupHomeActivity([later, older, event, earlier, journal])).toEqual([
      { date, entries: [journal, event, earlier, later] }, { date: older.date, entries: [older] },
    ])
  })

  it('uses canonical Ledger aggregates without adding overlapping month spillover or future days', async () => {
    const makeDay = (date: string, incomeMinor: number, expenseMinor: number, repaymentMinor: number) =>
      ({ date, incomeMinor, expenseMinor, repaymentMinor, netMinor: 1 })
    const read = vi.mocked(getLedgerFinanceCalendar)
    read.mockImplementation(async (month, visibleStartDate, visibleEndDate) => ({
      month, visibleStartDate, visibleEndDate, currencyExponent: 2, timezone: 'Asia/Shanghai',
      incomeMinor: 900, expenseMinor: 250, repaymentMinor: 110, currency: 'CNY', days: [
        makeDay('2024-02-29', 900, 250, 110),
        makeDay('2024-03-01', 0, 0, 0),
        makeDay('2024-03-02', 90, 0, 0),
        makeDay('2024-03-03', 20, 0, 0),
      ],
    }))
    const signal = new AbortController().signal
    expect(await readHomeLedgerActivity('2024-02-19', '2024-03-03', '2024-03-02', signal)).toEqual([
      { kind: 'ledger', date: '2024-02-29', currency: 'CNY', incomeMinor: 900, expenseMinor: 250, repaymentMinor: 110 },
      { kind: 'ledger', date: '2024-03-02', currency: 'CNY', incomeMinor: 90, expenseMinor: 0, repaymentMinor: 0 },
    ])
    expect(read).toHaveBeenCalledTimes(2)
  })
})
