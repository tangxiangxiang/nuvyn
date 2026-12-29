import { describe, expect, it } from 'vitest'
import frames from '../cat-assets/frames.json'
import {
  chooseCatAction, chooseCatAttention, chooseCatTarget, clampCatPosition, chooseYarnAction, chooseYarnFollowup, chooseYarnOpening, planBowlServing, planChase, planYarnPose, planYarnApproach,
  planStride, spriteFor, yarnAnchor, type CatPose, type YarnPose,
} from '../homeCatBehavior'

const dailyPoses = ['yawn', 'groom', 'belly-up'] as const

describe('Home cat behavior', () => {
  it('weights calm poses above travel and restricts motion on a narrow stage', () => {
    const sample = (limit: number) => Array.from({ length: 100 }, (_, i) =>
      chooseCatAction(limit, () => (i + .5) / 100))
    const desktop = sample(500)
    expect(desktop.filter(x => x === 'idle').length).toBeGreaterThan(25)
    expect(desktop.filter(x => x === 'sleep').length).toBeGreaterThan(10)
    expect(desktop.filter(x => x === 'run').length).toBeGreaterThan(2)
    expect(new Set(desktop)).toEqual(new Set(['idle', 'sit', 'walk', 'sleep', 'play', 'run', 'crouch', 'stretch', ...dailyPoses]))
    expect(new Set(sample(8))).toEqual(new Set(['idle', 'sit', 'stretch', ...dailyPoses]))
    expect(sample(8)).not.toContain('walk')
    expect(sample(8)).not.toContain('run')
  })

  it('maps every pose and both recovery frames to distinct occupied atlas slots', () => {
    const yarnPoses: YarnPose[] = ['sleep', 'yarn-chase', 'yarn-tap', 'yarn-roll', 'yarn-tangled', 'yarn-carry']
    const poses: CatPose[] = ['static', 'idle', 'walk', 'run', 'sprint', 'turn', 'crouch', 'stretch',
      'begging', 'eating', 'petting', 'satisfied', 'teasing', 'pounce', 'sit', 'nap', 'held', 'watch', 'watch-return', ...yarnPoses, ...dailyPoses]
    const used = new Set()
    for (const pose of poses) {
      const { frame, step } = spriteFor(pose)
      used.add(frame).add(step)
      expect(frame.yarn !== null).toBe(yarnPoses.some(name => name === pose))
    }
    expect(used).toEqual(new Set(Object.values(frames)))
    expect(new Set(Object.values(frames).map(f => f.row * 4 + f.column)).size).toBe(20)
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

  it('gives attention only to a nearby pointer, using a center glance and clear side directions', () => {
    expect(chooseCatAttention(148, 100, 96)).toBe('front')
    expect(chooseCatAttention(132, 100, 96)).toBe('front')
    expect(chooseCatAttention(131, 100, 96)).toBe(-1)
    expect(chooseCatAttention(165, 100, 96)).toBe(1)
    expect(chooseCatAttention(32, 100, 96)).toBe(-1)
    expect(chooseCatAttention(31, 100, 96)).toBeUndefined()
    expect(chooseCatAttention(265, 100, 96)).toBeUndefined()
  })

  it('projects a held dish into the reachable mouth ranges even on a short lane', () => {
    for (const width of [40, 96, 110, 133, 180, 500]) {
      const actorWidth = Math.min(width, 96)
      const limit = Math.max(0, width - actorWidth)
      for (const actor of [0, limit / 2, limit]) {
        for (const pointer of [-30, 0, width / 2, width, width + 30]) {
          const plan = planBowlServing(pointer, actor, width, limit)
          expect(plan.target).toBeGreaterThanOrEqual(0)
          expect(plan.target).toBeLessThanOrEqual(limit)
          expect(plan.center).toBeGreaterThanOrEqual(0)
          expect(plan.center).toBeLessThanOrEqual(width)
          expect(plan.target + plan.anchor).toBeCloseTo(plan.center)
          expect(plan.anchor).toBeCloseTo((plan.direction === 1 ? 67 : 29) * actorWidth / 96)
        }
      }
    }
    expect(planBowlServing(60, 200, 500, 404).direction).toBe(-1)
    expect(planBowlServing(440, 200, 500, 404).direction).toBe(1)
    expect(planBowlServing(260, 200, 500, 404).center).toBe(260)
  })

  it('times both gaits to finish on a full cycle and keeps a faster run cadence', () => {
    for (const distance of [12, -42, 68, -86, 190, 511]) {
      const walk = planStride(distance, false)
      const run = planStride(distance, true)
      expect(run.step).toBeGreaterThanOrEqual(16 * 1000 / 60)
      expect(run.step).toBeLessThan(walk.step)
      expect(run.duration).toBeLessThan(walk.duration)
      for (const gait of [walk, run]) {
        const cycles = gait.duration / gait.step
        expect(cycles).toBeCloseTo(Math.round(cycles))
      }
    }
  })

  it('uses a faster sprint only for long running travel, not ordinary steps', () => {
    expect(planStride(129, true).gait).toBe('run')
    expect(planStride(-130, true).gait).toBe('sprint')
    expect(planStride(180, false).gait).toBe('walk')
    const sprint = planStride(180, true)
    expect(sprint.duration).toBeLessThanOrEqual(600)
    for (const distance of [180, -420, 600, 1000]) {
      const stride = planStride(distance, true)
      const speed = Math.abs(distance) / stride.duration
      expect(speed).toBeGreaterThanOrEqual(.28)
      expect(speed).toBeLessThanOrEqual(.35)
      expect(stride.step).toBeGreaterThanOrEqual(16 * 1000 / 60)
      expect(stride.duration / stride.step).toBeCloseTo(Math.round(stride.duration / stride.step))
    }
    expect(planStride(80, true)).toEqual({ gait: 'run', step: 40 / .145, duration: 80 / .145 })
    expect(spriteFor('sprint')).toEqual(spriteFor('run')) // loaded-strip fallback
  })

  it('keeps ordinary run and walk timing unchanged at the sprint threshold', () => {
    expect(planStride(129, true)).toEqual({ gait: 'run', step: 290, duration: 870 })
    expect(planStride(130, false)).toEqual({ gait: 'walk', step: 130 / 6 / .048, duration: 130 / 6 / .048 * 6 })
  })

  it.each([130, 131, 167, 168, 169, 180, 420, 600, 1000])(
    'sprints %spx in either direction at a safe speed and with complete contact cycles', distance => {
      for (const signedDistance of [distance, -distance]) {
        const { gait, step, duration } = planStride(signedDistance, true)
        expect(gait).toBe('sprint')
        expect(distance / duration).toBeGreaterThanOrEqual(.28 - 1e-10)
        expect(distance / duration).toBeLessThanOrEqual(.35 + 1e-10)
        expect(step).toBeGreaterThanOrEqual(270)
        expect(step / 16).toBeGreaterThanOrEqual(1000 / 60)
        expect(duration / step).toBeCloseTo(Math.round(duration / step))
      }
    },
  )

  it('extends only the upper cadence bound when no normal full cycle fits the speed range', () => {
    const first = planStride(130, true)
    expect(first.duration / first.step).toBe(1)
    expect(first.step).toBeCloseTo(130 / .35)
    for (const distance of [167, 168, 169, 180, 420, 600, 1000]) {
      expect(planStride(distance, true).step).toBeLessThanOrEqual(290)
    }
    // Include the gaps between feasible cycle counts and the rounding
    // boundaries; preserving the lower period bound is non-negotiable.
    for (let distance = 130; distance <= 1000; distance += .25) {
      const { step, duration } = planStride(distance, true)
      expect(distance / duration).toBeGreaterThanOrEqual(.28 - 1e-10)
      expect(distance / duration).toBeLessThanOrEqual(.35 + 1e-10)
      expect(step).toBeGreaterThanOrEqual(270)
      expect(duration / step).toBeCloseTo(Math.round(duration / step))
      if (step > 290) {
        const minCycles = Math.ceil(distance / (290 * .35))
        const maxCycles = Math.floor(distance / (270 * .28))
        expect(minCycles).toBeGreaterThan(maxCycles)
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

  it('chases back from either edge and catches the ball at the leading paw', () => {
    const tap = yarnAnchor('yarn-tap').x
    const catchX = yarnAnchor('yarn-chase').x
    for (const facing of [-1, 1] as const) {
      for (const x of [0, 4, 100, 196, 200]) {
        const ball = x + (facing === 1 ? tap : 96 - tap)
        const chase = planChase(x, 200, facing, ball, () => .5)!
        expect(chase.turn).toBe(facing === 1 ? x >= 196 : x <= 4)
        expect(chase.target).toBeGreaterThanOrEqual(0)
        expect(chase.target).toBeLessThanOrEqual(200)
        expect(chase.target).toBe(x + chase.distance)
        expect(ball + chase.roll).toBeCloseTo(chase.target + (chase.distance > 0 ? catchX : 96 - catchX))
      }
    }
    expect(planChase(12, 23, 1, 78)).toBeUndefined()
  })

  it('varies nearby direct play but chases a distant ball regardless of the random choice', () => {
    const seeds = [.1, .45, .72, .95]
    expect(seeds.map(seed => chooseYarnOpening(82.34, 0, 344, () => seed)))
      .toEqual(['chase', 'tap', 'roll', 'carry'])
    expect(seeds.map(seed => chooseYarnOpening(300, 0, 344, () => seed)))
      .toEqual(['chase', 'chase', 'chase', 'chase'])
    expect(seeds.map(seed => chooseYarnOpening(440 - 82.34, 344, 344, () => seed)))
      .toEqual(['chase', 'tap', 'roll', 'carry'])
  })

  it('rejects impossible contacts and quiets play when there is not enough space for a chase', () => {
    const seeds = [.1, .45, .72, .95]
    for (const limit of [20, 23]) {
      for (const seed of seeds) {
        const opening = chooseYarnOpening(66.31, 0, limit, () => seed)
        if (!opening) throw new Error('A reachable quiet action must be available')
        expect(opening).not.toBe('chase')
        const plan = planYarnApproach(66.31, 0, limit, `yarn-${opening}`)!
        expect(plan.target).toBeGreaterThanOrEqual(0)
        expect(plan.target).toBeLessThanOrEqual(limit)
        expect(plan.error).toBeLessThanOrEqual(1)
      }
    }
    expect(chooseYarnOpening(3, 0, 344, () => .7)).toBeUndefined()
    expect(planYarnApproach(300, 0, 344, 'sleep')).toBeUndefined()
  })

  it('starts a toss at the actual nearest reachable forepaw, not the final belly-up location', () => {
    const ball = 82.34
    const plan = planYarnApproach(ball, 0, 344, 'yarn-roll')!
    expect(plan.direction).toBe(1)
    expect(plan.approach).toBeCloseTo(ball - yarnAnchor('yarn-tap').x)
    expect(plan.target).toBeCloseTo(ball - yarnAnchor('yarn-roll').x)
    const mirrored = planYarnApproach(440 - ball, 344, 344, 'yarn-roll')!
    expect(mirrored.direction).toBe(-1)
    expect(mirrored.approach).toBeCloseTo(344 - plan.approach)
    expect(mirrored.target).toBeCloseTo(344 - plan.target)
    // A slightly closer but clipped anchor must not win over exact contact.
    const edge = planYarnPose(39, 0, 96, 344, 66.31)
    expect(edge.direction).toBe(-1)
    expect(edge.target + edge.anchor).toBeCloseTo(39)
  })

  it('finishes a direct chase or follows with one different action, never another chase', () => {
    expect([0, .54, .55, .77, .78, .90, .91, .99].map(seed => chooseYarnFollowup(() => seed)))
      .toEqual([undefined, undefined, 'tap', 'tap', 'roll', 'roll', 'carry', 'carry'])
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
