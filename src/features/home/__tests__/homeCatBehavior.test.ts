import { describe, expect, it } from 'vitest'
import { chooseCatAction, chooseCatTarget, clampCatPosition, chooseYarnAction, planYarnPose, planCatProp } from '../homeCatBehavior'

describe('Home cat behavior', () => {
  it('weights calm poses above travel and restricts motion on a narrow stage', () => {
    const sample = (limit: number) => Array.from({ length: 100 }, (_, i) =>
      chooseCatAction(limit, () => (i + .5) / 100))
    const desktop = sample(500)
    expect(desktop.filter(x => x === 'idle')).toHaveLength(36)
    expect(desktop.filter(x => x === 'sleep')).toHaveLength(16)
    expect(desktop.filter(x => x === 'run')).toHaveLength(4)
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

  it('keeps every yarn pose eligible and prefers the closest reachable embedded anchor', () => {
    expect([0, .4, .65, .83, .95].map(seed => chooseYarnAction(() => seed)))
      .toEqual(['tap', 'chase', 'roll', 'tangled', 'carry'])
    expect(planYarnPose(9, 0, 96, 600, 73)).toMatchObject({ direction: -1, target: 0, anchor: 23 })
    for (const ball of [9, 30, 140, 688]) {
      const plan = planYarnPose(ball, 112, 96, 600, 73)
      expect(plan.target).toBeGreaterThanOrEqual(0)
      expect(plan.target).toBeLessThanOrEqual(600)
      expect(plan.anchor).toBeGreaterThan(0)
      expect(plan.anchor).toBeLessThan(96)
    }
  })
})
