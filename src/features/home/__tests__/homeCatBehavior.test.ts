import { describe, expect, it } from 'vitest'
import frames from '../cat-assets/frames.json'
import {
  chooseCatAction, chooseCatTarget, clampCatPosition, chooseYarnAction, planYarnPose, planCatProp,
  planStride, spriteFor, yarnAnchor, type CatPose, type YarnPose,
} from '../homeCatBehavior'

describe('Home cat behavior', () => {
  it('weights calm poses above travel and restricts motion on a narrow stage', () => {
    const sample = (limit: number) => Array.from({ length: 100 }, (_, i) =>
      chooseCatAction(limit, () => (i + .5) / 100))
    const desktop = sample(500)
    expect(desktop.filter(x => x === 'idle')).toHaveLength(36)
    expect(desktop.filter(x => x === 'sleep')).toHaveLength(16)
    expect(desktop.filter(x => x === 'run')).toHaveLength(4)
    expect(new Set(desktop).size).toBe(11)
    expect(new Set(sample(8))).toEqual(new Set(['idle', 'peek', 'stretch']))
    expect(sample(8)).not.toContain('walk')
    expect(sample(8)).not.toContain('run')
  })

  it('maps every pose and both recovery frames to distinct occupied atlas slots', () => {
    const yarnPoses: YarnPose[] = ['sleep', 'computing', 'yarn-chase', 'yarn-tap', 'yarn-roll', 'yarn-tangled', 'yarn-carry']
    const poses: CatPose[] = ['static', 'idle', 'walk', 'run', 'turn', 'crouch', 'peek', 'stretch', 'writing',
      'planning', 'begging', 'eating', 'petting', 'satisfied', 'teasing', 'pounce', ...yarnPoses]
    const used = new Set()
    for (const pose of poses) {
      const { frame, step } = spriteFor(pose)
      used.add(frame).add(step)
      expect(frame.yarn !== null).toBe(yarnPoses.some(name => name === pose))
    }
    expect(used).toEqual(new Set(Object.values(frames)))
    expect(new Set(Object.values(frames).map(f => f.row * 4 + f.column)).size).toBe(18)
    for (const pose of yarnPoses) {
      const { x, y } = yarnAnchor(pose)
      for (const direction of [1, -1]) {
        const center = 140 + (direction === 1 ? x : 96 - x)
        const plan = planYarnPose(center, 140, 96, 500, x)
        expect(plan.direction).toBe(direction)
        expect(plan.target + plan.anchor).toBeCloseTo(center)
        expect(y).toBeGreaterThan(6.5)
        expect(y).toBeLessThan(48 - 6.5)
      }
    }
  })

  it('times both gaits to finish on a full cycle and keeps a faster run cadence', () => {
    for (const distance of [12, -42, 68, -86, 190, 511]) {
      const walk = planStride(distance, false)
      const run = planStride(distance, true)
      expect(run.step).toBeLessThan(walk.step)
      expect(run.duration).toBeLessThan(walk.duration)
      for (const gait of [walk, run]) {
        const cycles = gait.duration / gait.step
        expect(cycles).toBeCloseTo(Math.round(cycles))
      }
    }
  })

  it('aligns the fish and lure with mirrored muzzle and paw contacts', () => {
    for (const [kind, actor, toy] of [['fish', 63, 4], ['wand', 71, 8]] as const) {
      for (const position of [0, 404]) {
        const plan = planCatProp(position, 96, 26, 404, 474, 70, () => .5, kind)
        const right = plan.direction === 1
        expect(plan.prop + (right ? toy : 26 - toy)).toBeCloseTo(plan.target + (right ? actor : 96 - actor))
      }
    }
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
