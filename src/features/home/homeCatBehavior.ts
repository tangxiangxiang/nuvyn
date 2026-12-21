export type CatAction = 'idle' | 'walk' | 'run' | 'play' | 'sleep'
export type CatInteraction = 'pet' | 'feed' | 'tease'
export type CatPose = CatAction | 'turn' | 'static' | 'petting' | 'eating' | 'satisfied' | 'teasing' | 'pounce'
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
    : [['idle', 40], ['walk', 25], ['sleep', 20], ['play', 10], ['run', 5]]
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

export function planCatPlay(ball: number, actorWidth: number, ballWidth: number, catLimit: number, ballLimit: number) {
  // Try the near side first. At either edge switch sides so a paw can push
  // the yarn inward without placing any part of the drawing outside the stage.
  const gap = 2
  const targetRight = ball - actorWidth + gap
  const targetLeft = ball + ballWidth - gap
  const nearLeftEdge = ball < 12
  const nearRightEdge = ballLimit - ball < 12
  const rightward = nearLeftEdge || (!nearRightEdge && targetRight >= 0
    && (targetLeft > catLimit || ballLimit - ball > 22))
  const direction: CatDirection = rightward ? 1 : -1
  return {
    direction,
    target: clampCatPosition(rightward ? targetRight : targetLeft, catLimit),
    yarn: clampCatPosition(ball + direction * 22, ballLimit),
  }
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
