import { describe, expect, it } from 'vitest'
import { nextTaskRecurrenceDate, parseTaskRecurrenceRule, taskRecurrenceDates, taskRecurrenceOccursOn, taskSearchOccurrenceDate } from '../diaryTaskRecurrence'

describe('Diary task recurrence', () => {
  it('validates bounded Gregorian recurrence rules', () => {
    expect(parseTaskRecurrenceRule({ frequency: 'daily', startDate: '2026-01-01', untilDate: null }))
      .toEqual({ frequency: 'daily', startDate: '2026-01-01', untilDate: null })
    expect(parseTaskRecurrenceRule({ frequency: 'weekdays', startDate: '2026-01-01', untilDate: null })).toBeNull()
    expect(parseTaskRecurrenceRule({ frequency: 'daily', startDate: '2026-02-29', untilDate: null })).toBeNull()
    expect(parseTaskRecurrenceRule({ frequency: 'daily', startDate: '2026-01-02', untilDate: '2026-01-01' })).toBeNull()
  })

  it('supports daily and weekly natural-date cadence', () => {
    const daily = { frequency: 'daily' as const, startDate: '2026-11-18', untilDate: '2026-11-20' }
    expect(taskRecurrenceDates(daily, '2026-11-17', '2026-11-22')).toEqual([
      '2026-11-18', '2026-11-19', '2026-11-20',
    ])

    const weekly = { frequency: 'weekly' as const, startDate: '2026-11-18', untilDate: null }
    expect(taskRecurrenceDates(weekly, '2026-11-01', '2026-12-10')).toEqual([
      '2026-11-18', '2026-11-25', '2026-12-02', '2026-12-09',
    ])
  })

  it('keeps monthly dates anchored to the original day at month end', () => {
    const monthly = { frequency: 'monthly' as const, startDate: '2026-01-31', untilDate: null }
    expect(taskRecurrenceDates(monthly, '2026-01-01', '2026-05-01')).toEqual([
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30',
    ])
    expect(taskRecurrenceOccursOn(monthly, '2026-03-28')).toBe(false)
  })

  it('uses February 28 for a February 29 yearly anchor in non-leap years', () => {
    const yearly = { frequency: 'yearly' as const, startDate: '2024-02-29', untilDate: null }
    expect(taskRecurrenceDates(yearly, '2024-01-01', '2028-03-01', yearly.startDate, 2000)).toEqual([
      '2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29',
    ])
  })

  it('honors effective-from and inclusive until dates without unbounded expansion', () => {
    const rule = { frequency: 'daily' as const, startDate: '2026-01-01', untilDate: '2026-01-03' }
    expect(taskRecurrenceDates(rule, '2026-01-01', '2026-01-05', '2026-01-02')).toEqual(['2026-01-02', '2026-01-03'])
    expect(() => taskRecurrenceDates({ ...rule, untilDate: null }, '2026-01-01', '2027-01-02', rule.startDate, 366)).toThrow(RangeError)
    expect(taskRecurrenceOccursOn({ ...rule, untilDate: '9999-12-31' }, '9999-12-31')).toBe(true)
  })

  it('enumerates the final supported civil date without incrementing past it', () => {
    const daily = { frequency: 'daily' as const, startDate: '9999-12-30', untilDate: null }
    expect(taskRecurrenceDates(daily, '9999-12-31', '9999-12-31')).toEqual(['9999-12-31'])
    expect(taskRecurrenceDates(daily, '9999-12-30', '9999-12-31')).toEqual(['9999-12-30', '9999-12-31'])
  })

  it('handles year, month-end, and leap-day transitions inside bounded windows', () => {
    const daily = { frequency: 'daily' as const, startDate: '2026-12-31', untilDate: null }
    expect(taskRecurrenceDates(daily, '2026-12-31', '2027-01-02')).toEqual([
      '2026-12-31', '2027-01-01', '2027-01-02',
    ])

    const monthEnd = { frequency: 'monthly' as const, startDate: '2024-01-31', untilDate: null }
    expect(taskRecurrenceDates(monthEnd, '2024-02-01', '2024-03-31')).toEqual(['2024-02-29', '2024-03-31'])

    const leapDay = { frequency: 'yearly' as const, startDate: '2024-02-29', untilDate: null }
    expect(taskRecurrenceDates(leapDay, '2024-02-29', '2025-02-28')).toEqual(['2024-02-29', '2025-02-28'])
  })

  it('keeps the inclusive maximum range and rejects ranges beyond it', () => {
    const daily = { frequency: 'daily' as const, startDate: '2024-01-01', untilDate: null }
    const maximum = taskRecurrenceDates(daily, '2024-01-01', '2024-12-31', daily.startDate, 366)
    expect(maximum).toHaveLength(366)
    expect(maximum.at(-1)).toBe('2024-12-31')
    expect(() => taskRecurrenceDates(daily, '2024-01-01', '2025-01-01', daily.startDate, 366)).toThrow(RangeError)
    expect(taskRecurrenceDates(daily, '2024-02-01', '2024-01-31')).toEqual([])
  })

  it('chooses the nearest non-skipped series occurrence and falls back to ended history', () => {
    const upcoming = { frequency: 'daily' as const, startDate: '2026-11-17', untilDate: '2026-11-20' }
    expect(taskSearchOccurrenceDate(upcoming, upcoming.startDate, '2026-11-16', new Set(['2026-11-17'])))
      .toBe('2026-11-18')

    const ended = { frequency: 'weekly' as const, startDate: '2026-10-01', untilDate: '2026-10-15' }
    expect(taskSearchOccurrenceDate(ended, ended.startDate, '2026-11-16', new Set(['2026-10-15'])))
      .toBe('2026-10-08')
    expect(taskSearchOccurrenceDate(ended, ended.startDate, '2026-11-16', new Set(['2026-10-01', '2026-10-08', '2026-10-15'])))
      .toBeNull()
  })
})

describe('next task occurrence', () => {
  it('jumps over long periods and matches the existing calendar rule on clamped dates', () => {
    const monthEnd = { frequency: 'monthly', startDate: '2020-01-31', untilDate: null } as const
    const leapDay = { frequency: 'yearly', startDate: '2024-02-29', untilDate: '2032-02-29' } as const
    expect(nextTaskRecurrenceDate(monthEnd, '2028-02-01')).toBe('2028-02-29')
    expect(nextTaskRecurrenceDate(monthEnd, '2028-01-01', '2028-03-01')).toBe('2028-03-31')
    expect(nextTaskRecurrenceDate(leapDay, '2031-03-01')).toBe('2032-02-29')
    expect(nextTaskRecurrenceDate(leapDay, '2032-03-01')).toBeNull()
    const weekly = { frequency: 'weekly', startDate: '2020-01-06', untilDate: null } as const
    const after = nextTaskRecurrenceDate(weekly, '2030-01-01')!
    expect(taskRecurrenceOccursOn(weekly, after)).toBe(true)
    expect(after).toBe('2030-01-07')
    expect(nextTaskRecurrenceDate(monthEnd, '9999-12-31')).toBe('9999-12-31')
    expect(nextTaskRecurrenceDate({ ...monthEnd, startDate: '2020-01-20' }, '9999-12-31')).toBeNull()
  })
})
