import {
  chooseCatAction, chooseCatTarget, chooseYarnAction, planCatProp, planStride, planYarnPose, randomBetween,
  yarnAnchor, type CatAction, type CatInteraction, type YarnAction, type YarnPose,
} from './homeCatBehavior'
import { pause, type CatMotion } from './homeCatMotion'

/** Leave the ball where it is. If a pose cannot reach it, don't pull it
 * across the floor to make the pose fit. */
async function approachYarn(scene: CatMotion, pose: YarnPose, signal: AbortSignal) {
  const { x, y } = yarnAnchor(pose)
  const plan = planYarnPose(scene.ball, scene.x, 96, scene.limit, x)
  if (Math.abs(plan.target + plan.anchor - scene.ball) > 1) return false
  if ((pose === 'sleep' || pose === 'computing') && Math.abs(plan.target - scene.x) > 28) return false
  // Start the toss with the ball at the forepaws. Roll onto the back under it.
  const approach = pose === 'yarn-roll' ? plan.target - plan.direction * (66 - x) : plan.target
  if (approach < 0 || approach > scene.limit) return false
  await scene.travel(approach, Math.abs(approach - scene.x) > 125, signal)
  await scene.face(plan.direction, signal)
  signal.throwIfAborted()
  scene.pose('crouch')
  await pause(290, signal)
  signal.throwIfAborted()
  if (pose === 'yarn-roll' || pose === 'yarn-carry') {
    await Promise.all([scene.lift(y, signal), scene.moveCat(plan.target, 260, signal)])
    signal.throwIfAborted()
  }
  scene.embed(pose)
  return true
}

async function playYarn(scene: CatMotion, kind: YarnAction, signal: AbortSignal) {
  await scene.face(scene.ball < scene.x + 48 ? -1 : 1, signal)
  signal.throwIfAborted()
  scene.pose('crouch')
  await pause(340, signal)
  signal.throwIfAborted()
  const contactPose: YarnPose = kind === 'chase' ? 'yarn-tap' : `yarn-${kind}`
  if (!(await approachYarn(scene, contactPose, signal))) return
  signal.throwIfAborted()
  const available = scene.direction === 1 ? scene.limit - scene.x : scene.x
  const distance = scene.direction * Math.min(available, kind === 'tap' ? 32 : 86)
  if (kind === 'carry' && available >= 8) {
    await scene.carry(distance, signal)
  } else {
    await pause(kind === 'tangled' ? 2400 : kind === 'roll' ? 1440 : 540, signal)
  }
  signal.throwIfAborted()
  const dy = scene.revealYarn()
  scene.pose('crouch')
  if ((kind === 'tap' || kind === 'chase') && available >= 8) {
    const chase = kind === 'chase' && available >= 24
    const duration = chase ? planStride(distance, true).duration + 145 : 660
    const follow = async () => {
      await pause(145, signal)
      signal.throwIfAborted()
      await scene.travel(scene.x + distance, true, signal)
    }
    await Promise.all([scene.roll(distance, duration, signal), chase && follow()])
    signal.throwIfAborted()
    if (chase) {
      scene.embed('yarn-chase')
      await pause(540, signal)
      signal.throwIfAborted()
      scene.revealYarn()
    }
  } else if (Math.abs(dy) > 3) {
    await scene.drop(dy, signal)
  }
}

export async function live(scene: CatMotion, signal: AbortSignal) {
  scene.pose('idle')
  await pause(randomBetween(2400, 4800), signal)
  let last: CatAction | undefined
  while (!signal.aborted) {
    const action = chooseCatAction(scene.limit)
    const next = action === last ? 'idle' : action
    last = next
    if (next === 'walk' || next === 'run') {
      await scene.travel(chooseCatTarget(scene.x, scene.limit), next === 'run', signal)
    } else if (next === 'play') {
      await playYarn(scene, chooseYarnAction(), signal)
    } else if (next === 'sleep' || next === 'computing') {
      if (await approachYarn(scene, next, signal)) {
        await pause(next === 'sleep' ? randomBetween(20_000, 70_000) : randomBetween(3200, 6700), signal)
        signal.throwIfAborted()
        scene.revealYarn()
        scene.pose(next === 'sleep' ? 'stretch' : 'idle')
        await pause(1350, signal)
      } else {
        signal.throwIfAborted()
        scene.pose(next === 'sleep' ? 'stretch' : 'writing')
        await pause(2300, signal)
      }
    } else {
      scene.pose(next)
      await pause(next === 'idle' ? randomBetween(3500, 12_000) : randomBetween(1600, 5500), signal)
    }
    signal.throwIfAborted()
    scene.pose('idle')
    if (next !== 'idle') await pause(randomBetween(1700, 3500), signal)
  }
}

export async function interact(scene: CatMotion, action: CatInteraction, stationary: boolean, signal: AbortSignal) {
  if (action === 'pet') {
    scene.pose('petting')
    await pause(stationary ? 650 : 1550, signal)
    return
  }

  const kind = action === 'feed' ? 'fish' : 'wand'
  const plan = (reach: number) => planCatProp(scene.x, Math.min(96, scene.width), Math.min(26, scene.width),
    scene.limit, Math.max(0, scene.width - 26), stationary ? 0 : reach, Math.random, kind)
  const initial = plan(action === 'feed' ? 98 : 22)
  if (stationary) scene.orient(initial.direction)
  else await scene.face(initial.direction, signal)
  signal.throwIfAborted()
  scene.showProp(kind, initial.prop)
  if (action === 'feed') {
    if (!stationary) {
      scene.pose('begging')
      await pause(440, signal)
      await scene.travel(initial.target, false, signal)
      signal.throwIfAborted()
      scene.pose('crouch')
      await pause(180, signal)
    }
    signal.throwIfAborted()
    scene.pose('eating')
    await pause(stationary ? 500 : 1150, signal)
    signal.throwIfAborted()
    scene.showProp()
    scene.pose('satisfied')
    await pause(stationary ? 320 : 830, signal)
    return
  }

  scene.pose('teasing')
  await pause(stationary ? 780 : 480, signal)
  if (stationary) return
  for (let round = 0; round < 3; round++) {
    signal.throwIfAborted()
    const next = plan(68)
    await scene.face(next.direction, signal)
    signal.throwIfAborted()
    scene.pose('teasing')
    const jump = async () => {
      await pause(175, signal)
      signal.throwIfAborted()
      scene.pose('pounce')
      await scene.moveCat(next.target, 440, signal)
    }
    await Promise.all([scene.moveProp(next.prop, 590, signal), jump()])
    signal.throwIfAborted()
    scene.pose('teasing')
    await pause(360, signal)
  }
}
