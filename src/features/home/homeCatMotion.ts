import { clampCatPosition, planBowlServing, planStride, spriteFor, yarnAnchor, type CatDirection, type CatPose, type PetRestPose, type YarnPose } from './homeCatBehavior'

export interface CatElements {
  stage: HTMLElement
  cat: HTMLElement
  catArt: HTMLElement
  yarn: HTMLElement
  yarnArt: HTMLElement
  bowl: HTMLElement
}

export type CatFood = 'kibble' | 'fish'
export const turnDuration = 230

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

function offset(element: HTMLElement, axis: 'm41' | 'm42' = 'm41') {
  const transform = getComputedStyle(element).transform
  return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform)[axis]
}

function atlasPosition(frame: { column: number; row: number }) {
  return `${-frame.column * 96}px ${-frame.row * 48}px`
}

const translate = (x: number) => `translateX(${x}px)`
const ground = 48
const yarnRadius = 6.5

/** A released ball falls, makes a small rebound, and settles. Scale the
 * duration with its actual height so a paw-level release never hangs in air. */
export function planYarnDrop(dy: number) {
  const height = Math.max(0, -dy)
  const fallTime = (h: number) => Math.sqrt(2 * h / 1800) * 1000
  const fall = Math.max(60, fallTime(height))
  const rebound = height >= 3 ? height * .14 : 0
  const bounce = fallTime(rebound)
  const duration = fall + 2 * bounce
  const frames: Keyframe[] = [
    { transform: `translateY(${-height}px)`, offset: 0, easing: 'ease-in' },
    { transform: 'translateY(0px)', offset: fall / duration, easing: 'ease-out' },
  ]
  if (rebound) frames.push(
    { transform: `translateY(${-rebound}px)`, offset: (fall + bounce) / duration, easing: 'ease-in' },
    { transform: 'translateY(0px)', offset: 1 },
  )
  return { frames, duration }
}

/** All native motion is owned by the same signal as its choreography.
 * Snapshot the in-flight position synchronously, before the next owner starts. */
async function animate(element: HTMLElement, frames: Keyframe[], duration: number, signal: AbortSignal,
  easing: string, freeze?: () => void) {
  signal.throwIfAborted()
  const animation = element.animate(frames, { duration, easing, fill: 'both' })
  const cancel = () => {
    try { freeze?.() } finally { animation.cancel() }
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await animation.finished
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', cancel)
    animation.cancel()
  }
}

export function createCatMotion({ stage, cat, catArt, yarn, yarnArt, bowl }: CatElements, onPoseChanged?: (next: CatPose) => void) {
  let direction: CatDirection = 1
  let width = 0
  let embedded: YarnPose | undefined
  let altitude = 0
  let bowlLift = 0
  let bowlCenter = 0
  const limit = (el: HTMLElement) => Math.max(0, width - el.offsetWidth)
  const place = (el: HTMLElement, x: number) => { el.style.transform = translate(clampCatPosition(x, limit(el))) }

  function resize(initial = false) {
    width = stage.clientWidth
    stage.style.setProperty('--cat-scale', String(Math.min(1, width / 96)))
    place(cat, offset(cat))
    // Leave enough room after a shrink for a paw to reach the ball again.
    const position = initial ? cat.offsetWidth * .79 : offset(yarn)
    place(yarn, limit(cat) < 20 ? 0 : Math.max(24, Math.min(position, limit(yarn) - 24)))
    place(bowl, offset(bowl))
  }

  function pose(next: CatPose, petRest?: PetRestPose) {
    const rest = next === 'petting' ? petRest : undefined
    if (rest) stage.dataset.petRest = rest
    else delete stage.dataset.petRest
    const { frame, step } = spriteFor(rest ?? next)
    if (next !== 'turn') delete stage.dataset.turnFrom
    // Embedding the ball does not always lead to travel (e.g. at the
    // lane edge). Don't inherit a previous walk's stride count; carry()
    // supplies a fresh finite plan only when the actor actually moves.
    if (next === 'yarn-carry') stage.style.setProperty('--cat-strides', '0')
    stage.dataset.pose = next
    stage.style.setProperty('--cat-frame', atlasPosition(frame))
    stage.style.setProperty('--cat-step', atlasPosition(step))
    onPoseChanged?.(next)
  }

  function embed(next: YarnPose) {
    const { x, y } = yarnAnchor(next)
    embedded = next
    yarnArt.style.rotate = ''
    stage.style.setProperty('--cat-pivot', `${x}px ${y}px`)
    stage.dataset.embeddedYarn = 'true'
    pose(next)
  }

  function orient(next: CatDirection) {
    direction = next
    stage.dataset.facing = next === -1 ? 'left' : 'right'
  }

  async function face(next: CatDirection, signal: AbortSignal) {
    signal.throwIfAborted()
    if (direction === next) return
    stage.dataset.turnFrom = direction === 1 ? 'right' : 'left'
    pose('turn')
    await pause(turnDuration / 2, signal)
    signal.throwIfAborted()
    orient(next)
    await pause(turnDuration / 2, signal)
  }

  async function move(el: HTMLElement, to: number, duration: number, signal: AbortSignal, easing = 'ease-in-out') {
    signal.throwIfAborted()
    const target = clampCatPosition(to, limit(el))
    const from = offset(el)
    if (Math.abs(target - from) > .25) {
      await animate(el, [{ transform: translate(from) }, { transform: translate(target) }], duration, signal,
        easing, () => place(el, offset(el)))
      signal.throwIfAborted()
    }
    place(el, target)
  }

  function strideTiming(distance: number, run: boolean) {
    const stride = planStride(distance, run)
    const cycles = Math.round(stride.duration / stride.step)
    // Sprite playback must end with the native travel, even if the JS handoff
    // is delayed. Leaving an infinite loop active makes a stopped cat run in place.
    stage.style.setProperty('--cat-period', stride.step + 'ms')
    stage.style.setProperty('--cat-strides', String(cycles))
    if (stride.gait === 'walk') {
      // The opening blink is a two-stride strip; short walks may use only
      // part of it. The steady four-stride strip can end on any full stride.
      const intro = Math.min(2, cycles)
      stage.style.setProperty('--cat-walk-intro-count', String(intro / 2))
      stage.style.setProperty('--cat-walk-loop-count', String((cycles - intro) / 4))
      stage.style.setProperty('--cat-walk-loop-delay', intro * stride.step + 'ms')
    }
    return stride
  }

  async function travel(to: number, run: boolean, signal: AbortSignal) {
    const distance = to - offset(cat)
    signal.throwIfAborted()
    if (Math.abs(distance) < 2) {
      place(cat, to)
      return
    }
    await face(distance < 0 ? -1 : 1, signal)
    signal.throwIfAborted()
    const stride = strideTiming(distance, run)
    pose(stride.gait)
    await move(cat, to, stride.duration, signal,
      run ? 'linear' : 'cubic-bezier(.2,.15,.8,.88)')
    signal.throwIfAborted()
  }

  function animateYarnHeight(frames: Keyframe[], duration: number, signal: AbortSignal, easing: string) {
    yarnArt.style.rotate = ''
    return animate(yarnArt, frames, duration, signal, easing,
      () => { altitude = offset(yarnArt, 'm42') })
  }

  function dropYarn(dy: number, signal: AbortSignal) {
    const { frames, duration } = planYarnDrop(dy)
    // A dragged ball is held with an inline height. The landing owns its
    // transform from this point; when the animation ends it rests at zero.
    altitude = 0
    yarnArt.style.transform = ''
    return animateYarnHeight(frames, duration, signal, 'linear')
  }

  // Baked poses rotate/breathe around this exact pivot. The actor's track may
  // be moving (carry), so resolve world coordinates only at release.
  function revealYarn() {
    if (!embedded) return 0
    const { x, y } = yarnAnchor(embedded)
    place(yarn, offset(cat) + (direction === 1 ? x : cat.offsetWidth - x) - yarnRadius)
    embedded = undefined
    delete stage.dataset.embeddedYarn
    return y - (ground - yarnRadius)
  }

  async function roll(distance: number, duration: number, signal: AbortSignal) {
    signal.throwIfAborted()
    const from = offset(yarn)
    const target = clampCatPosition(from + distance, limit(yarn))
    // Use actual travel after clamping, not the requested distance: the ball
    // must not keep spinning in place after it reaches the edge of the lane.
    if (Math.abs(target - from) <= .25) { place(yarn, target); return }
    const easing = 'cubic-bezier(.18,.54,.45,1)'
    const turn = parseFloat(yarnArt.style.rotate) || 0
    const end = turn + (target - from) / yarnRadius * 180 / Math.PI
    await Promise.all([
      move(yarn, target, duration, signal, easing),
      animate(yarnArt, [{ rotate: turn + 'deg' }, { rotate: end + 'deg' }], duration, signal, easing,
        () => { yarnArt.style.rotate = getComputedStyle(yarnArt).rotate }),
    ])
    signal.throwIfAborted()
    yarnArt.style.rotate = end % 360 + 'deg'
  }

  async function releaseToss(dy: number, distance: number, signal: AbortSignal) {
    signal.throwIfAborted()
    const from = offset(yarn)
    const target = clampCatPosition(from + distance, limit(yarn))
    const airborneTarget = from + (target - from) * .78
    // CSS individual rotation is composed before transform translation.
    // Rotating the lifted sprite while it drops would rotate its vertical
    // axis too. Move its ground track during the fall, then roll only once
    // the ball has settled back onto the floor.
    await Promise.all([
      dropYarn(dy, signal),
      move(yarn, airborneTarget, planYarnDrop(dy).duration, signal, 'ease-out'),
    ])
    signal.throwIfAborted()
    await roll(target - offset(yarn), 120, signal)
  }

  function reset() {
    const dy = revealYarn() || altitude
    altitude = 0
    yarnArt.style.transform = ''
    hideBowl()
    catArt.style.transform = ''
    pose('static')
    return dy
  }

  function setBallLift(lift: number) {
    const height = clampCatPosition(lift, Math.max(0, stage.clientHeight - yarn.offsetHeight))
    altitude = height ? -height : 0
    yarnArt.style.transform = height ? `translateY(${altitude}px)` : ''
    return height
  }

  function placeBall(center: number, lift = 0) {
    // Keep the leading paws able to reach the ball at either end of the lane.
    const tap = yarnAnchor('yarn-tap').x
    const edge = limit(cat) >= 20 ? Math.min(tap, 96 - tap) : yarn.offsetWidth / 2
    place(yarn, Math.max(edge, Math.min(center, width - edge)) - yarnRadius)
    setBallLift(lift)
  }

  function setCatLift(lift: number) {
    // The held sprite has 12 CSS pixels of transparent top padding.
    // Leave a further 2px margin so the ears never collide with the navbar.
    const scale = Math.min(1, width / 96)
    const height = clampCatPosition(lift, Math.max(0, Math.min(10, stage.clientHeight - 38 * scale)))
    catArt.style.transform = height ? `translateY(${-height}px)` : ''
    return height
  }

  function placeCat(x: number, lift: number) {
    place(cat, x)
    setCatLift(lift)
  }

  async function landCat(height: number, signal: AbortSignal) {
    signal.throwIfAborted()
    pose('held')
    catArt.style.transform = ''
    if (height > .5) {
      const duration = Math.max(70, Math.sqrt(2 * height / 1800) * 1000)
      await animate(catArt, [{ transform: `translateY(${-height}px)` }, { transform: 'translateY(0px)' }],
        duration, signal, 'ease-in')
    }
    signal.throwIfAborted()
    // Plant all four paws with a short crouch before returning to idle.
    pose('crouch')
    await pause(140, signal)
    signal.throwIfAborted()
    pose('idle')
  }

  const bowlWidth = () => Math.min(22, width * .25)

  function setBowlLift(lift: number) {
    bowlLift = clampCatPosition(lift, Math.max(0, stage.clientHeight - bowl.offsetHeight))
    bowl.style.translate = `0 ${-bowlLift}px`
  }

  function showBowl(position: number, food: CatFood) {
    const left = clampCatPosition(position, Math.max(0, width - bowlWidth()))
    bowlCenter = left + bowlWidth() / 2
    place(bowl, left)
    stage.dataset.food = food
    stage.dataset.bowl = 'true'
    setBowlLift(22)
  }

  function bowlTarget() {
    return planBowlServing(bowlCenter, offset(cat), width, limit(cat))
  }

  function moveHeldBowl(x: number, y: number) {
    if (!stage.dataset.bowl || stage.dataset.pose !== 'begging') return
    const origin = offset(cat)
    const plan = planBowlServing(x, origin, width, limit(cat))
    bowlCenter = plan.center
    place(bowl, bowlCenter - bowlWidth() / 2)
    // Follow the pointer's center, but never pass through the floor or the
    // top of the existing lane. A held dish always has a tiny clearance.
    setBowlLift(Math.max(3, stage.clientHeight - bowl.offsetHeight / 2 - y))
    // Look at the dish's actual side while it is held. The nearest
    // feasible serving pose may face the opposite way after the cat moves
    // around a dish placed very close to a lane edge.
    const side = bowlCenter - origin - cat.offsetWidth / 2
    if (Math.abs(side) > 4) orient(side > 0 ? 1 : -1)
  }

  async function landBowl(stationary: boolean, signal: AbortSignal) {
    signal.throwIfAborted()
    const height = bowlLift
    bowlLift = 0
    bowl.style.translate = ''
    if (stationary || height < .5) return
    await animate(bowl, [{ translate: `0 ${-height}px` }, { translate: '0 0px' }],
      Math.max(80, Math.sqrt(2 * height / 1800) * 1000), signal, 'ease-in')
    signal.throwIfAborted()
  }

  function hideBowl() {
    bowlLift = 0
    bowl.style.translate = ''
    delete stage.dataset.bowl
    delete stage.dataset.food
  }

  resize(true)
  return {
    get limit() { return limit(cat) },
    get width() { return width },
    get x() { return offset(cat) },
    get catLift() { return Math.max(0, -offset(catArt, 'm42')) },
    get ball() { return offset(yarn) + yarnRadius },
    get direction() { return direction },
    resize, reset, pose, orient, face, travel, embed, revealYarn, roll, releaseToss, placeBall, setBallLift,
    setCatLift, placeCat, landCat, showBowl, moveHeldBowl, bowlTarget, landBowl, hideBowl,
    carry: (distance: number, signal: AbortSignal) =>
      move(cat, offset(cat) + distance, strideTiming(distance, false).duration, signal, 'cubic-bezier(.2,.15,.8,.88)'),
    moveCat: (target: number, ms: number, signal: AbortSignal) => move(cat, target, ms, signal),
    lift: (y: number, signal: AbortSignal) => animateYarnHeight([
      { transform: 'translateY(0px)' }, { transform: `translateY(${y - (ground - yarnRadius)}px)` },
    ], 260, signal, 'ease-out'),
    drop: dropYarn,
  }
}

export type CatMotion = ReturnType<typeof createCatMotion>
