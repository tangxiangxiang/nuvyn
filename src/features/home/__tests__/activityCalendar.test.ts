import { describe, expect, it } from 'vitest'
import { activityCalendar, activityLevel } from '../activityCalendar'

describe('Home annual activity calendar', () => {
  it.each([[2024, 366], [2026, 365], [2012, 366]])('lays out every civil day in %i exactly once', (year, length) => {
    const { rows, months, weeks } = activityCalendar(year)
    const dates = rows.flat().filter(date => date !== null).sort()
    expect(dates).toHaveLength(length)
    expect(new Set(dates).size).toBe(length)
    expect(dates[0]).toBe(`${year}-01-01`)
    expect(dates[length - 1]).toBe(`${year}-12-31`)
    expect(rows).toHaveLength(7)
    expect(rows.every(row => row.length === weeks)).toBe(true)
    for (const month of months) expect(rows.some(row => row[month.column - 1] === month.date)).toBe(true)
  })

  it('starts weeks on Mondays and keeps count bands fixed', () => {
    expect(activityCalendar(2024).rows[3]?.[8]).toBe('2024-02-29')
    expect(activityCalendar(2026).rows[3]?.[0]).toBe('2026-01-01')
    expect(activityCalendar(2012).weeks).toBe(54)
    expect([0, 1, 2, 3, 5, 6, 9, 10, 90].map(activityLevel)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4])
  })
})
