// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { interact, live } from '../homeCatActions'
import { createCatMotion } from '../homeCatMotion'

function setup() {
  const stage = document.createElement('div')
  Object.defineProperty(stage, 'clientWidth', { value: 500 })
  const track = () => {
    const el = document.createElement('div')
    el.style.transform = 'none'
    return el
  }
  const scene = createCatMotion({ stage, cat: track(), prop: track(), yarn: track(), yarnArt: track() })
  return { stage, scene }
}

describe('Home cat motion ownership', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('clears the autonomous pause immediately and leaves only the replacement interaction', async () => {
    const { stage, scene } = setup()
    const auto = new AbortController()
    const previous = live(scene, auto.signal)
    expect(vi.getTimerCount()).toBe(1)
    auto.abort()
    expect(vi.getTimerCount()).toBe(0)
    scene.reset()
    const pet = interact(scene, 'pet', false, new AbortController().signal)
    await expect(previous).rejects.toBe(auto.signal.reason)
    expect(stage.dataset.pose).toBe('petting')
    expect(vi.getTimerCount()).toBe(1)
    await vi.runAllTimersAsync()
    await pet
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not flip the new owner when an expired turn timer resumes after cancellation', async () => {
    const { stage, scene } = setup()
    const old = new AbortController()
    const turn = scene.face(-1, old.signal)
    expect(stage.dataset.pose).toBe('turn')
    // Resolve the pause, but replace the owner before its continuation runs.
    vi.advanceTimersToNextTimer()
    old.abort()
    scene.reset()
    const next = new AbortController()
    const current = live(scene, next.signal)
    await expect(turn).rejects.toBe(old.signal.reason)
    expect(scene.direction).toBe(1)
    expect(stage.dataset.pose).toBe('idle')
    expect(vi.getTimerCount()).toBe(1)
    next.abort()
    await expect(current).rejects.toBe(next.signal.reason)
    expect(vi.getTimerCount()).toBe(0)
  })
})
