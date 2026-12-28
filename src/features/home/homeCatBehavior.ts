import frames from './cat-assets/frames.json'

const dailyPoses = ['yawn', 'groom', 'belly-up'] as const
type DailyPose = typeof dailyPoses[number]
export type CatAction = 'idle' | 'sit' | 'walk' | 'run' | 'play' | 'sleep' | 'crouch' | 'stretch' | DailyPose
export type YarnAction = 'tap' | 'chase' | 'roll' | 'tangled' | 'carry'
export type CatInteraction = 'pet' | 'feed' | 'tease'
export type PetRestPose = 'sit' | 'nap'
export type CatPose = Exclude<CatAction, 'play'> | 'nap' | 'held' | 'watch' | 'watch-return' | 'sprint' | 'turn' | 'static' | 'petting' | 'eating' | 'satisfied' | 'teasing' | 'pounce' | 'begging' | `yarn-${YarnAction}`
export type CatDirection = 1 | -1
export type CatAttention = CatDirection | 'front'
export type YarnPose = 'sleep' | `yarn-${YarnAction}`

const aliases = {
  static: 'idle', turn: 'idle', watch: 'idle', 'watch-return': 'idle', sprint: 'run', petting: 'stretch', eating: 'crouch',
  satisfied: 'stretch', teasing: 'crouch', pounce: 'run',
} as const

function isAlias(pose: CatPose): pose is keyof typeof aliases {
  return Object.hasOwn(aliases, pose)
}

export function spriteFor(pose: CatPose) {
  const name = isAlias(pose) ? aliases[pose] : pose
  const frame = frames[name]
  const step = name === 'walk' || name === 'run' ? frames[`${name}-alt`] : frame
  return { frame, step }
}

export function yarnAnchor(pose: YarnPose) {
  const [x, y] = frames[pose].yarn
  if (x === undefined || y === undefined) throw new Error(`Missing yarn anchor for ${pose}`)
  return { x, y }
}

export function randomBetween(low: number, high: number, random = Math.random): number {
  return low + (high - low) * random()
}

export function clampCatPosition(position: number, limit: number): number {
  return Math.max(0, Math.min(limit, position))
}

const dailyWeights = dailyPoses.map(pose => [pose, 1] as const)
const stationaryWeights = [['idle', 70], ['sit', 12], ['stretch', 9], ...dailyWeights] as const
const roamingWeights = [['idle', 26], ['sit', 8], ['walk', 22], ['sleep', 14], ...dailyWeights, ['play', 10],
  ['run', 4], ['crouch', 4], ['stretch', 3]] as const

export function chooseCatAction(limit: number, random = Math.random): CatAction {
  // A short stage still allows blinking and quiet activities without travel.
  const rolls = limit < 20 ? stationaryWeights : roamingWeights
  let roll = random() * rolls.reduce((sum, [, weight]) => sum + weight, 0)
  for (const [action, weight] of rolls) {
    roll -= weight
    if (roll < 0) return action
  }
  return 'idle'
}

export function chooseCatTarget(position: number, limit: number, random = Math.random): number {
  const span = Math.min(190, limit)
  const left = position >= Math.min(14, span)
  const right = limit - position >= Math.min(14, span)
  const direction = left && (!right || random() < .5) ? -1 : 1
  return clampCatPosition(position + direction * randomBetween(Math.min(17, span), span, random), limit)
}

/** Only a pointer in the kitten's immediate vicinity attracts attention.
 * The center dead zone uses a front glance instead of a left/right flip. */
export function chooseCatAttention(pointer: number, actor: number, actorWidth: number): CatAttention | undefined {
  const delta = pointer - (actor + actorWidth / 2)
  if (Math.abs(delta) > actorWidth / 2 + 68) return
  if (Math.abs(delta) <= Math.min(16, actorWidth * .18)) return 'front'
  return delta < 0 ? -1 : 1
}

export function chooseYarnAction(random = Math.random): YarnAction {
  const roll = random()
  return roll < .33 ? 'tap' : roll < .61 ? 'chase' : roll < .79 ? 'roll' : roll < .87 ? 'tangled' : 'carry'
}

/** A direct play session often ends after the chase; occasionally it changes
 * into a different, quieter action instead of repeating the same pounce. */
export function chooseYarnFollowup(random = Math.random): Exclude<YarnAction, 'chase' | 'tangled'> | undefined {
  const roll = random()
  return roll < .55 ? undefined : roll < .78 ? 'tap' : roll < .91 ? 'roll' : 'carry'
}

export function planYarnPose(ballCenter: number, actor: number, actorWidth: number, actorLimit: number, bakedX: number, approachX = bakedX) {
  function choice(direction: CatDirection) {
    const anchor = direction === 1 ? bakedX : actorWidth - bakedX
    const approachAnchor = direction === 1 ? approachX : actorWidth - approachX
    const target = clampCatPosition(ballCenter - anchor, actorLimit)
    const approach = clampCatPosition(ballCenter - approachAnchor, actorLimit)
    return { direction, target, anchor, approach,
      error: Math.max(Math.abs(target + anchor - ballCenter), Math.abs(approach + approachAnchor - ballCenter)) }
  }
  const right = choice(1)
  const left = choice(-1)
  // A valid contact is always preferable to a closer but unreachable pose.
  // For a toss, compare the initial paw contact, not the final belly-up pose.
  if (right.error > 1 || left.error > 1) {
    if (Math.abs(right.error - left.error) > 1e-6) return right.error < left.error ? right : left
  }
  return Math.abs(right.approach - actor) <= Math.abs(left.approach - actor) ? right : left
}

export function planYarnApproach(ball: number, actor: number, limit: number, pose: YarnPose) {
  const { x } = yarnAnchor(pose)
  const approachX = pose === 'yarn-roll' ? yarnAnchor('yarn-tap').x : x
  const plan = planYarnPose(ball, actor, 96, limit, x, approachX)
  if (plan.error > 1 || (pose === 'sleep' && Math.abs(plan.target - actor) > 28)) return
  return plan
}

/** A distant toy invites a chase; a toy already at the paws can also be
 * gently batted, tossed, or carried. Only select poses that can actually
 * make contact within the lane, and keep a chase eligible for nearby toys. */
export function chooseYarnOpening(ball: number, actor: number, limit: number, random = Math.random): YarnAction | undefined {
  const tap = planYarnApproach(ball, actor, limit, 'yarn-tap')
  const chase = tap && Math.max(tap.target, limit - tap.target) >= 24
  if (tap && Math.abs(tap.approach - actor) > 28) return chase ? 'chase' : 'tap'

  const choices = ([['chase', 28], ['tap', 27], ['roll', 28], ['carry', 17]] as const).filter(([kind]) => {
    const plan = kind === 'chase' || kind === 'tap' ? tap
      : planYarnApproach(ball, actor, limit, `yarn-${kind}`)
    if (!plan || Math.abs(plan.approach - actor) > 28) return false
    if (kind === 'chase') return chase
    if (kind === 'carry') return (plan.direction === 1 ? limit - plan.target : plan.target) >= 8
    return true
  })
  let roll = random() * choices.reduce((sum, [, weight]) => sum + weight, 0)
  for (const [kind, weight] of choices) {
    roll -= weight
    if (roll < 0) return kind
  }
  return tap ? 'tap' : undefined
}

/** Project a held dish onto a reachable mouth anchor. On very narrow lanes
 * the two facing ranges may not overlap; keep the dish in the nearest range
 * rather than moving it again after release. */
export function planBowlServing(pointer: number, actor: number, width: number, limit: number) {
  const actorWidth = Math.min(96, width)
  const mouth = 67 * actorWidth / 96
  const edge = actorWidth - mouth
  const choice = (direction: CatDirection, anchor: number) => {
    const target = clampCatPosition(pointer - anchor, limit)
    const center = target + anchor
    return { direction, anchor, target, center, error: Math.abs(center - pointer) }
  }
  const left = choice(-1, edge)
  const right = choice(1, mouth)
  if (Math.abs(left.error - right.error) > 1e-6) return left.error < right.error ? left : right
  return Math.abs(left.target - actor) < Math.abs(right.target - actor) ? left : right
}

/** At the end of the lane, bat the ball back past the paws and turn after it.
 * The ball then travels farther than the cat by the distance between paws. */
export function planChase(x: number, limit: number, facing: CatDirection, ball: number, random = Math.random) {
  const forward = facing === 1 ? limit - x : x
  const direction = forward < 24 && limit - forward > forward ? -facing : facing
  const room = direction === 1 ? limit - x : x
  if (room < 24) return
  const distance = direction * Math.min(room, randomBetween(56, 96, random))
  const target = x + distance
  const anchor = yarnAnchor('yarn-chase').x
  return { target, distance, roll: target + (direction === 1 ? anchor : 96 - anchor) - ball, turn: direction !== facing }
}

export function planStride(distance: number, run: boolean) {
  const span = Math.abs(distance)
  // A longer dash uses the stretched-tail sprint; short chases keep the
  // existing run. Timing and pose share this single gait decision.
  const gait = run ? (span >= 130 ? 'sprint' : 'run') : 'walk'
  if (gait === 'sprint') {
    const minPeriod = 270 // 16 authored key poses at 60 Hz, with a small margin
    const normalMaxPeriod = 290
    const targetSpeed = .3
    const minSpeed = .28
    const maxSpeed = .35
    // Rounding alone can fit too many full strides into a short dash.
    // Limit the count to strides that can reach the minimum speed without
    // shortening their key-pose period.
    const cycles = Math.max(1, Math.min(Math.round(span / 84), Math.floor(span / (minPeriod * minSpeed))))
    const stride = span / cycles
    // The 270–290ms cadence has gaps (e.g. 130px fits neither one nor
    // two cycles at 280–350px/s). In those gaps, lengthen the period only
    // enough to cap travel speed; never shorten it or skip a frame.
    const maxPeriod = Math.max(normalMaxPeriod, stride / maxSpeed)
    const step = Math.max(minPeriod, Math.min(stride / targetSpeed, maxPeriod))
    return { gait, step, duration: step * cycles } as const
  }
  const strideLength = run ? 40 : 21
  const speed = run ? .145 : .048
  // Complete the final step before planting the feet. Each cycle has two contacts.
  const cycles = Math.max(1, Math.round(span / strideLength))
  const period = Math.min(span / cycles / speed, run ? 290 : 510)
  // Allow at least one 60 Hz refresh for each of the 16 authored running poses.
  const step = Math.max(run ? 270 : 310, period)
  return { gait, step, duration: step * cycles } as const
}
