import { describe, expect, it } from 'vitest'
import { calendarDateForInstant, calendarHourForInstant, calendarNativeGridCellCount, calendarSupplementalDates, calendarVisibleDates, nextCalendarClockBoundary } from '../calendarAdapter'

describe('calendar time zone helpers', () => {
  it('uses the requested calendar time zone for local dates and hours', () => {
    const instant = Date.parse('2026-11-30T16:30:00.000Z')

    expect(calendarDateForInstant(instant, 'Asia/Shanghai')).toBe('2026-12-01')
    expect(calendarHourForInstant(instant, 'Asia/Shanghai')).toBe(0)
  })

  it('schedules lunar time updates at the next local boundary and midnight', () => {
    const beforeZi = Date.parse('2026-11-30T14:30:00.000Z')
    const lateZi = Date.parse('2026-11-30T15:30:00.000Z')
    const earlyZi = Date.parse('2026-11-30T16:30:00.000Z')

    expect(nextCalendarClockBoundary(beforeZi, 'Asia/Shanghai')).toBe(Date.parse('2026-11-30T15:00:00.000Z'))
    expect(nextCalendarClockBoundary(lateZi, 'Asia/Shanghai')).toBe(Date.parse('2026-11-30T16:00:00.000Z'))
    expect(nextCalendarClockBoundary(earlyZi, 'Asia/Shanghai')).toBe(Date.parse('2026-11-30T17:00:00.000Z'))
  })

  it('fills Naive UI short month grids to a fixed six by seven date grid', () => {
    expect(calendarSupplementalDates('2026-11', 'en')).toEqual([
      '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12',
    ])
    expect(calendarSupplementalDates('2026-11-01', 'en')).toHaveLength(7)
    expect(calendarSupplementalDates('2026-02', 'en')).toHaveLength(14)
    expect(calendarSupplementalDates('2026-11', 'zh')).toHaveLength(0)
  })

  it.each([
    ['2021-02', 'zh', 28],
    ['2021-03', 'zh', 35],
    ['2026-11', 'zh', 42],
    ['2026-02', 'en', 28],
    ['2026-03', 'en', 35],
    ['2026-08', 'en', 42],
  ] as const)('completes %s (%s locale) from %s native date cells', (month, locale, nativeCount) => {
    expect(calendarNativeGridCellCount(month, locale)).toBe(nativeCount)
    expect(nativeCount + calendarSupplementalDates(month, locale).length).toBe(42)
  })

  it('uses locale-specific week starts when calculating a month grid', () => {
    expect(calendarNativeGridCellCount('2026-11', 'zh')).toBe(42)
    expect(calendarNativeGridCellCount('2026-11', 'en')).toBe(35)
    expect(calendarNativeGridCellCount('invalid', 'en')).toBe(0)
  })

  it.each([
    ['2026-10', 'zh', '2026-09-28', '2026-11-08'],
    ['2026-10', 'en', '2026-09-27', '2026-11-07'],
    ['2024-02', 'zh', '2024-01-29', '2024-03-10'],
  ])('exposes the exact 42 visible dates for %s (%s locale)', (month, locale, first, last) => {
    const dates = calendarVisibleDates(month, locale)
    expect(dates).toHaveLength(42)
    expect(dates[0]).toBe(first)
    expect(dates.at(-1)).toBe(last)
    expect(dates).toEqual(expect.arrayContaining([`${month}-01`]))
    expect(dates).toEqual(expect.arrayContaining([`${month}-${month === '2024-02' ? '29' : '31'}`]))
  })
})
