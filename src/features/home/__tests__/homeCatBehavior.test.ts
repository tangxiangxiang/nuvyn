import { describe, expect, it } from 'vitest'
import { chooseCatAction, chooseCatTarget, clampCatPosition, planCatPlay } from '../homeCatBehavior'

describe('Home cat behavior', () => {
  it('weights calm poses above travel and restricts motion on a narrow stage', () => {
    const sample = (limit: number, compact: boolean) => Array.from({ length: 100 }, (_, i) =>
      chooseCatAction(limit, compact, () => (i + .5) / 100))
    const desktop = sample(500, false)
    expect(desktop.filter(x => x === 'idle')).toHaveLength(40)
    expect(desktop.filter(x => x === 'sleep')).toHaveLength(20)
    expect(desktop.filter(x => x === 'run')).toHaveLength(5)
    expect(sample(100, true).filter(x => x === 'run')).toHaveLength(1)
    expect(sample(8, true)).not.toContain('walk')
    expect(sample(8, true)).not.toContain('run')
  })

  it('turns inward at either edge and limits desktop and compact moves', () => {
    for (const compact of [true, false]) {
      for (const seed of [0, .33, .99]) {
        const fromLeft = chooseCatTarget(0, 800, compact, () => seed)
        const fromRight = chooseCatTarget(800, 800, compact, () => seed)
        expect(fromLeft).toBeGreaterThan(0)
        expect(fromLeft).toBeLessThanOrEqual(compact ? 77 : 190)
        expect(fromRight).toBeLessThan(800)
        expect(chooseCatTarget(0, 0, compact, () => seed)).toBe(0)
      }
    }
    expect(clampCatPosition(90, 40)).toBe(40)
  })

  it('approaches yarn from a reachable side and rolls it inward at both edges', () => {
    expect(planCatPlay(0, 65, 18, 235, 282)).toMatchObject({ direction: 1, target: 0, yarn: 22 })
    expect(planCatPlay(282, 65, 18, 235, 282)).toMatchObject({ direction: -1, target: 235, yarn: 260 })
    for (const ball of [0, 19, 130, 270, 282]) {
      const plan = planCatPlay(ball, 65, 18, 235, 282)
      expect(plan.target).toBeGreaterThanOrEqual(0)
      expect(plan.target).toBeLessThanOrEqual(235)
      expect(plan.yarn).toBeGreaterThanOrEqual(0)
      expect(plan.yarn).toBeLessThanOrEqual(282)
      expect(Math.abs(plan.yarn - ball)).toBeLessThanOrEqual(22)
    }
  })
})
