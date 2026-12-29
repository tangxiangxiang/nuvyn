// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  formatLedgerBudgetCycle,
  ledgerBudgetDisplayBounds,
  formatLedgerDateTime,
  formatLedgerPeriodLabel,
  formatLedgerPeriodPickerLabel,
  formatLedgerTransactionDateTime,
  instantFromLedgerDate,
  instantFromLocalDateTime,
  ledgerDateFilterRangeFromPeriod,
  localDateTimeInputFromInstant,
  openingDateInputFromInstant,
} from '../time'
import { parseLedgerRouteDate } from '../periodNavigation'

describe('Ledger timezone presentation boundary', () => {
  it('round-trips a Ledger-local datetime through a UTC instant', () => {
    const instant = instantFromLocalDateTime('2026-08-20T09:30', 'Asia/Shanghai')
    expect(localDateTimeInputFromInstant(instant, 'Asia/Shanghai')).toBe('2026-08-20T09:30')
    expect(localDateTimeInputFromInstant(instant, 'UTC')).toBe('2026-08-20T01:30')
  })

  it('formats using the explicit Ledger timezone rather than the browser default', () => {
    const instant = instantFromLocalDateTime('2026-08-20T00:30', 'Asia/Shanghai')
    expect(formatLedgerDateTime(instant, 'Asia/Shanghai')).toContain('2026')
  })

  it('formats transaction timestamps with zero-padded numeric date and time', () => {
    const instant = instantFromLocalDateTime('2026-09-13T00:11', 'Asia/Shanghai')
    expect(formatLedgerTransactionDateTime(instant, 'Asia/Shanghai')).toBe('2026/09/13 00:11')
  })

  it('formats today at calendar-date granularity', () => {
    const startAt = instantFromLocalDateTime('2026-09-05T00:00', 'Asia/Shanghai')
    const endAt = instantFromLocalDateTime('2026-09-06T00:00', 'Asia/Shanghai')

    expect(formatLedgerPeriodLabel('today', startAt, endAt, 'Asia/Shanghai')).toBe('2026年9月5日')
    expect(formatLedgerPeriodLabel('today', startAt, endAt, 'Asia/Shanghai')).not.toMatch(/00:00|23:59/)
  })

  it('formats week, month, and year at their period granularity', () => {
    const shanghaiMidnight = (date: string) => instantFromLocalDateTime(`${date}T00:00`, 'Asia/Shanghai')

    expect(formatLedgerPeriodLabel('week', shanghaiMidnight('2026-08-31'), shanghaiMidnight('2026-09-07'), 'Asia/Shanghai'))
      .toBe('2026年8月31日 – 9月6日')
    expect(formatLedgerPeriodLabel('week', shanghaiMidnight('2026-12-28'), shanghaiMidnight('2027-01-04'), 'Asia/Shanghai'))
      .toBe('2026年12月28日 – 2027年1月3日')
    expect(formatLedgerPeriodLabel('month', shanghaiMidnight('2026-09-01'), shanghaiMidnight('2026-10-01'), 'Asia/Shanghai'))
      .toBe('2026年9月')
    expect(formatLedgerPeriodLabel('year', shanghaiMidnight('2026-01-01'), shanghaiMidnight('2027-01-01'), 'Asia/Shanghai'))
      .toBe('2026年')
  })

  it('matches the Naive UI picker text for each period type', () => {
    expect(formatLedgerPeriodPickerLabel('today', '2026-09-08')).toBe('2026-09-08')
    expect(formatLedgerPeriodPickerLabel('week', '2026-09-08')).toBe('2026-37周')
    expect(formatLedgerPeriodPickerLabel('month', '2026-09-08')).toBe('2026-09')
    expect(formatLedgerPeriodPickerLabel('year', '2026-09-08')).toBe('2026')
    expect(formatLedgerPeriodPickerLabel('week', '2027-01-01')).toBe('2026-53周')
  })

  it('uses the Ledger timezone when determining the displayed calendar date', () => {
    const instant = Date.UTC(2026, 8, 4, 16, 30)

    expect(formatLedgerPeriodLabel('today', instant, instant + 86_400_000, 'Asia/Shanghai')).toBe('2026年9月5日')
    expect(formatLedgerPeriodLabel('today', instant, instant + 86_400_000, 'America/Los_Angeles')).toBe('2026年9月4日')
  })

  it('keeps canonical date-only values stable for representative calendar dates', () => {
    for (const date of ['2026-01-01', '2026-02-28', '2026-12-31']) {
      expect(parseLedgerRouteDate(date)).toBe(date)
      const start = instantFromLedgerDate(date, 'Asia/Shanghai', 'start')
      expect(openingDateInputFromInstant(start, 'Asia/Shanghai')).toBe(date)
    }

    expect(parseLedgerRouteDate('')).toBeNull()
  })

  it('uses Ledger-zone boundaries for date-only filters rather than browser-zone boundaries', () => {
    const expected: Record<string, readonly [number, number]> = {
      UTC: [1767225600000, 1767312000000],
      'Asia/Shanghai': [1767196800000, 1767283200000],
      'America/New_York': [1767243600000, 1767330000000],
    }

    for (const [timezone, [start, end]] of Object.entries(expected)) {
      expect(instantFromLedgerDate('2026-01-01', timezone, 'start')).toBe(start)
      expect(instantFromLedgerDate('2026-01-01', timezone, 'end')).toBe(end)
    }
  })

  it('converts a Shanghai half-open month into an inclusive route date range', () => {
    const startAt = instantFromLedgerDate('2026-09-01', 'Asia/Shanghai', 'start')
    const endAt = instantFromLedgerDate('2026-10-01', 'Asia/Shanghai', 'start')

    expect(ledgerDateFilterRangeFromPeriod(startAt, endAt, 'Asia/Shanghai')).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    })
    expect(instantFromLedgerDate('2026-09-01', 'Asia/Shanghai', 'start')).toBe(startAt)
    expect(instantFromLedgerDate('2026-09-30', 'Asia/Shanghai', 'end')).toBe(endAt)
  })

  it('keeps a single-day period on one inclusive route date', () => {
    const startAt = instantFromLedgerDate('2026-09-05', 'Asia/Shanghai', 'start')
    const endAt = instantFromLedgerDate('2026-09-06', 'Asia/Shanghai', 'start')

    expect(ledgerDateFilterRangeFromPeriod(startAt, endAt, 'Asia/Shanghai')).toEqual({
      from: '2026-09-05',
      to: '2026-09-05',
    })
  })

  it('preserves a cross-year week boundary from the server', () => {
    const startAt = instantFromLedgerDate('2025-12-29', 'Asia/Shanghai', 'start')
    const endAt = instantFromLedgerDate('2026-01-05', 'Asia/Shanghai', 'start')

    expect(ledgerDateFilterRangeFromPeriod(startAt, endAt, 'Asia/Shanghai')).toEqual({
      from: '2025-12-29',
      to: '2026-01-04',
    })
  })

  it('round-trips a DST transition day in the Ledger timezone', () => {
    const timezone = 'America/New_York'
    const startAt = instantFromLedgerDate('2026-03-08', timezone, 'start')
    const endAt = instantFromLedgerDate('2026-03-08', timezone, 'end')

    expect(ledgerDateFilterRangeFromPeriod(startAt, endAt, timezone)).toEqual({
      from: '2026-03-08',
      to: '2026-03-08',
    })
    expect(instantFromLedgerDate('2026-03-08', timezone, 'start')).toBe(startAt)
    expect(instantFromLedgerDate('2026-03-08', timezone, 'end')).toBe(endAt)
  })

  it('preserves original precision and rejects newly entered ambiguous or skipped times', () => {
    expect(() => instantFromLocalDateTime('2026-03-08T02:30', 'America/New_York')).toThrow(RangeError)
    expect(() => instantFromLocalDateTime('2026-11-01T01:30', 'America/New_York')).toThrow(RangeError)
    for (const original of [1793511045678, 1793514645678, 1772955045678]) {
      const local = localDateTimeInputFromInstant(original, 'America/New_York')
      expect(instantFromLocalDateTime(local, 'America/New_York', original)).toBe(original)
    }

    expect(localDateTimeInputFromInstant(1772955000000, 'America/New_York')).toBe('2026-03-08T03:30')
    expect(localDateTimeInputFromInstant(1793511000000, 'America/New_York')).toBe('2026-11-01T01:30')
  })
})

describe('budget interval presentation', () => {
  it.each([
    [{ start: '2026-12-20', end: '2027-01-19' }, '2026.12.20 — 2027.01.20', true],
    [{ start: '2028-02-01', end: '2028-02-29' }, '2028.02.01 — 2028.03.01', true],
    [{ start: '2026-02-28', end: '2026-03-30' }, '2026.02.28 — 2026.03.31', true],
    [{ start: '9999-12-01', end: '9999-12-31' }, '9999.12.01 — 9999.12.31', false],
  ] as const)('formats %o without changing the original inclusive dates', (cycle, label, exclusive) => {
    const before = { ...cycle }
    expect(formatLedgerBudgetCycle(cycle)).toBe(label)
    expect(ledgerBudgetDisplayBounds(cycle).endExclusive).toBe(exclusive)
    expect(cycle).toEqual(before)
  })
})
