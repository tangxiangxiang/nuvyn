import {
  chooseCatAction, chooseCatTarget, chooseYarnAction, chooseYarnFollowup, chooseYarnOpening, planChase, planStride, planYarnApproach, randomBetween,
  yarnAnchor, type CatAction, type CatAttention, type CatInteraction, type PetRestPose, type YarnAction, type YarnPose,
} from './homeCatBehavior'
import { pause, turnDuration, type CatMotion } from './homeCatMotion'

export const mealDuration = 2400
export const petReactionDuration = 1100
const chaseCatchDuration = 120

/** Leave the ball where it is. If a pose cannot reach it, don't pull it
 * across the floor to make the pose fit. */
async function approachYarn(scene: CatMotion, pose: YarnPose, signal: AbortSignal) {
  const { y } = yarnAnchor(pose)
  const plan = planYarnApproach(scene.ball, scene.x, scene.limit, pose)
  if (!plan) return false
  // Start the toss with the ball at the forepaws. Roll onto the back under it.
  const { approach } = plan
  const distance = Math.abs(approach - scene.x)
  // A small adjustment at the paws shouldn't trigger a walk and two turns.
  if (distance >= 12) await scene.travel(approach, distance > 125, signal)
  await scene.face(plan.direction, signal)
  signal.throwIfAborted()
  scene.pose('crouch')
  if (distance < 12) await scene.moveCat(approach, 130, signal)
  await pause(230, signal)
  signal.throwIfAborted()
  if (pose === 'yarn-roll' || pose === 'yarn-carry') {
    await Promise.all([scene.lift(y, signal), scene.moveCat(plan.target, 260, signal)])
    signal.throwIfAborted()
  }
  scene.embed(pose)
  return true
}

async function playYarn(scene: CatMotion, kind: YarnAction, signal: AbortSignal) {
  const contactPose: YarnPose = kind === 'chase' ? 'yarn-tap' : `yarn-${kind}`
  if (!(await approachYarn(scene, contactPose, signal))) return false
  signal.throwIfAborted()
  const available = scene.direction === 1 ? scene.limit - scene.x : scene.x
  const distance = scene.direction * Math.min(available, kind === 'tap' ? 32 : 86)
  if (kind === 'carry' && available >= 8) {
    await scene.carry(distance, signal)
  } else {
    await pause(kind === 'tangled' ? 2400 : kind === 'roll' ? 1440 : 240, signal)
  }
  signal.throwIfAborted()
  const dy = scene.revealYarn()
  scene.pose('crouch')
  // Release at the exact baked ball anchor. A belly-up toss falls outward
  // toward the forepaws instead of landing underneath the standing kitten.
  // Its independent horizontal and vertical animations share the owner,
  // so interrupting the toss preserves the current world position.
  if (dy < -.5) {
    if (kind === 'roll') {
      const slide = scene.direction * (yarnAnchor('yarn-tap').x + 14 - yarnAnchor('yarn-roll').x)
      await scene.releaseToss(dy, slide, signal)
    } else {
      await scene.drop(dy, signal)
    }
  }
  signal.throwIfAborted()
  const chase = kind === 'chase' && planChase(scene.x, scene.limit, scene.direction, scene.ball)
  if (chase) {
    const lead = 145
    const duration = planStride(chase.distance, true).duration + lead + (chase.turn ? turnDuration : 0)
    const follow = async () => {
      await pause(lead, signal)
      signal.throwIfAborted()
      await scene.travel(chase.target, true, signal)
      signal.throwIfAborted()
      // The ball may still be rolling after the cat reaches the target.
      // Plant the feet rather than continuing the running pose in place.
      scene.pose('crouch')
    }
    await Promise.all([scene.roll(chase.roll, duration, signal), follow()])
    signal.throwIfAborted()
    scene.embed('yarn-chase')
    // The catch artwork is airborne. Show the contact very briefly, then
    // land; a long stationary hold makes the leap look like hovering.
    await pause(chaseCatchDuration, signal)
    signal.throwIfAborted()
    scene.revealYarn()
    scene.pose('crouch')
  } else if ((kind === 'tap' || kind === 'chase') && available >= 8) {
    await scene.roll(distance, 660, signal)
  }
  return true
}

export async function live(scene: CatMotion, signal: AbortSignal, initialRest?: PetRestPose) {
  scene.pose(initialRest ?? 'idle')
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
    } else if (next === 'sleep') {
      const sleeping = await approachYarn(scene, next, signal)
      // Rest where the cat is when the yarn is too far away. A nap doesn't
      // need to move the independent ball or consume a travel action.
      if (!sleeping) scene.pose('nap')
      await pause(randomBetween(20_000, 70_000), signal)
      signal.throwIfAborted()
      if (sleeping) scene.revealYarn()
      signal.throwIfAborted()
      scene.pose('stretch')
      await pause(sleeping ? 1350 : 2300, signal)
    } else {
      scene.pose(next)
      const duration = next === 'idle' ? randomBetween(3500, 12_000)
        : next === 'sit' ? randomBetween(8000, 20_000)
        : next === 'belly-up' ? randomBetween(9000, 18_000)
        : next === 'yawn' ? randomBetween(900, 1450)
        : randomBetween(1600, 5500)
      await pause(duration, signal)
    }
    signal.throwIfAborted()
    scene.pose('idle')
    if (next !== 'idle') await pause(randomBetween(1700, 3500), signal)
  }
}

/** A nearby pointer gets a short, grounded glance. Leaving interrupts the
 * hold, not the half-turn, so the original stance can return naturally. */
export async function watch(scene: CatMotion, target: CatAttention, release: AbortSignal, signal: AbortSignal) {
  signal.throwIfAborted()
  if (target === 'front') {
    scene.pose('watch')
    await pause(turnDuration / 2, signal)
  } else {
    await scene.face(target, signal)
    signal.throwIfAborted()
    scene.pose('idle')
  }
  if (!release.aborted) {
    await pause(1400, AbortSignal.any([release, signal])).catch(error => {
      signal.throwIfAborted()
      if (!release.aborted) throw error
    })
  }
  signal.throwIfAborted()
  if (target === 'front') {
    scene.pose('watch-return')
    await pause(turnDuration / 2, signal)
    signal.throwIfAborted()
  }
  scene.pose('idle')
}

export async function interact(scene: CatMotion, action: CatInteraction, stationary: boolean, signal: AbortSignal,
  feedHold?: AbortSignal, petRest?: PetRestPose) {
  if (action === 'pet') {
    scene.pose('petting', petRest)
    await pause(stationary ? 650 : petReactionDuration + 200, signal)
    return
  }

  if (action === 'feed') {
    // Choose the serving position once on press, then face the suspended
    // bowl. At the lane edge, serve on the side with room to approach.
    signal.throwIfAborted()
    const forward = scene.direction === 1 ? scene.limit - scene.x : scene.x
    const backward = scene.direction === 1 ? scene.x : scene.limit - scene.x
    const direction = !stationary && forward < 20 && backward > forward
      ? (scene.direction === 1 ? -1 : 1) : scene.direction
    const available = direction === 1 ? scene.limit - scene.x : scene.x
    const target = scene.x + direction * Math.min(stationary ? 0 : 80, available)
    const scale = Math.min(1, scene.width / 96)
    const bowlWidth = Math.min(22, scene.width * .25)
    const mouth = direction === 1 ? 67 : 96 - 67
    scene.orient(direction)
    scene.pose('begging')
    scene.showBowl(target + mouth * scale - bowlWidth / 2, Math.random() < .5 ? 'kibble' : 'fish')

    // A pointer release starts the fall immediately; keyboard activation
    // briefly displays the same raised bowl without requiring a hold.
    if (feedHold) {
      if (!feedHold.aborted && !signal.aborted) {
        const end = AbortSignal.any([signal, feedHold])
        await new Promise<void>(resolve => end.addEventListener('abort', () => resolve(), { once: true }))
      }
    } else {
      await pause(stationary ? 200 : 440, signal)
    }
    signal.throwIfAborted()
    // Use the final preview position, not the initial serving point: the
    // held bowl may have moved to the opposite side of the kitten.
    const serving = scene.bowlTarget()
    await scene.landBowl(stationary, signal)
    signal.throwIfAborted()
    if (!stationary) {
      await scene.travel(serving.target, false, signal)
      // Travel faces the direction of movement, which can be different
      // from the final mouth anchor when approaching a nearby dish.
      await scene.face(serving.direction, signal)
    } else {
      scene.placeCat(serving.target, 0)
      scene.orient(serving.direction)
    }
    signal.throwIfAborted()
    scene.pose('eating')
    await pause(stationary ? 650 : mealDuration, signal)
    signal.throwIfAborted()
    scene.pose('satisfied')
    await pause(stationary ? 320 : 620, signal)
    signal.throwIfAborted()
    scene.hideBowl()
    return
  }

  if (stationary) {
    scene.pose('teasing')
    await pause(780, signal)
    return
  }
  const opening = chooseYarnOpening(scene.ball, scene.x, scene.limit)
  const played = opening && await playYarn(scene, opening, signal)
  signal.throwIfAborted()
  scene.pose('crouch')
  await pause(randomBetween(350, 650), signal)
  signal.throwIfAborted()
  const followup = played && opening === 'chase' ? chooseYarnFollowup() : undefined
  if (followup) {
    await playYarn(scene, followup, signal)
    signal.throwIfAborted()
    scene.pose('crouch')
    await pause(randomBetween(250, 450), signal)
  }
}
