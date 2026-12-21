<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import {
  chooseCatAction, chooseCatTarget, clampCatPosition, planCatPlay, randomBetween,
  type CatDirection, type CatPose,
} from './homeCatBehavior'

const stage = ref<HTMLElement | null>(null)
const cat = ref<HTMLElement | null>(null)
const yarn = ref<HTMLElement | null>(null)

let life: AbortController | undefined
let resize: ResizeObserver | undefined
let intersection: IntersectionObserver | undefined
let reduced: MediaQueryList | undefined
let visible = false
let width = 0
let direction: CatDirection = 1
const motions = new Map<HTMLElement, Animation>()

function setPose(pose: CatPose) {
  if (stage.value) stage.value.dataset.pose = pose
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

async function play(element: HTMLElement, ball: HTMLElement, signal: AbortSignal, chase: boolean) {
  const plan = planCatPlay(offset(ball), element.offsetWidth, ball.offsetWidth, cap(element), cap(ball))
  await travel(element, plan.target, false, signal)
  await face(plan.direction, signal)
  if (signal.aborted) return
  setPose('play')
  await sleep(430, signal)
  if (signal.aborted) return
  ball.dataset.rolling = plan.yarn >= offset(ball) ? 'right' : 'left'
  const rolling = move(ball, plan.yarn, 910, signal, true)
  if (chase) {
    await sleep(270, signal)
    const follow = planCatPlay(plan.yarn, element.offsetWidth, ball.offsetWidth, cap(element), cap(ball))
    if (follow.direction === plan.direction) await travel(element, follow.target, true, signal)
  }
  await rolling
  if (signal.aborted) return
  delete ball.dataset.rolling
  setPose('idle')
  await sleep(randomBetween(1600, 3500), signal)
}

async function live(signal: AbortSignal) {
  const element = cat.value
  const ball = yarn.value
  if (!element || !ball) return
  setPose('idle')
  await sleep(randomBetween(2400, 4800), signal)
  while (!signal.aborted) {
    const limit = cap(element)
    const compact = width < 290
    const next = chooseCatAction(limit, compact)
    if (next === 'walk' || next === 'run') {
      const chase = next === 'run' && Math.abs(offset(ball) - offset(element)) < 120 && Math.random() < .35
      if (chase) await play(element, ball, signal, true)
      else await travel(element, chooseCatTarget(offset(element), limit, compact), next === 'run', signal)
      if (!signal.aborted) {
        setPose('idle')
        await sleep(randomBetween(1700, 3500), signal)
      }
    } else if (next === 'play') {
      await play(element, ball, signal, false)
    } else {
      setPose(next)
      await sleep(next === 'sleep' ? randomBetween(15_000, 45_000) : randomBetween(5_000, 15_000), signal)
    }
  }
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
  if (yarn.value) delete yarn.value.dataset.rolling
  setPose('static')
}

function syncActivity() {
  if (!visible || document.hidden || reduced?.matches || width === 0) {
    suspend()
    if (reduced?.matches && stage.value && cat.value && yarn.value) {
      direction = 1
      stage.value.dataset.facing = 'right'
      setOffset(cat.value, 0)
      setOffset(yarn.value, cat.value.offsetWidth)
    }
  } else if (!life) {
    life = new AbortController()
    void live(life.signal)
  }
}

onMounted(() => {
  const scene = stage.value
  if (!scene || !cat.value || !yarn.value) return
  reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  width = scene.clientWidth
  setOffset(cat.value, 0)
  setOffset(yarn.value, cat.value.offsetWidth)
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
  reduced.addEventListener('change', syncActivity)
  document.addEventListener('visibilitychange', syncActivity)
  syncActivity()
})

onBeforeUnmount(() => {
  suspend()
  resize?.disconnect()
  intersection?.disconnect()
  reduced?.removeEventListener('change', syncActivity)
  document.removeEventListener('visibilitychange', syncActivity)
})
</script>

<template>
  <div ref="stage" class="home-cat" data-pose="static" data-facing="right" aria-hidden="true">
    <div ref="cat" class="cat-track">
      <svg viewBox="0 0 65 48" class="cat-drawing" focusable="false">
        <g class="cat-pose">
          <path class="cat-tail" d="M29 41 C17 45 8 40 9 33 C11 28 9 24 5 24" />
          <ellipse class="cat-body" cx="32" cy="35" rx="15" ry="10" />
          <ellipse class="cat-foot cat-back" cx="22" cy="42" rx="5" ry="3.2" />
          <ellipse class="cat-foot cat-front" cx="44" cy="42" rx="5" ry="3.2" />
          <ellipse class="cat-paw" cx="46" cy="37" rx="6" ry="3" />
          <g class="cat-head">
            <path class="cat-fill" d="M26 13 C25 8 29 4 30 3 Q36 5 39 10 Q47 7 53 12 Q58 7 62 9 Q64 14 62 21 C64 33 56 38 44 37 C32 37 25 32 25 23 Q24 17 26 13Z" />
            <path class="cat-ear" d="M29 13 Q29 8 31 7 Q34 9 36 12 Q32 12 29 14Z" />
            <g class="cat-eyes">
              <ellipse cx="40" cy="24" rx="6" ry="7.5" />
              <ellipse cx="54" cy="23" rx="4.5" ry="6.8" />
              <ellipse class="cat-pupil" cx="42" cy="24" rx="3" ry="5" />
              <ellipse class="cat-pupil" cx="55.5" cy="23" rx="2.15" ry="4.55" />
            </g>
            <path class="cat-smile" d="M46 31 Q49 34 52 31" />
          </g>
        </g>
      </svg>
    </div>
    <div ref="yarn" class="cat-ball-track">
      <svg class="cat-ball" viewBox="0 0 20 20" focusable="false">
        <path d="M1 17c3-3 5 0 7-2" fill="none" stroke="#b53942" stroke-width="1.2" stroke-linecap="round"/>
        <circle cx="11.5" cy="11" r="6.7" fill="#b7313e"/>
        <path d="M6 8c4 .5 7 3 8 8M9 5c4 .7 7 3.3 8.5 6.5M7 14c4-.4 7-3 8.5-6.7" fill="none" stroke="#e27171" stroke-width="1.1" stroke-linecap="round"/>
      </svg>
    </div>
  </div>
</template>

<style scoped>
.home-cat { position: relative; flex: 1 1 0; min-width: 0; height: 48px; overflow: hidden; pointer-events: none; }
.cat-track, .cat-ball-track { position: absolute; bottom: 0; left: 0; }
.cat-track { width: min(65px, 100%); height: 48px; }
.cat-drawing { display: block; width: 100%; height: 100%; transform-origin: 50% 50%; overflow: visible; }
.home-cat[data-facing='left'] .cat-drawing { transform: scaleX(-1); }
.cat-ball-track { width: min(18px, 100%); height: 18px; }
.cat-ball { display: block; width: 100%; height: 100%; }
.cat-body, .cat-foot, .cat-fill, .cat-paw, .cat-pupil { fill: #151515; }
.cat-tail { fill: none; stroke: #151515; stroke-width: 6px; stroke-linecap: round; transform-origin: 29px 41px; }
.cat-ear { fill: #859164; }
.cat-eyes { fill: #f9f6ea; transform-origin: 48px 24px; }
.cat-foot { transform-box: fill-box; transform-origin: 50% 24%; }
.cat-paw, .cat-smile { opacity: 0; }
.cat-paw { transform-origin: 43px 36px; }
.cat-smile { fill: none; stroke: #f9f6ea; stroke-width: 1px; stroke-linecap: round; }
.cat-pose, .cat-head { transform-origin: 38px 43px; }
:global([data-theme='dark'] .home-cat .cat-drawing) { filter: drop-shadow(.4px .25px 0 #777980) drop-shadow(-.35px -.3px 0 #777980); }
.home-cat[data-pose='idle'] .cat-eyes { animation: cat-blink 5.1s infinite; }
.home-cat[data-pose='idle'] .cat-tail { animation: cat-tail 4.8s ease-in-out infinite; }
.home-cat:is([data-pose='walk'], [data-pose='run']) .cat-pose { animation: cat-gait .37s ease-in-out infinite alternate; }
.home-cat:is([data-pose='walk'], [data-pose='run']) .cat-foot { animation: cat-step .37s ease-in-out infinite alternate; }
.home-cat:is([data-pose='walk'], [data-pose='run']) .cat-back { animation-direction: alternate-reverse; }
.home-cat[data-pose='run'] :is(.cat-pose, .cat-foot) { animation-duration: .18s; }
.home-cat[data-pose='turn'] .cat-pose { animation: cat-turn .22s ease-in-out both; }
.home-cat[data-pose='play'] .cat-paw { animation: cat-bat .8s ease-in-out both; }
.home-cat[data-pose='play'] .cat-smile { animation: cat-grin .8s .45s both; }
.home-cat[data-pose='sleep'] .cat-pose { animation: cat-rest 3.3s ease-in-out infinite; }
.home-cat[data-pose='sleep'] .cat-body { transform-origin: 32px 38px; transform: scale(1.18, .86); }
.home-cat[data-pose='sleep'] .cat-head { transform: translate(-5px, 5px) rotate(5deg); }
.home-cat[data-pose='sleep'] .cat-eyes { transform: scaleY(.12); }
.cat-ball-track[data-rolling] .cat-ball { animation: cat-roll .91s ease-out; }
.cat-ball-track[data-rolling='left'] { --cat-roll-angle: -135deg; }
@keyframes cat-blink { 0%, 44%, 50%, 100% { transform: scaleY(1); } 47% { transform: scaleY(.11); } }
@keyframes cat-tail { 0%, 100% { transform: rotate(0); } 50% { transform: rotate(8deg); } }
@keyframes cat-gait { from { transform: translateY(0) rotate(-2deg); } to { transform: translateY(-1.7px) rotate(1deg); } }
@keyframes cat-step { from { transform: rotate(-23deg) translateX(-2px); } to { transform: rotate(21deg) translateX(2px); } }
@keyframes cat-turn { 0%, 100% { transform: scaleX(1); } 50% { transform: scaleX(.23); } }
@keyframes cat-bat {
  0%, 100% { opacity: 0; transform: translateX(0); }
  28%, 65% { opacity: 1; transform: translate(10px, 1px) rotate(-9deg); }
}
@keyframes cat-grin { 0%, 100% { opacity: 0; } 40%, 70% { opacity: 1; } }
@keyframes cat-rest { 0%, 100% { transform: scaleY(.83); } 50% { transform: scaleY(.86); } }
@keyframes cat-roll { to { transform: rotate(var(--cat-roll-angle, 135deg)); } }
@media (max-width: 600px) {
  .home-cat, .cat-track { height: 44px; }
  .cat-track { width: min(56px, 100%); }
  .cat-ball-track { width: min(15px, 100%); height: 15px; }
}
@media (prefers-reduced-motion: reduce) {
  .home-cat *, .home-cat *::before, .home-cat *::after { animation: none !important; }
}
</style>
