import { describe, expect, it } from 'vitest'
import { chooseCatAction, chooseCatTarget, clampCatPosition, planCatPlay, planCatProp } from '../homeCatBehavior'

describe('Home cat behavior', () => {
  it('weights calm poses above travel and restricts motion on a narrow stage', () => {
    const sample = (limit: number) => Array.from({ length: 100 }, (_, i) =>
      chooseCatAction(limit, () => (i + .5) / 100))
    const desktop = sample(500)
    expect(desktop.filter(x => x === 'idle')).toHaveLength(40)
    expect(desktop.filter(x => x === 'sleep')).toHaveLength(20)
    expect(desktop.filter(x => x === 'run')).toHaveLength(5)
    expect(sample(8)).not.toContain('walk')
    expect(sample(8)).not.toContain('run')
  })

  it('turns inward at either edge and limits any one move', () => {
    for (const seed of [0, .33, .99]) {
      const fromLeft = chooseCatTarget(0, 800, () => seed)
      const fromRight = chooseCatTarget(800, 800, () => seed)
      expect(fromLeft).toBeGreaterThan(0)
      expect(fromLeft).toBeLessThanOrEqual(190)
      expect(fromRight).toBeLessThan(800)
      expect(chooseCatTarget(0, 0, () => seed)).toBe(0)
    }
    expect(clampCatPosition(90, 40)).toBe(40)
  })

  it('puts interactive props in reach of the cat from either edge', () => {
    for (const [width, initial] of [[290, 0], [290, 225], [81, 2], [61, 0]] as const) {
      const actor = Math.min(65, width)
      const limit = width - actor
      const prop = Math.min(26, width)
      const result = planCatProp(initial, actor, prop, limit, width - prop, 90, () => .98)
      expect(result.target).toBeGreaterThanOrEqual(0)
      expect(result.target + actor).toBeLessThanOrEqual(width)
      expect(result.prop).toBeGreaterThanOrEqual(0)
      expect(result.prop + prop).toBeLessThanOrEqual(width)
      expect(Math.abs(result.target - initial)).toBeLessThanOrEqual(90)
    }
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
