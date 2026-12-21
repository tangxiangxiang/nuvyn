<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NIcon, NTooltip } from 'naive-ui'
import { Fish, HandStop, Wand } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import frames from './cat-assets/frames.json'
import yarnUrl from './cat-assets/yarn.webp'
import {
  chooseCatAction, chooseCatTarget, chooseYarnAction, clampCatPosition, planCatProp, planYarnPose, randomBetween,
  type CatAction, type CatDirection, type CatInteraction, type CatPose,
} from './homeCatBehavior'

const stage = ref<HTMLElement | null>(null)
const cat = ref<HTMLElement | null>(null)
const yarn = ref<HTMLElement | null>(null)
const yarnArt = ref<HTMLElement | null>(null)
const prop = ref<HTMLElement | null>(null)
const { t } = useI18n()
const actions = { pet: HandStop, feed: Fish, tease: Wand } as const
const interaction = ref<CatInteraction | null>(null)

let life: AbortController | undefined
let resize: ResizeObserver | undefined
let intersection: IntersectionObserver | undefined
let reduced: MediaQueryList | undefined
let visible = false
let width = 0
let direction: CatDirection = 1
const motions = new Map<HTMLElement, Animation>()
let liftedYarn: Animation | undefined
let embeddedYarn: { x: number; y: number } | undefined
type Frame = keyof typeof frames
const visualAliases: Partial<Record<CatPose, Frame>> = {
  static: 'idle', turn: 'idle', play: 'crouch', petting: 'stretch', eating: 'crouch',
  satisfied: 'stretch', teasing: 'crouch', pounce: 'run',
}

function atlasPosition(frame: Frame) {
  return `${-frames[frame].column * 96}px ${-frames[frame].row * 48}px`
}

function setPose(pose: CatPose) {
  if (!stage.value) return
  const frame = visualAliases[pose] ?? pose as Frame
  stage.value.dataset.pose = pose
  stage.value.dataset.sprite = frame
  stage.value.style.setProperty('--cat-frame', atlasPosition(frame))
  const supporting = frame === 'walk' ? 'walk-alt' : frame === 'run' ? 'run-alt' : frame
  stage.value.style.setProperty('--cat-step', atlasPosition(supporting))
}

function offset(element: HTMLElement): number {
  const transform = getComputedStyle(element).transform
  return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m41
}

function cap(element: HTMLElement): number {
  return Math.max(0, width - element.offsetWidth)
}

function setOffset(element: HTMLElement, position: number) {
  element.style.transform = `translateX(${clampCatPosition(position, cap(element))}px)`
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

async function move(element: HTMLElement, to: number, duration: number, signal: AbortSignal, chase = false): Promise<void> {
  if (signal.aborted) return
  const target = clampCatPosition(to, cap(element))
  const from = offset(element)
  if (Math.abs(target - from) < 1) return
  const animation = element.animate([
    { transform: `translateX(${from}px)` },
    { transform: `translateX(${target}px)` },
  ], { duration, easing: chase ? 'cubic-bezier(.31, .71, .38, 1)' : 'cubic-bezier(.28, .22, .67, 1)', fill: 'forwards' })
  motions.set(element, animation)
  try {
    await animation.finished
    if (!signal.aborted) setOffset(element, target)
  } catch {
    // Hiding Home or resizing suspends the native animation.
  } finally {
    if (motions.get(element) === animation) motions.delete(element)
    animation.cancel()
  }
}

async function face(next: CatDirection, signal: AbortSignal) {
  if (direction === next || signal.aborted) return
  setPose('turn')
  await sleep(110, signal)
  if (signal.aborted || !stage.value) return
  direction = next
  stage.value.dataset.facing = direction === -1 ? 'left' : 'right'
  await sleep(110, signal)
}

async function travel(element: HTMLElement, to: number, run: boolean, signal: AbortSignal) {
  const distance = to - offset(element)
  if (Math.abs(distance) < 4 || signal.aborted) return
  await face(distance < 0 ? -1 : 1, signal)
  if (signal.aborted) return
  setPose(run ? 'run' : 'walk')
  await move(element, to, Math.max(330, Math.abs(distance) / (run ? .136 : .048)), signal, run)
}

function liftYarn(from: number, to: number, duration: number) {
  liftedYarn?.cancel()
  const height = (y: number) => `translateY(${y}px)`
  const animation = yarnArt.value?.animate([
    { transform: height(from) }, { transform: height(to) },
  ], { duration, easing: 'ease-in-out', fill: 'forwards' })
  liftedYarn = animation
  return animation
}

function revealYarn(drop: boolean) {
  const anchor = embeddedYarn
  const actor = cat.value
  const ball = yarn.value
  embeddedYarn = undefined
  if (stage.value) delete stage.value.dataset.embeddedYarn
  liftedYarn?.cancel()
  liftedYarn = undefined
  if (!anchor || !actor || !ball) return
  const baked = direction === 1 ? anchor.x : actor.offsetWidth - anchor.x
  setOffset(ball, offset(actor) + baked - ball.offsetWidth / 2)
  const dy = anchor.y - (48 - ball.offsetHeight / 2)
  if (drop && Math.abs(dy) > 2 && !reduced?.matches) liftYarn(dy, 0, 240)
}

/** Move the actor (not the ball) to the pose's baked contact anchor.
 * Only one representation of the yarn is ever painted. */
async function approachYarn(pose: 'sleep' | 'computing' | `yarn-${ReturnType<typeof chooseYarnAction>}`,
  actor: HTMLElement, ball: HTMLElement, signal: AbortSignal) {
  const [x, y] = frames[pose].yarn ?? []
  if (x === undefined || y === undefined) return false
  const plan = planYarnPose(offset(ball) + ball.offsetWidth / 2, offset(actor), actor.offsetWidth, cap(actor), x)
  // Close larger gaps briskly rather than holding a long opaque transition.
  await travel(actor, plan.target, pose === 'yarn-chase' || Math.abs(plan.target - offset(actor)) > 150, signal)
  await face(plan.direction, signal)
  if (signal.aborted || !stage.value) return false
  const landing = clampCatPosition(offset(actor) + plan.anchor - ball.offsetWidth / 2, cap(ball))
  // At stage edges the sprite may not fit around the ball. If necessary,
  // nudge the still-independent ball to the closest reachable contact point.
  await move(ball, landing, 190, signal)
  const lift = y - (48 - ball.offsetHeight / 2)
  if (Math.abs(lift) > 3 && !signal.aborted) {
    liftYarn(0, lift, 260)
    await sleep(260, signal)
  }
  if (signal.aborted || !stage.value) return false
  embeddedYarn = { x, y }
  stage.value.dataset.embeddedYarn = 'true'
  liftedYarn?.cancel()
  liftedYarn = undefined
  setPose(pose)
  return true
}

async function playYarn(actor: HTMLElement, ball: HTMLElement, signal: AbortSignal, forceChase = false) {
  const kind = forceChase ? 'chase' : chooseYarnAction()
  if (kind === 'chase') {
    setPose('crouch')
    await sleep(300, signal)
    if (signal.aborted) return
    const direction = offset(ball) + 45 <= cap(ball) ? 1 : -1
    ball.dataset.rolling = direction > 0 ? 'right' : 'left'
    await move(ball, offset(ball) + direction * 43, 410, signal, true)
    if (signal.aborted) return
    delete ball.dataset.rolling
  }
  if (!(await approachYarn(`yarn-${kind}`, actor, ball, signal)) || signal.aborted) return
  if (kind === 'carry') {
    const target = chooseCatTarget(offset(actor), cap(actor))
    // Keep the existing facing during carry; choosing a point in the same
    // direction avoids swapping the baked ball across the cat's mouth.
    const candidate = direction === 1 ? Math.max(target, offset(actor)) : Math.min(target, offset(actor))
    const shift = candidate === offset(actor)
      ? clampCatPosition(offset(actor) + direction * 72, cap(actor)) : candidate
    await move(actor, shift, 1350, signal)
  } else {
    await sleep(kind === 'tangled' ? 2200 : kind === 'roll' ? 1450 : 650, signal)
  }
  if (signal.aborted) return
  setPose('idle')
  revealYarn(true)
  if (kind === 'tap' || kind === 'chase') {
    const side = offset(ball) + direction * 24 >= 0 && offset(ball) + direction * 24 <= cap(ball) ? direction : -direction
    ball.dataset.rolling = side > 0 ? 'right' : 'left'
    await move(ball, offset(ball) + side * 24, 760, signal, true)
    if (!signal.aborted) delete ball.dataset.rolling
  }
  await sleep(randomBetween(1800, 3900), signal)
}

async function live(signal: AbortSignal) {
  const actor = cat.value
  const ball = yarn.value
  if (!actor || !ball) return
  setPose('idle')
  await sleep(randomBetween(2400, 4800), signal)
  let last: CatAction | undefined
  while (!signal.aborted) {
    const action = chooseCatAction(cap(actor))
    const next = action === last && action !== 'idle' ? 'idle' : action
    last = next
    if (next === 'walk' || next === 'run') {
      const chase = next === 'run' && Math.abs(offset(ball) - offset(actor)) < 130 && Math.random() < .35
      if (chase) await playYarn(actor, ball, signal, true)
      else await travel(actor, chooseCatTarget(offset(actor), cap(actor)), next === 'run', signal)
      if (signal.aborted) return
      setPose('idle')
      await sleep(randomBetween(1700, 3500), signal)
    } else if (next === 'play') {
      await playYarn(actor, ball, signal)
    } else if (next === 'sleep' || next === 'computing') {
      if (!(await approachYarn(next, actor, ball, signal)) || signal.aborted) return
      await sleep(next === 'sleep' ? randomBetween(20_000, 70_000) : randomBetween(3200, 6700), signal)
      if (signal.aborted) return
      setPose(next === 'sleep' ? 'stretch' : 'idle')
      revealYarn(true)
      await sleep(1350, signal)
    } else {
      setPose(next)
      await sleep(next === 'idle' ? randomBetween(3500, 12_000) : randomBetween(1600, 5500), signal)
      if (!signal.aborted && next !== 'idle') {
        setPose('idle')
        await sleep(randomBetween(1700, 3500), signal)
      }
    }
  }
}

function showProp(kind?: 'fish' | 'wand') {
  if (!stage.value) return
  if (kind) stage.value.dataset.prop = kind
  else delete stage.value.dataset.prop
}

async function interactWith(action: CatInteraction, signal: AbortSignal) {
  const actor = cat.value
  const toy = prop.value
  if (!actor || !toy) return
  const stationary = reduced?.matches === true
  const plan = (reach: number) => planCatProp(offset(actor), actor.offsetWidth, toy.offsetWidth,
    cap(actor), cap(toy), reach)
  if (action === 'pet') {
    setPose('petting')
    await sleep(stationary ? 650 : 1350, signal)
    return
  }

  const initial = plan(action === 'feed' ? 106 : 33)
  if (stationary) {
    const adjacent = direction === 1 ? offset(actor) + actor.offsetWidth : offset(actor) - toy.offsetWidth
    setOffset(toy, adjacent)
  } else setOffset(toy, initial.prop)

  if (action === 'feed') {
    showProp('fish')
    if (!stationary) {
      setPose('begging') // a short anticipation pose from the source sheet
      await sleep(260, signal)
      await travel(actor, initial.target, false, signal)
      await face(initial.direction, signal)
    }
    if (signal.aborted) return
    setPose('eating')
    await sleep(stationary ? 450 : 950, signal)
    if (signal.aborted) return
    showProp()
    setPose('satisfied')
    await sleep(stationary ? 300 : 660, signal)
    return
  }

  showProp('wand')
  setPose('teasing')
  await sleep(stationary ? 780 : 470, signal)
  if (stationary) return
  for (let round = 0; round < 3 && !signal.aborted; round++) {
    const next = round === 0 ? initial : plan(68)
    const swing = move(toy, next.prop, 470, signal)
    await sleep(170, signal)
    await face(next.direction, signal)
    if (signal.aborted) return
    setPose('pounce')
    await move(actor, next.target, 400, signal, true)
    await swing
    if (signal.aborted) return
    setPose('teasing')
    await sleep(300, signal)
  }
}

function runInteraction(action: CatInteraction) {
  if (!visible || !width || document.hidden) return
  if (interaction.value === action) {
    if (action === 'tease') { suspend(); syncActivity() }
    return
  }
  // One abortable action owns both CSS poses and native motion, and a stale
  // completion can never clean up a newer interaction.
  suspend()
  const active = new AbortController()
  life = active
  interaction.value = action
  void interactWith(action, active.signal).finally(() => {
    if (life !== active) return
    suspend()
    syncActivity()
  })
}

function suspend() {
  life?.abort()
  life = undefined
  for (const [element, animation] of motions) {
    const position = offset(element)
    animation.cancel()
    setOffset(element, position)
  }
  motions.clear()
  revealYarn(false)
  interaction.value = null
  showProp()
  if (yarn.value) delete yarn.value.dataset.rolling
  setPose('static')
}

function syncActivity() {
  if (reduced?.matches && interaction.value && visible && !document.hidden && width) return
  if (!visible || document.hidden || reduced?.matches || width === 0) {
    suspend()
    if (reduced?.matches && stage.value && cat.value && yarn.value) {
      direction = 1
      stage.value.dataset.facing = 'right'
      setOffset(cat.value, 0)
      setOffset(yarn.value, cat.value.offsetWidth * .79)
    }
  } else if (!life) {
    life = new AbortController()
    void live(life.signal)
  }
}

function onMotionPreferenceChange() {
  suspend()
  syncActivity()
}

onMounted(() => {
  const scene = stage.value
  if (!scene || !cat.value || !yarn.value) return
  reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  width = scene.clientWidth
  setOffset(cat.value, 0)
  setOffset(yarn.value, cat.value.offsetWidth * .79)
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(() => {
      const next = scene.clientWidth
      if (width === next) return
      width = next
      suspend()
      if (cat.value) setOffset(cat.value, offset(cat.value))
      if (yarn.value) setOffset(yarn.value, offset(yarn.value))
      syncActivity()
    })
    resize.observe(scene)
  }
  if (typeof IntersectionObserver !== 'undefined') {
    intersection = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting === true
      syncActivity()
    })
    intersection.observe(scene)
  } else {
    visible = true
  }
  reduced.addEventListener('change', onMotionPreferenceChange)
  document.addEventListener('visibilitychange', syncActivity)
  syncActivity()
})

onBeforeUnmount(() => {
  suspend()
  resize?.disconnect()
  intersection?.disconnect()
  reduced?.removeEventListener('change', onMotionPreferenceChange)
  document.removeEventListener('visibilitychange', syncActivity)
})
</script>

<template>
  <div class="cat-header">
    <div ref="stage" class="home-cat" data-pose="static" data-facing="right" aria-hidden="true">
      <div ref="cat" class="cat-track">
        <div class="cat-drawing"><div class="cat-sprite" /></div>
      </div>
      <div ref="yarn" class="cat-ball-track">
        <div ref="yarnArt" class="cat-ball-lift">
          <img class="cat-ball" :src="yarnUrl" width="18" height="18" alt="" draggable="false" />
        </div>
      </div>
      <div ref="prop" class="cat-prop-track">
        <svg class="cat-fish" viewBox="0 0 26 38" focusable="false">
          <path d="M3 30Q8 25 14 28L21 25 20 31 21 35 14 33Q7 35 3 30Z" />
          <circle cx="8" cy="29.5" r=".8" />
        </svg>
        <svg class="cat-wand" viewBox="0 0 26 38" focusable="false">
          <path d="M24 3L10 15Q7 18 10 22" />
          <path d="M10 22Q1 24 5 31Q12 32 12 24L10 22Z" />
        </svg>
      </div>
    </div>
    <div class="cat-controls" role="group" :aria-label="t('home.cat_controls')">
      <NTooltip v-for="(icon, action) in actions" :key="action" :keep-alive-on-hover="false">
        <template #trigger>
          <NButton text size="small" :aria-label="t(`home.cat_${action}`)"
            :aria-pressed="action === 'tease' ? interaction === 'tease' : undefined"
            :data-active="interaction === action" @click="runInteraction(action)">
            <NIcon :component="icon" :size="17" aria-hidden="true" />
          </NButton>
        </template>
        {{ t(`home.cat_${action}`) }}
      </NTooltip>
    </div>
  </div>
</template>

<style scoped>
.cat-header { display: flex; align-items: center; gap: 12px; width: 100%; min-width: 0; }
.cat-controls { flex: none; display: flex; align-items: center; gap: 7px; color: var(--text); }
.cat-controls button { width: 27px; height: 30px; color: inherit; }
.cat-controls button[data-active='true'] { color: var(--text-h); }
.cat-prop-track { position: absolute; bottom: 0; left: 0; width: min(26px, 100%); height: 38px; pointer-events: none; }
.cat-prop-track svg { display: none; width: 100%; height: 100%; }
.home-cat[data-prop='fish'] .cat-fish, .home-cat[data-prop='wand'] .cat-wand { display: block; }
.cat-fish path { fill: #829b9a; stroke: #6d8586; stroke-width: 1; stroke-linejoin: round; }
.cat-fish circle { fill: #273337; }
.cat-wand path { fill: none; stroke: #9c8385; stroke-width: 1.35; stroke-linecap: round; stroke-linejoin: round; }
.cat-wand path + path { fill: #b4979a; }
.home-cat { position: relative; flex: 1 1 0; min-width: 0; height: 48px; overflow: hidden; pointer-events: none; }
.cat-track, .cat-ball-track { position: absolute; inset: auto auto 0 0; }
.cat-track, .cat-drawing, .cat-sprite { width: 96px; height: 48px; }
.cat-drawing { display: block; transform-origin: center; }
.cat-sprite {
  background-image: url('./cat-assets/poses.webp');
  background-size: 384px 240px;
  background-repeat: no-repeat;
  background-position: var(--cat-frame, 0 0);
}
.home-cat[data-facing='left'] .cat-drawing { transform: scaleX(-1); }
:global([data-theme='dark'] .home-cat .cat-sprite) { filter: drop-shadow(.4px .3px 0 #717275) drop-shadow(-.35px -.2px 0 #656669); }
.cat-ball-track { width: 18px; height: 18px; }
.cat-ball { display: block; width: 18px; height: 18px; }
.home-cat[data-embedded-yarn='true'] .cat-ball-track { visibility: hidden; }
.cat-ball-track[data-rolling] .cat-ball { animation: cat-roll .76s ease-out; }
.cat-ball-track[data-rolling='left'] { --cat-roll-angle: -135deg; }
.home-cat[data-pose='walk'] .cat-sprite { animation: cat-step .42s steps(1, end) infinite; }
.home-cat[data-pose='run'] .cat-sprite { animation: cat-step .24s steps(1, end) infinite; }
.home-cat[data-pose='idle'] .cat-sprite { animation: cat-breathe 4s ease-in-out infinite; }
.home-cat[data-pose='yarn-roll'] .cat-sprite { animation: cat-roll-lean .72s ease-in-out 2; }
.home-cat:is([data-pose='sleep'], [data-pose='writing'], [data-pose='planning'], [data-pose='computing']) .cat-sprite {
  animation: cat-breathe 3.4s ease-in-out infinite;
}
.home-cat[data-pose='peek'] .cat-sprite { animation: cat-peek 1.2s ease-out both; }
.home-cat[data-pose='eating'] .cat-sprite { animation: cat-nod .42s ease-in-out infinite; }
.home-cat[data-pose='petting'] .cat-sprite { animation: cat-nuzzle .65s ease-in-out 2; }
.home-cat[data-pose='pounce'] .cat-sprite { animation: cat-pounce .4s ease-out both; }
@keyframes cat-step {
  0%, 100% { background-position: var(--cat-frame); transform: translateY(0); }
  50% { background-position: var(--cat-step); transform: translateY(-.8px); }
}
@keyframes cat-breathe { 50% { transform: translateY(-.4px); } }
@keyframes cat-roll { to { transform: rotate(var(--cat-roll-angle, 135deg)); } }
@keyframes cat-roll-lean { 50% { transform: rotate(-2deg); } }
@keyframes cat-peek { from { transform: translateY(12px); } to { transform: translateY(0); } }
@keyframes cat-nod { 50% { transform: translate(1px, 1px); } }
@keyframes cat-nuzzle { 50% { transform: translate(2px, .5px); } }
@keyframes cat-pounce { 42% { transform: translateY(-2.5px); } }
@media (prefers-reduced-motion: reduce) {
  .home-cat *, .home-cat *::before, .home-cat *::after { animation: none !important; }
}
</style>
