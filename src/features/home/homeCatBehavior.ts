export type CatAction = 'idle' | 'walk' | 'run' | 'play' | 'sleep' | 'crouch' | 'peek' | 'stretch' | 'writing' | 'planning' | 'computing'
export type YarnAction = 'tap' | 'chase' | 'roll' | 'tangled' | 'carry'
export type CatInteraction = 'pet' | 'feed' | 'tease'
export type CatPose = CatAction | 'turn' | 'static' | 'petting' | 'eating' | 'satisfied' | 'teasing' | 'pounce' | 'begging' | `yarn-${YarnAction}`
export type CatDirection = 1 | -1

export function randomBetween(low: number, high: number, random = Math.random): number {
  return low + (high - low) * random()
}

export function clampCatPosition(position: number, limit: number): number {
  return Math.max(0, Math.min(limit, position))
}

export function chooseCatAction(limit: number, random = Math.random): CatAction {
  // A short stage still allows blinking and sleep without shuffling at the edge.
  const rolls: readonly [CatAction, number][] = limit < 20
    ? [['idle', 7], ['sleep', 2], ['play', 1]]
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
  const choices = ([1, -1] as const).map(direction => {
    const anchor = direction === 1 ? bakedX : actorWidth - bakedX
    const target = clampCatPosition(ballCenter - anchor, actorLimit)
    return { direction, target, anchor, score: Math.abs(target + anchor - ballCenter) * 8 + Math.abs(target - actor) }
  })
  return choices[0]!.score <= choices[1]!.score ? choices[0]! : choices[1]!
}

/** Put the prop just beyond a reachable snout, facing into the stage when
 * the cat is near either edge. Limit the approach length for short actions. */
export function planCatProp(position: number, actorWidth: number, propWidth: number, catLimit: number, propLimit: number,
  reach: number, random = Math.random) {
  const roomLeft = position
  const roomRight = catLimit - position
  const direction: CatDirection = roomLeft < 24 ? 1 : roomRight < 24 ? -1 : random() < .5 ? -1 : 1
  const travel = randomBetween(Math.min(22, reach), reach, random)
  const destination = clampCatPosition(position + direction * travel, catLimit)
  const prop = clampCatPosition(direction === 1 ? destination + actorWidth - 3 : destination - propWidth + 3, propLimit)
  const target = clampCatPosition(direction === 1 ? prop - actorWidth + 3 : prop + propWidth - 3, catLimit)
  return { direction, prop, target }
}
