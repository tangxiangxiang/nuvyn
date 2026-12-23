import { describe, expect, it } from 'vitest'
import { Temporal } from '@js-temporal/polyfill'
import { projectHomeBudgetRing } from '../budgetRing'

type Budget = Parameters<typeof projectHomeBudgetRing>[0]
const cycle = { start: '2026-04-01', end: '2026-04-30' }
const fixture = (remainingMinor: number, daysRemaining: number | null, selected = cycle): Budget => ({
  cycle: selected, currentStart: selected.start, daysRemaining, budgetMinor: 10000, remainingMinor,
})

describe('Home Budget dual ring', () => {
  it.each([
    [10000, 30, 0, '100', 100, 'normal'],
    [7500, 24, 20, '75', 75, 'normal'],
    [5000, 15, 50, '50', 50, 'normal'],
    [4436, 3, 90, '44.36', 44.36, 'normal'],
    [1000, 3, 90, '10', 10, 'normal'],
    [0, 0, 100, '0', 0, 'depleted'],
    [-1200, 0, 100, '-12', 0, 'depleted'],
    [-1, 15, 50, '-0.01', 0, 'depleted'],
    [12000, 15, 50, '120', 100, 'normal'],
    [5000, 30, 0, '50', 50, 'normal'],
    [0, 30, 0, '0', 0, 'depleted'],
  ] as const)('uses %i remaining minor units and %i remaining days independently', (remaining, days, time, label, progress, tone) => {
    const ring = projectHomeBudgetRing(fixture(remaining, days))
    expect(ring.timeProgress).toBeCloseTo(time)
    expect(ring.remainingPercent).toBe(label)
    expect(ring.remainingProgress).toBeCloseTo(progress)
    expect(ring.tone).toBe(tone)
  })

  it.each([
    ['2025-02-01', '2025-02-28', 28],
    ['2024-02-01', '2024-02-29', 29],
    ['2026-04-01', '2026-04-30', 30],
    ['2026-01-01', '2026-01-31', 31],
    ['2026-12-20', '2027-01-19', 31],
    ['2027-02-28', '2027-03-30', 31],
    ['2024-02-29', '2024-03-30', 31],
    ['2026-12-01', '2026-12-19', 19],
  ])('uses the inclusive actual dates %s – %s (%i days)', (start, end, days) => {
    const selected = { start, end }
    expect(projectHomeBudgetRing(fixture(10000, days, selected)).timeProgress).toBe(0)
    expect(projectHomeBudgetRing(fixture(5000, 1, selected)).timeProgress).toBeCloseTo((days - 1) / days * 100)
    expect(projectHomeBudgetRing(fixture(5000, 0, selected)).timeProgress).toBe(100)
    expect(Temporal.PlainDate.from(start).until(Temporal.PlainDate.from(end)).days + 1).toBe(days)
  })

  it('uses new server cycle boundaries and budget amount immediately', () => {
    const before = fixture(5000, 9, { start: '2026-12-01', end: '2026-12-31' })
    expect(projectHomeBudgetRing(before)).toMatchObject({ remainingPercent: '50', remainingProgress: 50, tone: 'normal' })
    expect(projectHomeBudgetRing(before).timeProgress).toBeCloseTo(22 / 31 * 100)
    const after = { ...fixture(15000, 28, { start: '2026-12-20', end: '2027-01-19' }), budgetMinor: 20000 }
    expect(projectHomeBudgetRing(after)).toMatchObject({ remainingPercent: '75', remainingProgress: 75, tone: 'normal' })
    expect(projectHomeBudgetRing(after).timeProgress).toBeCloseTo(3 / 31 * 100)
  })

  it('completes the time ring for an ended cycle and retains the remaining budget', () => {
    const historical = { ...fixture(5000, null), currentStart: '2026-05-01' }
    expect(projectHomeBudgetRing(historical)).toEqual({ timeProgress: 100, remainingPercent: '50', remainingProgress: 50, tone: 'normal' })
    expect(projectHomeBudgetRing({ ...historical, remainingMinor: -1200 })).toEqual({ timeProgress: 100, remainingPercent: '-12', remainingProgress: 0, tone: 'depleted' })
    expect(projectHomeBudgetRing({ ...historical, currentStart: '2026-03-01' })).toEqual({ timeProgress: 0, remainingPercent: '50', remainingProgress: 50, tone: 'normal' })
  })

  it('preserves undefined ratios for zero/unset budgets and unavailable remaining amounts', () => {
    const within = fixture(0, 15)
    const empty = { timeProgress: 50, remainingPercent: null, remainingProgress: 0, tone: 'normal' }
    expect(projectHomeBudgetRing({ ...within, budgetMinor: null, remainingMinor: null })).toEqual(empty)
    expect(projectHomeBudgetRing({ ...within, budgetMinor: 0 })).toEqual(empty)
    expect(projectHomeBudgetRing({ ...within, budgetMinor: 0, remainingMinor: -1 })).toEqual({ ...empty, tone: 'depleted' })
    expect(projectHomeBudgetRing({ ...within, budgetMinor: Number.MAX_SAFE_INTEGER, remainingMinor: null })).toEqual(empty)
  })

  it('calculates the label directly from exact remaining minor units rather than subtracting a truncated usage rate', () => {
    expect(projectHomeBudgetRing({ ...fixture(2, 15), budgetMinor: 3 })).toMatchObject({ remainingPercent: '66.66', tone: 'normal' })
    expect(projectHomeBudgetRing({ ...fixture(-1, 15), budgetMinor: 3 })).toMatchObject({ remainingPercent: '-33.33', remainingProgress: 0, tone: 'depleted' })
    expect(projectHomeBudgetRing({ ...fixture(-1, 15), budgetMinor: 1_000_000 })).toMatchObject({ remainingPercent: '-0', remainingProgress: 0, tone: 'depleted' })
    const rebate = projectHomeBudgetRing({ ...fixture(Number.MAX_SAFE_INTEGER, 15), budgetMinor: 1 })
    expect(rebate.remainingPercent).toBe('900719925474099100')
    expect(rebate.remainingProgress).toBe(100)
  })
})
