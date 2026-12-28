<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { onKeyStroke } from '@vueuse/core'
import { NButton, NIcon, NPopover } from 'naive-ui'
import { BallFootball, Fish, HandMove, Paw } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import restUrl from './cat-assets/rest.webp'
import walkUrl from './cat-assets/walk-smooth.webp'
import runUrl from './cat-assets/run-smooth.webp'
import sprintUrl from './cat-assets/sprint-smooth.webp'
import feedUrl from './cat-assets/feed.png'
import turnUrl from './cat-assets/turn.webp'
import yarnUrl from './cat-assets/yarn.webp'
import bowlUrl from './cat-assets/bowl.webp'
import fishBowlUrl from './cat-assets/bowl-fish.webp'
import { interact, live, watch, mealDuration, petReactionDuration } from './homeCatActions'
import { createCatMotion, turnDuration, type CatMotion } from './homeCatMotion'
import { chooseCatAttention, yarnAnchor, type CatAttention, type CatInteraction, type CatPose, type PetRestPose } from './homeCatBehavior'

const stage = ref<HTMLElement | null>(null)
const cat = ref<HTMLElement | null>(null)
const catArt = ref<HTMLElement | null>(null)
const motionAssets = ref(false)
const restReady = ref(false)
const walkReady = ref(false)
const runReady = ref(false)
const sprintReady = ref(false)
const feedReady = ref(false)
const turnReady = ref(false)
// A strip decoded during a finite gesture must not begin at frame zero
// halfway through its native motion. Keep the atlas for that gesture and
// activate the newly decoded art at the next independent pose boundary.
const finiteArt = {
  walk: { ready: walkReady, poses: ['walk', 'yarn-carry'] },
  run: { ready: runReady, poses: ['run'] },
  sprint: { ready: sprintReady, poses: ['sprint'] },
  turn: { ready: turnReady, poses: ['turn', 'watch', 'watch-return'] },
  rest: { ready: restReady, poses: ['petting'] },
  feed: { ready: feedReady, poses: ['eating', 'satisfied'] },
} as const
const pendingArt = new Set<keyof typeof finiteArt>()

function onArtLoaded(kind: keyof typeof finiteArt) {
  const art = finiteArt[kind]
  if (art.poses.some(pose => pose === stage.value?.dataset.pose)) pendingArt.add(kind)
  else art.ready.value = true
}

function onPoseChanged(next: CatPose) {
  for (const kind of pendingArt) {
    const art = finiteArt[kind]
    if (art.poses.some(pose => pose === next)) continue
    art.ready.value = true
    pendingArt.delete(kind)
  }
}
const yarn = ref<HTMLElement | null>(null)
const yarnArt = ref<HTMLElement | null>(null)
const bowl = ref<HTMLElement | null>(null)
const { t } = useI18n()
const actions = { pet: HandMove, feed: Fish, tease: BallFootball } as const
const interaction = ref<CatInteraction | null>(null)
const controls = ref<HTMLElement | null>(null)
const actionButtons = ref<HTMLElement | null>(null)
const expanded = ref(false)
const ballDragging = ref(false)
const catDragging = ref(false)
const feedDragging = ref(false)
const ballHoldMs = 350
const ballMoveTolerance = 8
const carryAnchor = yarnAnchor('yarn-carry')

async function toggleControls(event: MouseEvent) {
  if (expanded.value) {
    closeControls()
    return
  }
  expanded.value = true
  if (event.detail === 0) {
    await nextTick()
    if (expanded.value) actionButtons.value?.querySelector('button')?.focus({ preventScroll: true })
  }
}

function closeControls(restoreFocus = false) {
  cancelFeed()
  if (restoreFocus) controls.value?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus({ preventScroll: true })
  expanded.value = false
}

function onPopoverOutside(event: MouseEvent) {
  // The manual popover reports its trigger as outside too; let the trigger
  // toggle exactly once instead of closing and reopening on the same click.
  if (event.target instanceof Node && controls.value?.contains(event.target)) return
  closeControls()
}

onKeyStroke('Escape', () => {
  leaveAttention()
  cancelCat()
  cancelBall()
  if (!expanded.value) return
  closeControls(controls.value?.contains(document.activeElement) || actionButtons.value?.contains(document.activeElement))
})

let life: AbortController | undefined
let resize: ResizeObserver | undefined
let intersection: IntersectionObserver | undefined
let reduced: MediaQueryList | undefined
let visible = false
let scene: CatMotion | undefined
let attentionTimer: number | undefined
let attentionRelease: AbortController | undefined
let attentionTarget: CatAttention | undefined
let pointerNear: { x: number; y: number } | undefined
let attentionCooldown = 0
let keyboardFocus: HTMLElement | undefined
let feedHold: { pointerId: number; element: HTMLElement; controller: AbortController; x: number; y: number; dragged: boolean } | undefined
let catGesture: { pointerId: number; element: HTMLElement; x: number; y: number; origin: number; lift: number; timer: number; rest?: PetRestPose } | undefined
let ballGesture: { pointerId: number; element: HTMLElement; x: number; y: number; center: number; lift: number; timer: number } | undefined

function releaseFeed() {
  const hold = feedHold
  feedHold = undefined
  feedDragging.value = false
  // Cancellation can happen before pointerup while the popover is still
  // mounted (blur, hidden page, resize). Retire its capture just like the
  // cat and ball gestures; a later lostpointercapture is no longer ours.
  if (hold?.element.hasPointerCapture(hold.pointerId)) hold.element.releasePointerCapture(hold.pointerId)
  hold?.controller.abort()
}

function cancelFeed() {
  if (!feedHold) return
  // Abort the choreography before releasing its hold. A cancelled gesture
  // is not a confirmed serving, even if the begging delay has elapsed.
  suspend()
  syncActivity()
}

function pressFeed(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || !active() || !scene || feedHold || !(event.currentTarget instanceof HTMLElement)) return
  const element = event.currentTarget
  const drop = suspend()
  feedHold = { pointerId: event.pointerId, element, controller: new AbortController(), x: event.clientX, y: event.clientY, dragged: false }
  start(scene, 'feed', drop)
  element.setPointerCapture(event.pointerId)
}

function moveFeed(event: PointerEvent) {
  const hold = feedHold
  if (!hold || hold.pointerId !== event.pointerId || !scene || !stage.value || !active()) return
  if (!hold.dragged && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) < ballMoveTolerance) return
  hold.dragged = true
  // Keep the captured button mounted, but don't let its popover obscure
  // the bowl while the pointer is dragging across the stage.
  feedDragging.value = true
  const bounds = stage.value.getBoundingClientRect()
  scene.moveHeldBowl(event.clientX - bounds.left, event.clientY - bounds.top)
}

function endFeed(event: PointerEvent) {
  if (feedHold?.pointerId !== event.pointerId) return
  const dragged = feedHold.dragged
  if (dragged) moveFeed(event)
  releaseFeed()
  // A drag leaves the popover and serves in the stage; close it on release
  // so the falling dish stays visible. A normal click keeps it expanded.
  if (dragged) expanded.value = false
}

function cancelFeedPointer(event: PointerEvent) {
  if (feedHold?.pointerId === event.pointerId) cancelFeed()
}

function clearBallGesture() {
  const gesture = ballGesture
  ballGesture = undefined
  ballDragging.value = false
  if (!gesture) return
  window.clearTimeout(gesture.timer)
  if (gesture.element.hasPointerCapture(gesture.pointerId)) gesture.element.releasePointerCapture(gesture.pointerId)
}

function settleBall() {
  const drop = suspend()
  if (drop < -.5 && active() && !reduced?.matches && scene && scene.limit >= 20) start(scene, null, drop)
  else syncActivity()
}

function cancelBall() {
  if (!ballGesture) return
  settleBall()
}

function pressBall(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || !active() || !scene || ballGesture || !(event.currentTarget instanceof HTMLElement)) return
  const element = event.currentTarget
  keyboardFocus = undefined
  element.setPointerCapture(event.pointerId)
  // Direct manipulation owns the lane until the pointer is released.
  const drop = suspend()
  // Grabbing a ball during a bounce freezes it at that height, rather than
  // pulling it to the floor before the long press threshold.
  const lift = scene.setBallLift(-drop)
  const gesture = { pointerId: event.pointerId, element, x: event.clientX, y: event.clientY, center: scene.ball, lift, timer: 0 }
  ballGesture = gesture
  gesture.timer = window.setTimeout(() => {
    if (ballGesture !== gesture || !active()) return
    ballDragging.value = true
  }, ballHoldMs)
}

function moveBall(event: PointerEvent) {
  const gesture = ballGesture
  if (!gesture || gesture.pointerId !== event.pointerId || !scene) return
  const dx = event.clientX - gesture.x
  const dy = event.clientY - gesture.y
  if (ballDragging.value) scene.placeBall(gesture.center + dx, gesture.lift - dy)
  else if (Math.hypot(dx, dy) > ballMoveTolerance) cancelBall()
}

function endBall(event: PointerEvent) {
  const gesture = ballGesture
  if (!gesture || gesture.pointerId !== event.pointerId) return
  const dragged = ballDragging.value
  const tap = !dragged && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) <= ballMoveTolerance
  if (dragged) moveBall(event)
  clearBallGesture()
  if (tap) runInteraction('tease')
  else settleBall()
}

function cancelBallPointer(event: PointerEvent) {
  if (ballGesture?.pointerId === event.pointerId) cancelBall()
}

function clickBall(event: MouseEvent) {
  // Pointer release decides tap versus drag; keyboard activation is a tap.
  if (event.detail === 0) runInteraction('tease')
}

function nudgeBall(direction: -1 | 1) {
  if (!scene || !active()) return
  suspend()
  scene.placeBall(scene.ball + direction * 24)
  syncActivity()
}

function nudgeBallHeight(direction: -1 | 1) {
  if (!scene || !active()) return
  const drop = suspend()
  scene.setBallLift(-drop + direction * 12)
  settleBall()
}

function clearCatGesture() {
  const gesture = catGesture
  catGesture = undefined
  catDragging.value = false
  if (!gesture) return
  window.clearTimeout(gesture.timer)
  if (gesture.element.hasPointerCapture(gesture.pointerId)) gesture.element.releasePointerCapture(gesture.pointerId)
}

function restingPosture(): PetRestPose | undefined {
  const pose = stage.value?.dataset.pose
  const rest = pose === 'petting' ? stage.value?.dataset.petRest : pose
  // Waking from sleep releases the baked yarn; keep the matching
  // independent nap posture without showing the toy twice.
  return rest === 'sit' ? 'sit' : rest === 'nap' || rest === 'sleep' ? 'nap' : undefined
}

function settleCat(action: CatInteraction | null = null, rest?: PetRestPose) {
  const height = scene?.catLift ?? 0
  const drop = suspend()
  if (active() && scene) {
    if (action || (height > .5 && !reduced?.matches && scene.width >= 96)) start(scene, action, drop, height, rest)
    else syncActivity(rest)
  }
}

function cancelCat() {
  if (catGesture) settleCat(null, catDragging.value ? undefined : catGesture.rest)
}

function pressCat(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || !active() || !scene || catGesture || !(event.currentTarget instanceof HTMLElement)) return
  const element = event.currentTarget
  keyboardFocus = undefined
  const previousLift = scene.catLift
  const rest = restingPosture()
  suspend()
  element.setPointerCapture(event.pointerId)
  // A tap on a resting kitten should not stand it up before the user has
  // lifted a finger. Long press still transitions to the normal held art.
  if (rest) scene.pose(rest)
  // A re-grab during landing holds the current altitude without snapping.
  if (previousLift > .5) {
    scene.pose('held')
    scene.setCatLift(previousLift)
  }
  const gesture = { pointerId: event.pointerId, element, x: event.clientX, y: event.clientY, origin: scene.x, lift: previousLift, timer: 0, rest }
  catGesture = gesture
  gesture.timer = window.setTimeout(() => {
    if (catGesture !== gesture || !active() || !scene) return
    catDragging.value = true
    scene.pose('held')
    gesture.lift = scene.setCatLift(Math.max(7, previousLift))
  }, ballHoldMs)
}

function moveCat(event: PointerEvent) {
  const gesture = catGesture
  if (!gesture || gesture.pointerId !== event.pointerId || !scene) return
  const dx = event.clientX - gesture.x
  const dy = event.clientY - gesture.y
  if (catDragging.value) scene.placeCat(gesture.origin + dx, Math.max(3, gesture.lift - dy))
  else if (Math.hypot(dx, dy) > ballMoveTolerance) cancelCat()
}

function endCat(event: PointerEvent) {
  const gesture = catGesture
  if (!gesture || gesture.pointerId !== event.pointerId) return
  const dragged = catDragging.value
  const tap = !dragged && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) <= ballMoveTolerance
  if (dragged) moveCat(event)
  clearCatGesture()
  settleCat(tap ? 'pet' : null, tap ? gesture.rest : undefined)
}

function cancelCatPointer(event: PointerEvent) {
  if (catGesture?.pointerId === event.pointerId) cancelCat()
}

function clickCat(event: MouseEvent) {
  // Pointer release chooses pet or drag; keyboard activation still pets.
  if (event.detail === 0) runInteraction('pet')
}

function nudgeCat(direction: -1 | 1) {
  if (!scene || !active()) return
  suspend()
  scene.placeCat(scene.x + direction * 24, 0)
  syncActivity()
}

function liftCatWithKeyboard() {
  if (!scene || !active()) return
  suspend()
  scene.pose('held')
  scene.setCatLift(7)
  settleCat()
}

function focusDirectControl(event: FocusEvent | KeyboardEvent) {
  const element = event.currentTarget
  if (!(element instanceof HTMLElement) || !element.matches(':focus-visible') || keyboardFocus === element) return
  keyboardFocus = element
  // Do not let autonomous motion move a keyboard target or hide the
  // focused yarn in an embedded pose. An explicit interaction still runs.
  if (!active() || !scene || interaction.value || feedHold || ballGesture || catGesture) return
  const rest = restingPosture()
  suspend()
  if (rest && !reduced?.matches) scene.pose(rest)
}

function blurDirectControl(event: FocusEvent) {
  if (keyboardFocus !== event.currentTarget) return
  const rest = restingPosture()
  keyboardFocus = undefined
  // Tab can move straight from one direct target to the other. Let that
  // focus event settle before restarting autonomous play.
  queueMicrotask(() => {
    if (scene && !keyboardFocus) syncActivity(rest)
  })
}

function clearAttentionTimer() {
  if (attentionTimer !== undefined) window.clearTimeout(attentionTimer)
  attentionTimer = undefined
}

function leaveAttention() {
  pointerNear = undefined
  clearAttentionTimer()
  attentionRelease?.abort()
}

function checkAttention() {
  attentionTimer = undefined
  if (!pointerNear || !active() || !scene || !stage.value || reduced?.matches || keyboardFocus || interaction.value || feedHold || ballGesture || catGesture) return
  const bounds = stage.value.getBoundingClientRect()
  const x = pointerNear.x - bounds.left
  const y = pointerNear.y - bounds.top
  const target = y >= 0 && y <= bounds.height && x >= 0 && x <= bounds.width
    ? chooseCatAttention(x, scene.x, Math.min(96, scene.width)) : undefined
  if (attentionRelease) {
    if (target !== attentionTarget) attentionRelease.abort()
    return
  }
  if (target === undefined || target === scene.direction || stage.value.dataset.pose !== 'idle'
    || performance.now() < attentionCooldown || (target === 'front' && !turnReady.value)) return
  const motion = scene
  suspend()
  const owner = new AbortController()
  const release = new AbortController()
  life = owner
  attentionRelease = release
  attentionTarget = target
  // Don't interrupt every idle cycle when the pointer hovers over the cat.
  attentionCooldown = performance.now() + 3200
  finishOwned(owner, watch(motion, target, release.signal, owner.signal))
}

function watchPointer(event: PointerEvent) {
  if (event.pointerType !== 'mouse' || event.buttons || !active() || reduced?.matches || keyboardFocus || interaction.value || feedHold || ballGesture || catGesture) return
  pointerNear = { x: event.clientX, y: event.clientY }
  // One local dwell timer; the event only stores coordinates, no layout read.
  if (attentionTimer === undefined) attentionTimer = window.setTimeout(checkAttention, 180)
}

function cancelPointerInteractions() {
  leaveAttention()
  cancelCat()
  cancelFeed()
  cancelBall()
}

function clickAction(action: CatInteraction, event: MouseEvent) {
  // Pointer feeding starts on press. Keyboard activation still uses click.
  if (action !== 'feed' || event.detail === 0) runInteraction(action)
}

function suspend() {
  life?.abort()
  life = undefined
  interaction.value = null
  leaveAttention()
  attentionRelease = undefined
  attentionTarget = undefined
  releaseFeed()
  clearBallGesture()
  clearCatGesture()
  return scene?.reset() ?? 0
}

function active() {
  return visible && !document.hidden && scene && scene.width > 0
}

function syncActivity(initialRest?: PetRestPose) {
  if (!active()) {
    suspend()
    return
  }
  if (reduced?.matches) return
  // The static atlas and meal art work without the larger motion strips.
  // Mount those strips only once, when this visible cat can actually move.
  motionAssets.value = true
  if (keyboardFocus) {
    if (!life && initialRest) scene?.pose(initialRest)
    return
  }
  if (!life && !ballGesture && !catGesture && scene && scene.width >= 96) start(scene, null, 0, 0, initialRest)
}

function start(motion: CatMotion, action: CatInteraction | null, drop = 0, catDrop = 0, rest?: PetRestPose) {
  const owner = new AbortController()
  life = owner
  interaction.value = action
  const stationary = reduced?.matches === true || motion.limit < 20
  const perform = () => action ? interact(motion, action, stationary, owner.signal, feedHold?.controller.signal, rest) : live(motion, owner.signal, rest)
  const landing = !stationary && drop < -.5 ? motion.drop(drop, owner.signal) : undefined
  // A new ball interaction must wait for the old toss to land. Petting and
  // feeding can respond immediately because they do not animate the ball.
  const catLanding = !stationary && catDrop > .5 ? motion.landCat(catDrop, owner.signal) : undefined
  const before = [catLanding, action === 'tease' ? landing : undefined].filter(Boolean)
  const task = before.length ? Promise.all(before).then(perform) : perform()
  finishOwned(owner, Promise.all([task, landing]), action === 'pet' ? rest : undefined)
}

function finishOwned(owner: AbortController, task: Promise<unknown>, rest?: PetRestPose) {
  void task.catch(error => {
    if (!owner.signal.aborted) console.warn('Home cat animation interrupted', error)
  }).finally(() => {
    if (life !== owner) return
    suspend()
    syncActivity(rest)
  })
}

function runInteraction(action: CatInteraction) {
  if (!active() || !scene) return
  if (interaction.value === action) {
    if (action === 'tease') {
      suspend()
      syncActivity()
    }
    return
  }
  const rest = action === 'pet' ? restingPosture() : undefined
  const drop = suspend()
  start(scene, action, drop, 0, rest)
}

function onVisibilityChange() {
  syncActivity()
}

function onMotionPreferenceChange() {
  suspend()
  syncActivity()
}

onMounted(() => {
  if (!stage.value || !cat.value || !catArt.value || !yarn.value || !yarnArt.value || !bowl.value) return
  const element = stage.value
  scene = createCatMotion({ stage: element, cat: cat.value, catArt: catArt.value, yarn: yarn.value, yarnArt: yarnArt.value, bowl: bowl.value }, onPoseChanged)
  reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  resize = new ResizeObserver(() => {
    if (!scene || scene.width === element.clientWidth) return
    suspend()
    scene.resize()
    syncActivity()
  })
  resize.observe(element)
  intersection = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting === true
    syncActivity()
  })
  intersection.observe(element)
  reduced.addEventListener('change', onMotionPreferenceChange)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('blur', cancelPointerInteractions)
})

onBeforeUnmount(() => {
  resize?.disconnect()
  intersection?.disconnect()
  reduced?.removeEventListener('change', onMotionPreferenceChange)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('blur', cancelPointerInteractions)
  keyboardFocus = undefined
  suspend()
  pendingArt.clear()
  scene = undefined
})
</script>

<template>
  <div class="cat-header" @pointermove="watchPointer" @pointerleave="leaveAttention">
    <div ref="stage" class="home-cat" :class="{ 'feed-ready': feedReady }"
      :style="{ '--cat-meal': mealDuration + 'ms', '--cat-turn': turnDuration + 'ms', '--cat-pet': petReactionDuration + 'ms' }"
      data-pose="static" data-facing="right">
      <div ref="cat" class="cat-track">
        <div class="cat-ground" aria-hidden="true" />
        <div ref="catArt" class="cat-lift">
          <div class="cat-drawing" :class="{ 'rest-ready': restReady, 'walk-ready': walkReady, 'run-ready': runReady, 'sprint-ready': sprintReady, 'turn-ready': turnReady }" aria-hidden="true">
            <div class="cat-sprite"><i class="cat-eyes" /></div>
            <div class="cat-detail" />
            <template v-if="motionAssets">
              <div class="cat-rest">
                <img :src="restUrl" alt="" draggable="false" @load="onArtLoaded('rest')" />
              </div>
              <div class="cat-walk">
                <img :src="walkUrl" alt="" draggable="false" @load="onArtLoaded('walk')" />
              </div>
              <img class="cat-carried-yarn" :src="yarnUrl" alt="" draggable="false"
                :style="{ left: carryAnchor.x + 'px', top: carryAnchor.y + 'px' }" />
              <div class="cat-run">
                <img :src="runUrl" alt="" draggable="false" @load="onArtLoaded('run')" />
              </div>
              <div class="cat-sprint">
                <img :src="sprintUrl" alt="" draggable="false" @load="onArtLoaded('sprint')" />
              </div>
              <div class="cat-turn-frames">
                <img :src="turnUrl" alt="" draggable="false" @load="onArtLoaded('turn')" />
              </div>
            </template>
            <div class="cat-feed">
              <img :src="feedUrl" alt="" draggable="false" @load="onArtLoaded('feed')" />
            </div>
          </div>
          <button type="button" class="cat-hit" :class="{ 'is-dragging': catDragging }" :aria-label="t('home.cat_pet_direct')"
            :aria-description="t('home.cat_drag_hint')" :title="t('home.cat_drag_hint')"
            @focus="focusDirectControl" @blur="blurDirectControl" @keydown="focusDirectControl"
            @pointerdown="pressCat" @pointermove="moveCat" @pointerup="endCat" @pointercancel="cancelCatPointer"
            @lostpointercapture="cancelCatPointer" @click="clickCat" @contextmenu.prevent
            @keydown.left.prevent="nudgeCat(-1)" @keydown.right.prevent="nudgeCat(1)" @keydown.up.prevent="liftCatWithKeyboard" />
        </div>
      </div>
      <div ref="yarn" class="cat-ball-track">
        <div class="cat-ball-ground" aria-hidden="true" />
        <div ref="yarnArt" class="cat-ball-lift">
          <img class="cat-ball" :src="yarnUrl" width="13" height="13" alt="" draggable="false" />
          <button type="button" class="cat-ball-hit" :class="{ 'is-dragging': ballDragging }" :aria-label="t('home.cat_ball_direct')"
            @focus="focusDirectControl" @blur="blurDirectControl" @keydown="focusDirectControl"
            @pointerdown="pressBall" @pointermove="moveBall" @pointerup="endBall" @pointercancel="cancelBallPointer"
            @lostpointercapture="cancelBallPointer" @click="clickBall" @contextmenu.prevent
            @keydown.left.prevent="nudgeBall(-1)" @keydown.right.prevent="nudgeBall(1)"
            @keydown.up.prevent="nudgeBallHeight(1)" @keydown.down.prevent="nudgeBallHeight(-1)" />
        </div>
      </div>
      <div ref="bowl" class="cat-bowl-track" aria-hidden="true">
        <img class="cat-kibble" :src="bowlUrl" alt="" draggable="false" />
        <img class="cat-fish" :src="fishBowlUrl" alt="" draggable="false" />
      </div>
    </div>
  </div>
  <Teleport defer to="#home-cat-nav-controls">
    <div ref="controls" class="cat-controls" role="group" :aria-label="t('home.cat_controls')">
      <NPopover
        trigger="manual"
        placement="bottom-end"
        :show="expanded"
        :animated="false"
        :show-arrow="false"
        :style="{ padding: '4px', opacity: feedDragging ? 0 : 1 }"
        @clickoutside="onPopoverOutside"
        @update:show="value => { if (!value) closeControls() }"
      >
        <template #trigger>
          <NButton class="nav-cat-action" text size="small" native-focus-behavior :aria-label="t('home.cat_toggle')"
            :title="expanded ? undefined : t('home.cat_toggle')"
            :aria-expanded="expanded" aria-controls="home-cat-actions" @click="toggleControls">
            <NIcon :component="Paw" :size="18" aria-hidden="true" />
          </NButton>
        </template>
        <div id="home-cat-actions" ref="actionButtons" class="cat-actions" role="group" :aria-label="t('home.cat_toggle')">
          <NButton v-for="(icon, action) in actions" :key="action" :class="{ 'cat-feed-action': action === 'feed' }"
            size="small" quaternary :bordered="false" native-focus-behavior
            :aria-label="t(`home.cat_${action}`)"
            :aria-pressed="action === 'tease' ? interaction === 'tease' : undefined"
            :data-active="interaction === action" @click="clickAction(action, $event)"
            @pointerdown="action === 'feed' && pressFeed($event)"
            @pointermove="action === 'feed' && moveFeed($event)"
            @pointerup="endFeed" @pointercancel="cancelFeedPointer" @lostpointercapture="cancelFeedPointer">
            <template #icon><NIcon :component="icon" :size="18" aria-hidden="true" /></template>
            {{ t(`home.cat_${action}`) }}
          </NButton>
        </div>
      </NPopover>
    </div>
  </Teleport>
</template>

<style scoped>
.cat-header { display: flex; align-items: center; width: 100%; min-width: 0; }
/* Keep the action trigger in the navbar; the popover is independent of its layout. */
.cat-controls { display: flex; align-items: center; }
.cat-actions { display: grid; gap: 2px; min-width: 112px; }
.cat-actions button { justify-content: flex-start; }
/* Feeding is a captured drag, like the cat and yarn. Let ordinary touch
   scrolling remain available outside that gesture target. */
.cat-actions .cat-feed-action { touch-action: none; }
.cat-actions button[data-active='true'] { color: var(--text-h); }
.cat-controls button:focus-visible, .cat-actions button:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.home-cat { position: relative; flex: 1 1 0; min-width: 0; height: 48px; pointer-events: none; }
.cat-track, .cat-ball-track { position: absolute; inset: auto auto 0 0; }
.cat-track { width: min(96px, 100%); height: 48px; }
.cat-lift { position: absolute; inset: 0; pointer-events: none; }
.cat-hit, .cat-ball-hit { position: absolute; border: 0; background: transparent; padding: 0; pointer-events: auto; border-radius: 4px; }
.cat-hit { inset: 3px 16% 0; cursor: grab; touch-action: none; user-select: none; }
.cat-hit.is-dragging { cursor: grabbing; }
.home-cat[data-pose='held'] .cat-track { z-index: 2; }
.home-cat[data-pose='held'] .cat-hit { top: 12px; }
.home-cat[data-pose='held'] .cat-ground { width: 32%; opacity: .12; }
.cat-ball-hit { inset: -4px; cursor: grab; touch-action: none; user-select: none; }
.cat-ball-hit.is-dragging { cursor: grabbing; }
.cat-hit:focus-visible, .cat-ball-hit:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.cat-drawing { position: absolute; bottom: 0; left: 50%; translate: -50%; width: 96px; height: 48px; transform-origin: bottom center; scale: var(--cat-scale, 1); }
.home-cat[data-facing='left'] .cat-drawing { transform: scaleX(-1); }

/* Keep a subtle contact shadow and brief interaction feedback. Running
   itself is intentionally unadorned. */
.cat-ground {
  position: absolute;
  bottom: calc(.1px * var(--cat-scale, 1));
  left: 50%;
  translate: -50%;
  width: 37.5%;
  height: calc(2.6px * var(--cat-scale, 1));
  border-radius: 50%;
  background: #292623;
  opacity: .16;
  pointer-events: none;
}
:global([data-theme='dark'] .cat-ground) { background: #080808; opacity: .55; }
/* Begging artwork faces left in the atlas. Mirror it only when the
   suspended bowl is on the right; the logical facing still guides travel. */
.home-cat[data-pose='begging'][data-facing='right'] .cat-drawing { transform: scaleX(-1); }
.home-cat[data-pose='begging'][data-facing='left'] .cat-drawing { transform: none; }
.cat-sprite, .cat-detail, .home-cat[data-pose='petting'] .cat-drawing::after {
  position: absolute;
  inset: 0;
  background: url('./cat-assets/poses.webp') var(--cat-frame, 0 0) / 384px auto no-repeat;
}
.cat-detail, .cat-eyes { display: none; }
.cat-eyes { opacity: 0; }
:global([data-theme='dark'] .home-cat) { --cat-outline: drop-shadow(.35px .4px 0 #727377) drop-shadow(-.4px -.4px 0 #6e6f72); }
.home-cat[data-pose='static'] .cat-sprite,
.home-cat:not([data-pose='static']) .cat-drawing { filter: var(--cat-outline, none); }
.cat-ball-track { width: min(13px, 100%); }
/* The shadow belongs to the floor track, not to the lifted ball. */
.cat-ball-ground { position: absolute; left: 15%; right: 15%; bottom: 0; height: 1.6px; border-radius: 50%; background: #292623; opacity: .16; pointer-events: none; }
:global([data-theme='dark'] .cat-ball-ground) { background: #080808; opacity: .55; }
.cat-ball-lift { position: relative; }
.cat-ball { display: block; width: 100%; height: auto; }
.cat-bowl-track { position: absolute; bottom: 0; left: 0; width: min(22px, 25%); visibility: hidden; }
.cat-bowl-track img { display: block; width: 100%; height: auto; }
.home-cat[data-bowl='true'] .cat-bowl-track { visibility: visible; }
.home-cat[data-facing='left'] .cat-bowl-track img { transform: scaleX(-1); }
.home-cat[data-pose='satisfied'] .cat-bowl-track { animation: cat-clear-dish .24s ease-in .22s both; }
@keyframes cat-clear-dish { to { opacity: 0; } }
.cat-bowl-track .cat-fish { display: none; }
.home-cat[data-food='fish'] .cat-bowl-track .cat-kibble { display: none; }
.home-cat[data-food='fish'] .cat-bowl-track .cat-fish { display: block; }
.home-cat:is([data-pose='eating'], [data-pose='satisfied']) .cat-track { z-index: 1; }
.home-cat[data-embedded-yarn='true'] .cat-ball-track { visibility: hidden; }

/* Keep the original gait until the strip loads. Align its paws with the atlas ground. */
.cat-walk { display: none; position: absolute; inset: 5px auto 0 22px; width: 53px; overflow: hidden; }
.home-cat:is([data-pose='walk'], [data-pose='yarn-carry']) .walk-ready :is(.cat-sprite, .cat-detail) { display: none; }
.home-cat:is([data-pose='walk'], [data-pose='yarn-carry']) .walk-ready .cat-walk { display: block; }
.cat-walk img {
  display: block;
  width: auto;
  max-width: none;
  height: 48px;
  /* Eight frames per stride, including the motion-interpolated midpoints.
     Keep the original duration and play the opening blink just once. */
  animation: cat-walk-start calc(2 * var(--cat-period)) steps(16) var(--cat-walk-intro-count, 1),
    cat-walk-loop calc(4 * var(--cat-period)) steps(32) var(--cat-walk-loop-delay, 0ms) var(--cat-walk-loop-count, 0);
  /* Without forwards fill the finished strip returns to its planted first
     frame, even if the JS pose handoff is delayed. */
}
@keyframes cat-walk-start { from { transform: translateX(0); } to { transform: translateX(calc(-100% / 3)); } }
@keyframes cat-walk-loop { from { transform: translateX(calc(-100% / 3)); } to { transform: translateX(-100%); } }

/* Reuse the full four-paw steady gait while carrying. The independent
   toy is hidden by embeddedYarn; this single mouth-anchored drawing
   matches the exact world-space release pivot from the original atlas. */
.cat-carried-yarn { display: none; position: absolute; width: 13px; height: 13px; transform: translate(-50%, -50%); pointer-events: none; }
.home-cat[data-pose='yarn-carry'] .walk-ready .cat-carried-yarn { display: block; }
.home-cat[data-pose='yarn-carry'] .walk-ready .cat-walk img {
  animation: cat-walk-loop calc(4 * var(--cat-period)) steps(32) calc(var(--cat-strides, 1) / 4);
}


.cat-run, .cat-sprint { display: none; position: absolute; inset: 0; overflow: hidden; }
.home-cat[data-pose='run'] .run-ready :is(.cat-sprite, .cat-detail) { display: none; }
.home-cat[data-pose='run'] .run-ready .cat-run { display: block; }
.home-cat[data-pose='sprint'] .sprint-ready :is(.cat-sprite, .cat-detail) { display: none; }
.home-cat[data-pose='sprint'] .sprint-ready .cat-sprint { display: block; }
.cat-run img, .cat-sprint img {
  display: block;
  width: auto;
  max-width: none;
  height: 48px;
  animation: cat-run-loop var(--cat-period) steps(32) var(--cat-strides, 1);
}
@keyframes cat-run-loop { from { transform: translateX(0); } to { transform: translateX(-100%); } }

/* A turn now passes through standing three-quarter and front poses. The
   strip carries its own facing, so the logical midpoint flip is invisible.
   Hold the exact destination idle sprite if the choreography finishes late. */
.cat-turn-frames { display: none; position: absolute; inset: 0; overflow: hidden; }
.home-cat[data-pose='turn'] .turn-ready :is(.cat-sprite, .cat-detail) { display: none; }
.home-cat[data-pose='turn'] .turn-ready .cat-turn-frames { display: block; }
.home-cat[data-pose='turn'][data-turn-from='right'] .turn-ready { transform: none; }
.home-cat[data-pose='turn'][data-turn-from='left'] .turn-ready { transform: scaleX(-1); }
.cat-turn-frames img { display: block; width: auto; max-width: none; height: 48px; animation: cat-turn-strip var(--cat-turn) steps(4) both; }
@keyframes cat-turn-strip { from { transform: translateX(0); } to { transform: translateX(calc(96px - 100%)); } }

/* A nearby pointer can call the cat's attention to the viewer without
   moving the actor. Reuse the exact first half of the approved turn art,
   then reverse it to resume the original direction. */
.home-cat:is([data-pose='watch'], [data-pose='watch-return']) .turn-ready :is(.cat-sprite, .cat-detail) { display: none; }
.home-cat:is([data-pose='watch'], [data-pose='watch-return']) .turn-ready .cat-turn-frames { display: block; }
.home-cat:is([data-pose='watch'], [data-pose='watch-return']) .cat-turn-frames img {
  animation: cat-watch-front calc(var(--cat-turn) / 2) steps(2) both;
}
.home-cat[data-pose='watch-return'] .cat-turn-frames img { animation-name: cat-watch-back; }
@keyframes cat-watch-front { from { transform: translateX(0); } to { transform: translateX(-192px); } }
@keyframes cat-watch-back { from { transform: translateX(-192px); } to { transform: translateX(0); } }

.cat-feed { display: none; position: absolute; inset: 0; overflow: hidden; }
.home-cat.feed-ready:is([data-pose='eating'], [data-pose='satisfied']) :is(.cat-sprite, .cat-detail) { display: none; }
.home-cat.feed-ready:is([data-pose='eating'], [data-pose='satisfied']) .cat-feed { display: block; }
.cat-feed img {
  display: block;
  width: auto;
  max-width: none;
  height: 48px;
  /* Reduced motion shows a single contact frame. */
  transform: translateX(-192px);
}
.home-cat[data-pose='eating'] .cat-feed img { animation: cat-lap var(--cat-meal) both; }
.home-cat[data-pose='satisfied'] .cat-feed img { transform: translateX(calc(96px - 100%)); }
@keyframes cat-lap {
  /* Three quick laps, then lift the head and lick the muzzle more slowly. */
  0% { transform: translateX(0); animation-timing-function: steps(9); }
  59% { transform: translateX(-864px); animation-timing-function: steps(3); }
  93%, 100% { transform: translateX(calc(96px - 100%)); }
}

/* The resting atlas contains four full-body, grounded loops instead of
   disjoint clips across the tail and head. Only the active row animates. */
.cat-rest { display: none; position: absolute; inset: 0; overflow: hidden; }
.cat-rest img { position: absolute; left: 0; top: 0; display: block; width: auto; max-width: none; height: 192px; }
.home-cat[data-pose='sit'] .cat-rest img { top: -48px; --cat-rest-period: 4.2s; }
.home-cat[data-pose='nap'] .cat-rest img { top: -96px; --cat-rest-period: 4.8s; }
.home-cat[data-pose='sleep'] .cat-rest img { top: -144px; --cat-rest-period: 4.8s; }
@media (prefers-reduced-motion: no-preference) {
  .home-cat:is([data-pose='idle'], [data-pose='sit'], [data-pose='nap'], [data-pose='sleep']) .rest-ready :is(.cat-sprite, .cat-detail) { display: none; }
  .home-cat:is([data-pose='idle'], [data-pose='sit'], [data-pose='nap'], [data-pose='sleep']) .rest-ready .cat-rest { display: block; }
  .home-cat:is([data-pose='idle'], [data-pose='sit'], [data-pose='nap'], [data-pose='sleep']) .rest-ready .cat-rest img {
    animation: cat-rest-loop var(--cat-rest-period, 3.6s) steps(48) infinite;
  }
}
@keyframes cat-rest-loop { from { transform: translateX(0); } to { transform: translateX(-100%); } }

/* Fallback until the full-body resting atlas loads. */
.home-cat[data-pose='idle'] .cat-sprite {
  clip-path: polygon(36px 0, 100% 0, 100% 100%, 0 100%, 0 26px, 36px 26px);
  transform-origin: center bottom;
  animation: cat-breathe 3.9s ease-in-out infinite;
}
.home-cat[data-pose='idle'] .cat-detail {
  display: block;
  clip-path: polygon(0 0, 36px 0, 36px 28px, 0 26px);
  transform-origin: 34px 26px;
  animation: cat-tail 5.7s ease-in-out infinite;
}
.home-cat[data-pose='idle'] .cat-eyes { display: block; animation: cat-blink 7.3s steps(1) infinite; }
.cat-eyes::before, .cat-eyes::after {
  content: '';
  position: absolute;
  left: 50px;
  top: 18px;
  width: 7.5px;
  height: 7.5px;
  border-radius: 50%;
  background: linear-gradient(#141414 47%, transparent 48%),
    radial-gradient(ellipse 2.4px 1.5px at 50% 43%, #141414 57%, #938986 74% 99%, #141414 114%);
}
.cat-eyes::after { left: 59px; width: 6.5px; }

/* Alternate support and recovery, with opposite timing at the hind paws. */
.home-cat:is([data-pose='walk'], [data-pose='run'], [data-pose='sprint'], [data-pose='yarn-carry']) {
  --cat-rise: -.45px;
  --cat-push: 6deg;
}
.home-cat:is([data-pose='run'], [data-pose='sprint']) { --cat-rise: -2.2px; --cat-push: 9deg; }
.home-cat:is([data-pose='walk'], [data-pose='run'], [data-pose='sprint'], [data-pose='yarn-carry']) .cat-sprite {
  clip-path: polygon(0 0, 100% 0, 100% 100%, 44px 100%, 44px 34px, 0 34px);
  animation: cat-step var(--cat-period) steps(1) var(--cat-strides, 1), cat-stride var(--cat-period) ease-in-out var(--cat-strides, 1);
}
.home-cat:is([data-pose='walk'], [data-pose='run'], [data-pose='sprint'], [data-pose='yarn-carry']) .cat-detail {
  display: block;
  clip-path: polygon(0 34px, 47px 32px, 47px 48px, 0 48px);
  transform-origin: 39px 34px;
  animation: cat-step var(--cat-period) steps(1) var(--cat-strides, 1) reverse, cat-push var(--cat-period) ease-in-out var(--cat-strides, 1);
}
/* Fallback for a carrying cat before the complete walk strip has loaded. */
.home-cat[data-pose='yarn-carry'] .cat-sprite { animation: none; }
.home-cat[data-pose='yarn-carry'] .cat-detail { animation: cat-push var(--cat-period, .45s) ease-in-out var(--cat-strides, 1); }
.home-cat[data-pose='turn'] .cat-sprite { transform-origin: center bottom; animation: cat-turn var(--cat-turn) ease-in-out; }
.home-cat[data-pose='turn'] .cat-eyes { display: block; animation: cat-turn-blink var(--cat-turn) steps(1); }
.home-cat[data-pose='yarn-roll'] .cat-sprite { transform-origin: var(--cat-pivot); animation: cat-rock .72s ease-in-out 2; }
.home-cat[data-pose='sleep'] .cat-sprite { transform-origin: var(--cat-pivot); animation: cat-breathe 4.8s ease-in-out infinite; }
.home-cat[data-pose='belly-up'] .cat-sprite { transform-origin: center bottom; animation: cat-breathe 4.8s ease-in-out infinite; }
.home-cat[data-pose='begging'] .cat-sprite { transform-origin: center bottom; animation: cat-breathe 2.8s ease-in-out infinite; }
.home-cat[data-pose='groom'] .cat-sprite { transform-origin: center bottom; animation: cat-groom 1.9s ease-in-out infinite; }
.home-cat[data-pose='yawn'] .cat-sprite { transform-origin: center bottom; animation: cat-yawn .88s ease-in-out; }
.home-cat[data-pose='eating'] .cat-sprite {
  clip-path: polygon(0 0, 49px 0, 49px 39px, 100% 39px, 100% 100%, 0 100%);
}
.home-cat[data-pose='eating'] .cat-detail,
.home-cat[data-pose='petting'] .cat-detail {
  display: block;
  clip-path: polygon(47px 0, 100% 0, 100% 41px, 47px 41px);
  transform-origin: 49px 34px;
  animation: cat-nod .38s ease-in-out 3;
}
.home-cat[data-pose='petting'] .cat-detail { animation: cat-nuzzle var(--cat-pet) ease-in-out both; }
.home-cat[data-pose='petting'] .cat-sprite {
  clip-path: polygon(45px 0, 49px 0, 49px 39px, 100% 39px, 100% 100%, 0 100%, 0 16px, 45px 16px);
}
.home-cat[data-pose='petting'] .cat-drawing::after {
  content: '';
  clip-path: polygon(0 0, 45px 0, 45px 18px, 0 18px);
  transform-origin: 36px 17px;
  animation: cat-tail var(--cat-pet) ease-in-out;
}

/* A pet is an affectionate slow blink and gentle lean, not a jump.
   The idle row already contains matching grounded, half-closed-eye poses.
   Hold the closed exposure and reopen gradually without changing the
   actor or shadow position. No extra strip or reaction decoration. */
@media (prefers-reduced-motion: no-preference) {
  .home-cat[data-pose='petting'] .rest-ready :is(.cat-sprite, .cat-detail),
  .home-cat[data-pose='petting'] .rest-ready::after { display: none; }
  .home-cat[data-pose='petting'] .rest-ready .cat-rest {
    display: block;
    transform-origin: center bottom;
    animation: cat-pet-lean var(--cat-pet) ease-in-out both;
  }
  .home-cat[data-pose='petting'] .rest-ready .cat-rest img {
    animation: cat-pet-blink var(--cat-pet) both;
  }
}
.home-cat[data-pose='petting'][data-pet-rest='sit'] .cat-rest img { top: -48px; }
.home-cat[data-pose='petting'][data-pet-rest='nap'] .cat-rest img { top: -96px; }
.home-cat[data-pose='petting'][data-pet-rest='nap'] .rest-ready .cat-rest { animation-name: cat-pet-calm; }
.home-cat[data-pose='petting'][data-pet-rest] .cat-sprite {
  clip-path: none;
  transform-origin: center bottom;
  animation: cat-pet-calm var(--cat-pet) ease-in-out both;
}
.home-cat[data-pose='petting'][data-pet-rest] .cat-detail,
.home-cat[data-pose='petting'][data-pet-rest] .cat-drawing::after { display: none; }
@keyframes cat-pet-calm {
  0%, 100% { transform: none; }
  38%, 65% { transform: scaleY(.98); }
}
@keyframes cat-pet-blink {
  0% { transform: translateX(-2496px); animation-timing-function: steps(4); }
  35% { transform: translateX(-2880px); animation-timing-function: step-end; }
  65% { transform: translateX(-2880px); animation-timing-function: steps(3); }
  100% { transform: translateX(-3168px); }
}
@keyframes cat-pet-lean {
  0%, 100% { transform: none; }
  38%, 65% { transform: skewX(-2deg) scaleY(.972); }
}

.home-cat[data-pose='pounce'] .cat-sprite { animation: cat-pounce .44s ease-out; }
@keyframes cat-step { 0%, 100% { background-position: var(--cat-frame); } 50% { background-position: var(--cat-step); } }
@keyframes cat-stride { 25%, 75% { transform: translateY(var(--cat-rise)); } 50% { transform: none; } }
@keyframes cat-push {
  25% { transform: translateY(var(--cat-rise)) rotate(var(--cat-push)); }
  75% { transform: translateY(var(--cat-rise)) rotate(calc(-.7 * var(--cat-push))); }
}
/* Keep the pivot centered when the drawing flips halfway through a turn. */
@keyframes cat-turn { 44%, 56% { transform: scale(.9, .94); } }
@keyframes cat-groom { 18%, 48% { transform: rotate(2deg) scaleY(.965); } 32%, 68% { transform: none; } }
@keyframes cat-yawn { 38%, 62% { transform: rotate(-2deg) scaleY(1.035); } }
@keyframes cat-turn-blink { 0%, 82% { opacity: 0; } 20% { opacity: 1; } }
@keyframes cat-breathe { 50% { transform: scaleY(.981); } }
@keyframes cat-tail { 22%, 78% { transform: rotate(8deg); } 36% { transform: rotate(-9deg); } 56% { transform: none; } }
@keyframes cat-blink { 0%, 42%, 91% { opacity: 0; } 40%, 89% { opacity: 1; } }
@keyframes cat-rock { 50% { transform: rotate(-2deg); } }
@keyframes cat-nod { 45% { transform: rotate(5deg); } }
@keyframes cat-nuzzle { 48% { transform: rotate(-8deg); } 80% { transform: rotate(2deg); } }
@keyframes cat-pounce { 42% { transform: translateY(-8px); } }
@media (prefers-reduced-motion: reduce) {
  .home-cat *, .home-cat *::before, .home-cat *::after { animation: none !important; }
}
</style>
