import { describe, expect, it } from 'vitest'
import { Temporal } from '@js-temporal/polyfill'
import { projectHomeBudgetRing } from '../budgetRing'

type Budget = Parameters<typeof projectHomeBudgetRing>[0]
const cycle = { start: '2026-04-01', end: '2026-04-30' }
const fixture = (spentMinor: number, daysRemaining: number | null, selected = cycle): Budget => ({
  cycle: selected, currentStart: selected.start, daysRemaining, budgetMinor: 10000,
  spentMinor, remainingMinor: 10000 - spentMinor,
})

describe('Home Budget dual ring', () => {
  it.each([
    [5564, 3, cycle, 90, 'normal'],
    [9000, 9, { start: '2026-04-01', end: '2026-04-20' }, 55, 'over'],
    [8400, 6, cycle, 80, 'near'],
    [10000, 0, cycle, 100, 'normal'],
    [10500, 3, cycle, 90, 'over'],
    [11200, 3, cycle, 90, 'over'],
    [2000, 19, { start: '2026-04-01', end: '2026-04-20' }, 5, 'over'],
    [0, 15, cycle, 50, 'normal'],
    [8000, 6, cycle, 80, 'normal'],
    [9600, 6, cycle, 80, 'near'],
    [9601, 6, cycle, 80, 'over'],
    [8001, 6, cycle, 80, 'near'],
  ] as const)('uses %i minor units, %i remaining days and the exact cycle for pace', (spent, remaining, selected, progress, tone) => {
    const ring = projectHomeBudgetRing(fixture(spent, remaining, selected))
    expect(ring.timeProgress).toBeCloseTo(progress)
    expect(ring.tone).toBe(tone)
  })

  it('keeps the actual first-day progress at zero and uses a one-day allowance only for color', () => {
    expect(projectHomeBudgetRing(fixture(0, 30))).toEqual({ timeProgress: 0, tone: 'normal' })
    expect(projectHomeBudgetRing(fixture(333, 30))).toEqual({ timeProgress: 0, tone: 'normal' })
    expect(projectHomeBudgetRing(fixture(400, 30))).toEqual({ timeProgress: 0, tone: 'near' })
    expect(projectHomeBudgetRing(fixture(401, 30))).toEqual({ timeProgress: 0, tone: 'over' })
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
    expect(projectHomeBudgetRing(fixture(0, days, selected)).timeProgress).toBe(0)
    expect(projectHomeBudgetRing(fixture(0, 1, selected)).timeProgress).toBeCloseTo((days - 1) / days * 100)
    expect(projectHomeBudgetRing(fixture(0, 0, selected)).timeProgress).toBe(100)
    expect(Temporal.PlainDate.from(start).until(Temporal.PlainDate.from(end)).days + 1).toBe(days)
  })

  it('uses new server cycle boundaries immediately, without retaining a prior calendar month', () => {
    expect(projectHomeBudgetRing(fixture(5000, 9, { start: '2026-12-01', end: '2026-12-31' })).timeProgress).toBeCloseTo(22 / 31 * 100)
    expect(projectHomeBudgetRing(fixture(5000, 28, { start: '2026-12-20', end: '2027-01-19' })).timeProgress).toBeCloseTo(3 / 31 * 100)
  })

  it('uses actual budget usage after the cycle ends, not a stale date or time divisor', () => {
    const historical = { ...fixture(10000, null), currentStart: '2026-05-01' }
    expect(projectHomeBudgetRing(historical)).toEqual({ timeProgress: 100, tone: 'normal' })
    expect(projectHomeBudgetRing({ ...historical, budgetMinor: 10000, spentMinor: 10001, remainingMinor: -1 })).toEqual({ timeProgress: 100, tone: 'over' })
    expect(projectHomeBudgetRing({ ...historical, currentStart: '2026-03-01', spentMinor: 0, remainingMinor: 10000 })).toEqual({ timeProgress: 0, tone: 'normal' })
  })

  it('keeps unset or zero budgets and refunds finite, retaining existing over-budget handling', () => {
    expect(projectHomeBudgetRing({ ...fixture(0, 15), budgetMinor: null, remainingMinor: null })).toEqual({ timeProgress: 50, tone: 'normal' })
    expect(projectHomeBudgetRing({ ...fixture(0, 15), budgetMinor: 0, remainingMinor: 0 })).toEqual({ timeProgress: 50, tone: 'normal' })
    expect(projectHomeBudgetRing({ ...fixture(1, 15), budgetMinor: 0, remainingMinor: -1 })).toEqual({ timeProgress: 50, tone: 'over' })
    expect(projectHomeBudgetRing(fixture(-200, 15))).toEqual({ timeProgress: 50, tone: 'normal' })
  })
})
