import frames from './cat-assets/frames.json'

export type CatAction = 'idle' | 'walk' | 'run' | 'play' | 'sleep' | 'crouch' | 'peek' | 'stretch' | 'writing' | 'planning' | 'computing'
export type YarnAction = 'tap' | 'chase' | 'roll' | 'tangled' | 'carry'
export type CatInteraction = 'pet' | 'feed' | 'tease'
export type CatPose = Exclude<CatAction, 'play'> | 'turn' | 'static' | 'petting' | 'eating' | 'satisfied' | 'teasing' | 'pounce' | 'begging' | `yarn-${YarnAction}`
export type CatDirection = 1 | -1
export type YarnPose = 'sleep' | 'computing' | `yarn-${YarnAction}`

const aliases = {
  static: 'idle', turn: 'idle', petting: 'stretch', eating: 'crouch',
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

export function chooseCatAction(limit: number, random = Math.random): CatAction {
  // A short stage still allows blinking and quiet activities without travel.
  const rolls: readonly [CatAction, number][] = limit < 20
    ? [['idle', 7], ['peek', 2], ['stretch', 1]]
    : [['idle', 36], ['walk', 25], ['sleep', 16], ['play', 10], ['run', 4],
      ['crouch', 2], ['peek', 1], ['stretch', 2], ['writing', 2], ['planning', 1], ['computing', 1]]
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

export function chooseYarnAction(random = Math.random): YarnAction {
  const roll = random()
  return roll < .33 ? 'tap' : roll < .61 ? 'chase' : roll < .79 ? 'roll' : roll < .87 ? 'tangled' : 'carry'
}

export function planYarnPose(ballCenter: number, actor: number, actorWidth: number, actorLimit: number, bakedX: number) {
  function choice(direction: CatDirection) {
    const anchor = direction === 1 ? bakedX : actorWidth - bakedX
    const target = clampCatPosition(ballCenter - anchor, actorLimit)
    return { direction, target, anchor, score: Math.abs(target + anchor - ballCenter) * 8 + Math.abs(target - actor) }
  }
  const right = choice(1)
  const left = choice(-1)
  return right.score <= left.score ? right : left
}

/** Contact points in a right-facing 96 × 48 frame and the 26 × 38 prop. */
const contacts = {
  fish: { cat: 63, toy: 4 },
  wand: { cat: 71, toy: 8 },
}

export function planCatProp(position: number, actorWidth: number, propWidth: number, catLimit: number, propLimit: number,
  reach: number, random = Math.random, kind: keyof typeof contacts = 'fish') {
  const direction: CatDirection = position < 24 ? 1 : catLimit - position < 24 ? -1 : random() < .5 ? -1 : 1
  const target = clampCatPosition(position + direction * randomBetween(Math.min(28, reach), reach, random), catLimit)
  const contact = contacts[kind]
  const right = actorWidth * contact.cat / 96 - propWidth * contact.toy / 26
  const prop = clampCatPosition(target + (direction === 1 ? right : actorWidth - propWidth - right), propLimit)
  return { direction, prop, target }
}

export function planStride(distance: number, run: boolean) {
  // Complete the final step before planting the feet. Each cycle has two contacts.
  const cycles = Math.max(1, Math.round(Math.abs(distance) / (run ? 34 : 21)))
  const period = Math.min(Math.abs(distance) / cycles / (run ? .145 : .048), run ? 290 : 510)
  const step = Math.max(run ? 190 : 310, period)
  return { step, duration: step * cycles }
}
