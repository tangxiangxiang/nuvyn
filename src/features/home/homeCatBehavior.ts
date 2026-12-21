export type CatAction = 'idle' | 'walk' | 'run' | 'play' | 'sleep'
export type CatPose = CatAction | 'turn' | 'static'
export type CatDirection = 1 | -1

export function randomBetween(low: number, high: number, random = Math.random): number {
  return low + (high - low) * random()
}

export function clampCatPosition(position: number, limit: number): number {
  return Math.max(0, Math.min(limit, position))
}

export function chooseCatAction(limit: number, compact: boolean, random = Math.random): CatAction {
  // A short stage still allows blinking and sleep without shuffling at the edge.
  const rolls: readonly [CatAction, number][] = limit < 20
    ? [['idle', 7], ['sleep', 2], ['play', 1]]
    : [['idle', compact ? 44 : 40], ['walk', 25], ['sleep', 20], ['play', 10], ['run', compact ? 1 : 5]]
  let roll = random() * rolls.reduce((sum, [, weight]) => sum + weight, 0)
  for (const [action, weight] of rolls) {
    roll -= weight
    if (roll < 0) return action
  }
  return 'idle'
}

export function chooseCatTarget(position: number, limit: number, compact: boolean, random = Math.random): number {
  const span = Math.min(compact ? 77 : 190, limit)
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
