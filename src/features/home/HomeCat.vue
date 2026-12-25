<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { onKeyStroke } from '@vueuse/core'
import { NButton, NIcon, NPopover } from 'naive-ui'
import { BallFootball, Fish, HandMove, Paw } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import walkUrl from './cat-assets/walk.png'
import runUrl from './cat-assets/run.png'
import feedUrl from './cat-assets/feed.png'
import yarnUrl from './cat-assets/yarn.webp'
import bowlUrl from './cat-assets/bowl.webp'
import fishBowlUrl from './cat-assets/bowl-fish.webp'
import { interact, live, mealDuration } from './homeCatActions'
import { createCatMotion, turnDuration, type CatMotion } from './homeCatMotion'
import type { CatInteraction } from './homeCatBehavior'

const stage = ref<HTMLElement | null>(null)
const cat = ref<HTMLElement | null>(null)
const walkReady = ref(false)
const runReady = ref(false)
const feedReady = ref(false)
const yarn = ref<HTMLElement | null>(null)
const yarnArt = ref<HTMLElement | null>(null)
const bowl = ref<HTMLElement | null>(null)
const { t } = useI18n()
const actions = { pet: HandMove, feed: Fish, tease: BallFootball } as const
const interaction = ref<CatInteraction | null>(null)
const controls = ref<HTMLElement | null>(null)
const actionButtons = ref<HTMLElement | null>(null)
const expanded = ref(false)

async function toggleControls(event: MouseEvent) {
  expanded.value = !expanded.value
  if (expanded.value && event.detail === 0) {
    await nextTick()
    if (expanded.value) actionButtons.value?.querySelector('button')?.focus({ preventScroll: true })
  }
}

function closeControls(restoreFocus = false) {
  releaseFeed()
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
  if (!expanded.value) return
  closeControls(controls.value?.contains(document.activeElement) || actionButtons.value?.contains(document.activeElement))
})

let life: AbortController | undefined
let resize: ResizeObserver | undefined
let intersection: IntersectionObserver | undefined
let reduced: MediaQueryList | undefined
let visible = false
let scene: CatMotion | undefined
let feedHold: { pointerId: number; controller: AbortController } | undefined

function releaseFeed() {
  feedHold?.controller.abort()
  feedHold = undefined
}

function pressFeed(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || !active() || !scene || feedHold) return
  const drop = suspend()
  feedHold = { pointerId: event.pointerId, controller: new AbortController() }
  start(scene, 'feed', drop)
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.setPointerCapture(event.pointerId)
}

function endFeed(event: PointerEvent) {
  if (feedHold?.pointerId === event.pointerId) releaseFeed()
}

function clickAction(action: CatInteraction, event: MouseEvent) {
  // Pointer feeding starts on press. Keyboard activation still uses click.
  if (action !== 'feed' || event.detail === 0) runInteraction(action)
}

function suspend() {
  life?.abort()
  life = undefined
  interaction.value = null
  releaseFeed()
  return scene?.reset() ?? 0
}

function active() {
  return visible && !document.hidden && scene && scene.width > 0
}

function syncActivity() {
  if (!active()) suspend()
  else if (!life && !reduced?.matches && scene && scene.width >= 96) start(scene, null)
}

function start(motion: CatMotion, action: CatInteraction | null, drop = 0) {
  const owner = new AbortController()
  life = owner
  interaction.value = action
  const stationary = reduced?.matches === true || motion.limit < 20
  const task = action ? interact(motion, action, stationary, owner.signal, feedHold?.controller.signal) : live(motion, owner.signal)
  const landing = !stationary && drop < -3 && motion.drop(drop, owner.signal)
  void Promise.all([task, landing]).catch(error => {
    if (!owner.signal.aborted) console.warn('Home cat animation interrupted', error)
  }).finally(() => {
    if (life !== owner) return
    suspend()
    syncActivity()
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
  const drop = suspend()
  start(scene, action, drop)
}

function onMotionPreferenceChange() {
  suspend()
  syncActivity()
}

onMounted(() => {
  if (!stage.value || !cat.value || !yarn.value || !yarnArt.value || !bowl.value) return
  const element = stage.value
  scene = createCatMotion({ stage: element, cat: cat.value, yarn: yarn.value, yarnArt: yarnArt.value, bowl: bowl.value })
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
  document.addEventListener('visibilitychange', syncActivity)
  window.addEventListener('blur', releaseFeed)
})

onBeforeUnmount(() => {
  resize?.disconnect()
  intersection?.disconnect()
  reduced?.removeEventListener('change', onMotionPreferenceChange)
  document.removeEventListener('visibilitychange', syncActivity)
  window.removeEventListener('blur', releaseFeed)
  suspend()
  scene = undefined
})
</script>

<template>
  <div class="cat-header">
    <div ref="stage" class="home-cat" :class="{ 'feed-ready': feedReady }"
      :style="{ '--cat-meal': mealDuration + 'ms', '--cat-turn': turnDuration + 'ms' }"
      data-pose="static" data-facing="right" aria-hidden="true">
      <div ref="cat" class="cat-track">
        <div class="cat-drawing" :class="{ 'walk-ready': walkReady, 'run-ready': runReady }">
          <div class="cat-sprite"><i class="cat-eyes" /></div>
          <div class="cat-detail" />
          <div class="cat-walk">
            <img :src="walkUrl" alt="" draggable="false" @load="walkReady = true" />
          </div>
          <div class="cat-run">
            <img :src="runUrl" alt="" draggable="false" @load="runReady = true" />
          </div>
          <div class="cat-feed">
            <img :src="feedUrl" alt="" draggable="false" @load="feedReady = true" />
          </div>
        </div>
      </div>
      <div ref="yarn" class="cat-ball-track">
        <div ref="yarnArt" class="cat-ball-lift">
          <img class="cat-ball" :src="yarnUrl" width="13" height="13" alt="" draggable="false" />
        </div>
      </div>
      <div ref="bowl" class="cat-bowl-track">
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
        :style="{ padding: '4px' }"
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
          <NButton v-for="(icon, action) in actions" :key="action"
            size="small" quaternary :bordered="false" native-focus-behavior
            :aria-label="t(`home.cat_${action}`)"
            :aria-pressed="action === 'tease' ? interaction === 'tease' : undefined"
            :data-active="interaction === action" @click="clickAction(action, $event)"
            @pointerdown="action === 'feed' && pressFeed($event)"
            @pointerup="endFeed" @pointercancel="endFeed" @lostpointercapture="endFeed">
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
.cat-actions button[data-active='true'] { color: var(--text-h); }
.cat-controls button:focus-visible, .cat-actions button:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.home-cat { position: relative; flex: 1 1 0; min-width: 0; height: 48px; pointer-events: none; }
.cat-track, .cat-ball-track { position: absolute; inset: auto auto 0 0; }
.cat-track { width: min(96px, 100%); height: 48px; }
.cat-drawing { position: absolute; bottom: 0; left: 50%; translate: -50%; width: 96px; height: 48px; transform-origin: bottom center; scale: var(--cat-scale, 1); }
.home-cat[data-facing='left'] .cat-drawing { transform: scaleX(-1); }
/* The begging artwork looks left in the atlas. Keep it looking right,
   independently of the direction used for travel. */
.home-cat[data-pose='begging'] .cat-drawing { transform: scaleX(-1); }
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
.home-cat[data-pose='walk'] .walk-ready :is(.cat-sprite, .cat-detail) { display: none; }
.home-cat[data-pose='walk'] .walk-ready .cat-walk { display: block; }
.cat-walk img {
  display: block;
  width: auto;
  max-width: none;
  height: 48px;
  /* Four frames per stride period. Play the opening blink just once. */
  animation: cat-walk-start calc(2 * var(--cat-period)) steps(8),
    cat-walk-loop calc(4 * var(--cat-period)) steps(16) calc(2 * var(--cat-period)) infinite;
}
@keyframes cat-walk-start { from { transform: translateX(0); } to { transform: translateX(calc(-100% / 3)); } }
@keyframes cat-walk-loop { from { transform: translateX(calc(-100% / 3)); } to { transform: translateX(-100%); } }

.cat-run { display: none; position: absolute; inset: 0; overflow: hidden; }
.home-cat[data-pose='run'] .run-ready :is(.cat-sprite, .cat-detail) { display: none; }
.home-cat[data-pose='run'] .run-ready .cat-run { display: block; }
.cat-run img {
  display: block;
  width: auto;
  max-width: none;
  height: 48px;
  animation: cat-run-loop var(--cat-period) steps(16) infinite;
}
@keyframes cat-run-loop { from { transform: translateX(0); } to { transform: translateX(-100%); } }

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

/* The idle tail and the torso share a small overlap inside the black coat. */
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
.home-cat:is([data-pose='walk'], [data-pose='run'], [data-pose='yarn-carry']) {
  --cat-rise: -.45px;
  --cat-push: 6deg;
}
.home-cat[data-pose='run'] { --cat-rise: -2.2px; --cat-push: 9deg; }
.home-cat:is([data-pose='walk'], [data-pose='run'], [data-pose='yarn-carry']) .cat-sprite {
  clip-path: polygon(0 0, 100% 0, 100% 100%, 44px 100%, 44px 34px, 0 34px);
  animation: cat-step var(--cat-period) steps(1) infinite, cat-stride var(--cat-period) ease-in-out infinite;
}
.home-cat:is([data-pose='walk'], [data-pose='run'], [data-pose='yarn-carry']) .cat-detail {
  display: block;
  clip-path: polygon(0 34px, 47px 32px, 47px 48px, 0 48px);
  transform-origin: 39px 34px;
  animation: cat-step var(--cat-period) steps(1) infinite reverse, cat-push var(--cat-period) ease-in-out infinite;
}
/* Only the hind legs move while the mouth and the carried ball stay aligned. */
.home-cat[data-pose='yarn-carry'] .cat-sprite { animation: none; }
.home-cat[data-pose='yarn-carry'] .cat-detail { animation: cat-push var(--cat-period, .45s) ease-in-out infinite; }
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
.home-cat[data-pose='petting'] .cat-detail { animation: cat-nuzzle .75s ease-in-out 2; }
.home-cat[data-pose='petting'] .cat-sprite {
  clip-path: polygon(45px 0, 49px 0, 49px 39px, 100% 39px, 100% 100%, 0 100%, 0 16px, 45px 16px);
}
.home-cat[data-pose='petting'] .cat-drawing::after {
  content: '';
  clip-path: polygon(0 0, 45px 0, 45px 18px, 0 18px);
  transform-origin: 36px 17px;
  animation: cat-tail 1.55s ease-in-out;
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
