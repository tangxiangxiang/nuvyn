// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { interact, live, watch } from '../homeCatActions'
import { createCatMotion, planYarnDrop, turnDuration } from '../homeCatMotion'
import { yarnAnchor } from '../homeCatBehavior'

function setup() {
  const stage = document.createElement('div')
  Object.defineProperties(stage, { clientWidth: { value: 500 }, clientHeight: { value: 48 } })
  const track = () => {
    const el = document.createElement('div')
    el.style.transform = 'none'
    return el
  }
  const bowl = track()
  Object.defineProperty(bowl, 'offsetHeight', { value: 14 })
  const cat = track()
  const catArt = track()
  const yarn = track()
  const scene = createCatMotion({ stage, cat, catArt, yarn, yarnArt: track(), bowl })
  return { stage, scene, bowl, cat, catArt, yarn }
}

describe('Home cat motion ownership', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('returns from a front glance when the pointer leaves, without moving the actor or yarn', async () => {
    const { stage, scene, cat, yarn } = setup()
    const owner = new AbortController()
    const release = new AbortController()
    const initial = cat.style.transform
    const ball = yarn.style.transform
    const attention = watch(scene, 'front', release.signal, owner.signal)
    expect(stage.dataset.pose).toBe('watch')
    await vi.advanceTimersByTimeAsync(turnDuration / 2)
    expect(stage.dataset.pose).toBe('watch')
    release.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(stage.dataset.pose).toBe('watch-return')
    await vi.advanceTimersByTimeAsync(turnDuration / 2)
    await attention
    expect(stage.dataset.pose).toBe('idle')
    expect(cat.style.transform).toBe(initial)
    expect(yarn.style.transform).toBe(ball)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('turns toward a side pointer in place and cancels immediately for a direct interaction', async () => {
    const { stage, scene, cat } = setup()
    const owner = new AbortController()
    const release = new AbortController()
    const initial = cat.style.transform
    const attention = watch(scene, -1, release.signal, owner.signal)
    expect(stage.dataset.pose).toBe('turn')
    await vi.advanceTimersByTimeAsync(turnDuration)
    expect(stage.dataset.pose).toBe('idle')
    expect(stage.dataset.facing).toBe('left')
    expect(cat.style.transform).toBe(initial)
    owner.abort()
    scene.reset()
    scene.pose('petting')
    await expect(attention).rejects.toBe(owner.signal.reason)
    expect(stage.dataset.pose).toBe('petting')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds native movement and sprite playback to the same complete strides, even for a one-stride walk', async () => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el as HTMLElement).style)
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m41: number
      constructor(transform: string) { this.m41 = parseFloat(transform.slice('translateX('.length)) }
    })
    const { stage, scene, cat } = setup()
    const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }))
    Object.defineProperty(cat, 'animate', { value: animate })
    for (const [distance, run] of [[17, false], [42, false], [130, false], [80, true], [130, true], [420, true]] as const) {
      cat.style.transform = 'translateX(0px)'
      await scene.travel(distance, run, new AbortController().signal)
      const period = parseFloat(stage.style.getPropertyValue('--cat-period'))
      const cycles = Number(stage.style.getPropertyValue('--cat-strides'))
      const options = (animate.mock.lastCall as unknown as [unknown, KeyframeAnimationOptions])[1]
      expect(cycles).toBeGreaterThanOrEqual(1)
      expect(Number.isInteger(cycles)).toBe(true)
      expect(cycles * period).toBeCloseTo(Number(options.duration), 6)
      if (!run) {
        const opening = Number(stage.style.getPropertyValue('--cat-walk-intro-count'))
        const loop = Number(stage.style.getPropertyValue('--cat-walk-loop-count'))
        const delay = parseFloat(stage.style.getPropertyValue('--cat-walk-loop-delay'))
        expect(opening * 2 + loop * 4).toBeCloseTo(cycles)
        expect(delay + loop * 4 * period).toBeCloseTo(Number(options.duration), 6)
        if (distance === 17) {
          expect(opening).toBe(.5)
          expect(loop).toBe(0)
        }
      }
    }
    // A stationary carry at an edge must not replay a previous gait.
    scene.pose('yarn-carry')
    expect(stage.style.getPropertyValue('--cat-strides')).toBe('0')
    cat.style.transform = 'translateX(0px)'
    await scene.carry(21, new AbortController().signal)
    expect(stage.style.getPropertyValue('--cat-strides')).toBe('1')
    const options = (animate.mock.lastCall as unknown as [unknown, KeyframeAnimationOptions])[1]
    expect(Number(options.duration)).toBeCloseTo(parseFloat(stage.style.getPropertyValue('--cat-period')))
  })

  it('keeps a held kitten within the lane while its ground track and yarn stay independent', () => {
    const { stage, scene, cat, catArt, yarn } = setup()
    Object.defineProperty(cat, 'offsetWidth', { value: 96 })
    const initialBall = yarn.style.transform
    scene.pose('held')
    scene.placeCat(1000, 100)
    expect(cat.style.transform).toBe('translateX(404px)')
    expect(catArt.style.transform).toBe('translateY(-10px)')
    expect(stage.dataset.pose).toBe('held')
    expect(yarn.style.transform).toBe(initialBall)
    scene.placeCat(-100, -20)
    expect(cat.style.transform).toBe('translateX(0px)')
    expect(catArt.style.transform).toBe('')
    scene.setCatLift(7)
    scene.reset()
    expect(catArt.style.transform).toBe('')
    expect(stage.dataset.pose).toBe('static')
  })

  it('lands from the held height without moving the horizontal track, then plants the paws', async () => {
    const { stage, scene, cat, catArt } = setup()
    const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }))
    Object.defineProperty(catArt, 'animate', { value: animate })
    scene.placeCat(120, 8)
    const owner = new AbortController()
    const landing = scene.landCat(8, owner.signal)
    expect(stage.dataset.pose).toBe('held')
    expect(animate).toHaveBeenCalledWith(
      [{ transform: 'translateY(-8px)' }, { transform: 'translateY(0px)' }],
      expect.objectContaining({ duration: expect.any(Number), easing: 'ease-in' }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(stage.dataset.pose).toBe('crouch')
    await vi.advanceTimersByTimeAsync(140)
    await landing
    expect(stage.dataset.pose).toBe('idle')
    expect(cat.style.transform).toBe('translateX(120px)')
    expect(catArt.style.transform).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a paw landing before a replacement interaction takes ownership', async () => {
    const { stage, scene, catArt } = setup()
    let rejectAnimation!: (error: unknown) => void
    const finished = new Promise<void>((_, reject) => { rejectAnimation = reject })
    const animation = { finished, cancel: vi.fn(() => rejectAnimation(new Error('cancelled'))) }
    Object.defineProperty(catArt, 'animate', { value: vi.fn(() => animation) })
    const owner = new AbortController()
    const landing = scene.landCat(8, owner.signal)
    owner.abort()
    scene.reset()
    scene.pose('petting')
    await expect(landing).rejects.toThrow('cancelled')
    expect(stage.dataset.pose).toBe('petting')
    expect(catArt.style.transform).toBe('')
    expect(animation.cancel).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('places a dragged yarn ball within reach of the paws at either edge', () => {
    const stage = document.createElement('div')
    Object.defineProperty(stage, 'clientWidth', { value: 500 })
    const track = (width: number) => {
      const el = document.createElement('div')
      el.style.transform = 'none'
      Object.defineProperty(el, 'offsetWidth', { value: width })
      return el
    }
    const yarn = track(13)
    const scene = createCatMotion({ stage, cat: track(96), catArt: track(96), yarn, yarnArt: track(13), bowl: track(22) })
    const left = () => parseFloat(yarn.style.transform.slice('translateX('.length))
    scene.placeBall(250)
    expect(left()).toBeCloseTo(243.5)
    scene.placeBall(-100)
    expect(left()).toBeCloseTo(96 - 66.31 - 6.5)
    scene.placeBall(1000)
    expect(left()).toBeCloseTo(500 - (96 - 66.31) - 6.5)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lands a low paw release quickly and gives a higher toss one small rebound', () => {
    const paw = planYarnDrop(-1.1)
    const carry = planYarnDrop(-10.15)
    const toss = planYarnDrop(-23.34)
    expect(paw.duration).toBe(60)
    expect(paw.frames).toHaveLength(2)
    expect(carry.duration).toBeGreaterThan(paw.duration)
    expect(toss.duration).toBeGreaterThan(carry.duration)
    expect(toss.duration).toBeLessThan(310)
    for (const [height, landing] of [[10.15, carry], [23.34, toss]] as const) {
      expect(landing.frames[0]).toMatchObject({ transform: `translateY(-${height}px)`, offset: 0 })
      expect(landing.frames[1]?.transform).toBe('translateY(0px)')
      expect(landing.frames[1]?.offset).toBeGreaterThan(0)
      expect(landing.frames[1]?.offset).toBeLessThan(landing.frames[2]?.offset as number)
      expect(landing.frames[2]?.transform).toBe(`translateY(${-height * .14}px)`)
      expect(landing.frames[3]).toMatchObject({ transform: 'translateY(0px)', offset: 1 })
    }
  })

  it('rotates only for the actual rolling distance and stops spinning at the lane boundary', async () => {
    // Simulate settled native transforms; jsdom does not implement WAAPI or
    // recompute transforms reliably on disconnected animation fixtures.
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el as HTMLElement).style)
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m41: number
      constructor(transform: string) { this.m41 = parseFloat(transform.slice('translateX('.length)) }
    })
    const stage = document.createElement('div')
    Object.defineProperty(stage, 'clientWidth', { value: 200 })
    const track = (width: number) => {
      const el = document.createElement('div')
      el.style.transform = 'none'
      Object.defineProperty(el, 'offsetWidth', { value: width })
      const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }))
      Object.defineProperty(el, 'animate', { value: animate })
      return { el, animate }
    }
    const yarn = track(13)
    const art = track(13)
    const scene = createCatMotion({ stage, cat: track(96).el, catArt: track(96).el, yarn: yarn.el, yarnArt: art.el, bowl: track(22).el })
    const signal = new AbortController().signal
    scene.placeBall(160)
    const from = scene.ball - 6.5
    await scene.roll(100, 400, signal)
    expect(scene.ball).toBe(193.5)
    expect(parseFloat(art.el.style.rotate)).toBeCloseTo((187 - from) / 6.5 * 180 / Math.PI)
    await scene.roll(100, 400, signal)
    expect(art.animate).toHaveBeenCalledTimes(1)
    expect(yarn.animate).toHaveBeenCalledTimes(1)
    const previous = parseFloat(art.el.style.rotate)
    await scene.roll(-500, 400, signal)
    expect(scene.ball).toBe(6.5)
    expect(parseFloat(art.el.style.rotate)).toBeCloseTo((previous - 187 / 6.5 * 180 / Math.PI) % 360)
  })

  it.each([1, -1] as const)('releases a belly-up toss outward from the original pivot facing %s', async direction => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el as HTMLElement).style)
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m41: number
      m42: number
      constructor(transform: string) {
        this.m41 = transform.startsWith('translateX(') ? parseFloat(transform.slice(11)) : 0
        this.m42 = transform.startsWith('translateY(') ? parseFloat(transform.slice(11)) : 0
      }
    })
    const stage = document.createElement('div')
    Object.defineProperties(stage, { clientWidth: { value: 440 }, clientHeight: { value: 48 } })
    const track = (width: number, height: number) => {
      const el = document.createElement('div')
      el.style.transform = 'none'
      Object.defineProperties(el, { offsetWidth: { value: width }, offsetHeight: { value: height } })
      const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }))
      Object.defineProperty(el, 'animate', { value: animate })
      return { el, animate }
    }
    const cat = track(96, 48)
    const yarn = track(13, 13)
    const art = track(13, 13)
    const scene = createCatMotion({ stage, cat: cat.el, catArt: track(96, 48).el, yarn: yarn.el, yarnArt: art.el, bowl: track(22, 13).el })
    scene.placeCat(direction === 1 ? 0 : 344, 0)
    scene.placeBall(direction === 1 ? 82.34 : 440 - 82.34)
    scene.orient(direction)
    vi.spyOn(Math, 'random').mockReturnValue(.72)
    const owner = new AbortController()
    const task = interact(scene, 'tease', false, owner.signal)
    await vi.runAllTimersAsync()
    await task
    expect(stage.dataset.embeddedYarn).toBeUndefined()
    expect(scene.direction).toBe(direction)
    const anchor = yarnAnchor('yarn-roll')
    const landing = art.animate.mock.calls.find(call => (call as unknown as [Keyframe[]])[0][0]?.transform === `translateY(${anchor.y - 41.5}px)`)
    expect(landing).toBeDefined()
    expect(yarn.animate).toHaveBeenCalledTimes(2)
    const [airborne, timing] = yarn.animate.mock.calls[0] as unknown as [Keyframe[], KeyframeAnimationOptions]
    const [grounded] = yarn.animate.mock.calls[1] as unknown as [Keyframe[], KeyframeAnimationOptions]
    const horizontal = (frame: Keyframe) => Number.parseFloat(String(frame.transform).slice(11))
    const start = horizontal(airborne[0]!)
    const middle = horizontal(airborne[1]!)
    const end = horizontal(grounded[1]!)
    const initialCenter = direction === 1 ? 82.34 : 440 - 82.34
    expect(start + 6.5).toBeCloseTo(initialCenter)
    expect(horizontal(grounded[0]!)).toBeCloseTo(middle)
    expect(middle - start).toBeCloseTo((end - start) * .78)
    expect(end - start).toBeCloseTo(direction * (yarnAnchor('yarn-tap').x + 14 - anchor.x))
    expect(Number(timing.duration)).toBeCloseTo(planYarnDrop(anchor.y - 41.5).duration)
    // Rotation must not share the falling sprite's vertical transform.
    const rotation = art.animate.mock.calls.findIndex(call => (call as unknown as [Keyframe[]])[0][0]?.rotate !== undefined)
    expect(rotation).toBeGreaterThan(0)
    expect(art.animate.mock.invocationCallOrder[rotation]).toBeGreaterThan(yarn.animate.mock.invocationCallOrder[0]!)
    expect(scene.ball).toBeCloseTo(end + 6.5)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clamps a lifted ball inside the stage and hands its exact height to the landing', () => {
    const stage = document.createElement('div')
    Object.defineProperties(stage, { clientWidth: { value: 500 }, clientHeight: { value: 48 } })
    const track = (width: number, height: number) => {
      const el = document.createElement('div')
      el.style.transform = 'none'
      Object.defineProperties(el, { offsetWidth: { value: width }, offsetHeight: { value: height } })
      return el
    }
    const yarn = track(13, 13)
    const art = track(13, 13)
    const scene = createCatMotion({ stage, cat: track(96, 48), catArt: track(96, 48), yarn, yarnArt: art, bowl: track(22, 13) })
    scene.placeBall(250, 100)
    expect(yarn.style.transform).toBe('translateX(243.5px)')
    expect(art.style.transform).toBe('translateY(-35px)')
    expect(scene.reset()).toBe(-35)
    expect(art.style.transform).toBe('')
    scene.setBallLift(-10)
    expect(art.style.transform).toBe('')
    expect(scene.reset()).toBe(0)
  })

  it('shows the bowl only while feeding and clears it on reset', async () => {
    const { stage, scene, bowl } = setup()
    const owner = new AbortController()
    const feeding = interact(scene, 'feed', true, owner.signal)
    expect(stage.dataset.pose).toBe('begging')
    expect(stage.dataset.bowl).toBe('true')
    expect(bowl.style.translate).toBe('0 -22px')
    await vi.advanceTimersByTimeAsync(200)
    expect(stage.dataset.bowl).toBe('true')
    expect(stage.dataset.pose).toBe('eating')
    expect(bowl.style.translate).toBe('')
    await vi.runAllTimersAsync()
    await feeding
    expect(stage.dataset.bowl).toBeUndefined()

    const interrupted = interact(scene, 'feed', true, owner.signal)
    await vi.advanceTimersByTimeAsync(200)
    expect(stage.dataset.pose).toBe('eating')
    expect(stage.dataset.bowl).toBe('true')
    owner.abort()
    scene.reset()
    await expect(interrupted).rejects.toBe(owner.signal.reason)
    expect(stage.dataset.bowl).toBeUndefined()
    expect(stage.dataset.food).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('faces the suspended bowl while feed is held, then eats one serving', async () => {
    const { stage, scene, bowl } = setup()
    const held = new AbortController()
    const feeding = interact(scene, 'feed', true, new AbortController().signal, held.signal)
    await vi.advanceTimersByTimeAsync(3000)
    expect(stage.dataset.pose).toBe('begging')
    expect(stage.dataset.bowl).toBe('true')
    expect(bowl.style.translate).toBe('0 -22px')
    expect(vi.getTimerCount()).toBe(0)
    held.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(stage.dataset.pose).toBe('eating')
    expect(bowl.style.translate).toBe('')
    expect(['kibble', 'fish']).toContain(stage.dataset.food)
    await vi.advanceTimersByTimeAsync(650)
    expect(stage.dataset.pose).toBe('satisfied')
    expect(stage.dataset.bowl).toBe('true')
    await vi.runAllTimersAsync()
    await feeding
    expect(stage.dataset.food).toBeUndefined()
  })

  it('cancels a long press without feeding after the next interaction starts', async () => {
    const { stage, scene } = setup()
    const held = new AbortController()
    const owner = new AbortController()
    const feeding = interact(scene, 'feed', false, owner.signal, held.signal)
    await vi.advanceTimersByTimeAsync(1000)
    owner.abort()
    scene.reset()
    const pet = interact(scene, 'pet', false, new AbortController().signal)
    await expect(feeding).rejects.toBe(owner.signal.reason)
    held.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(stage.dataset.pose).toBe('petting')
    expect(stage.dataset.bowl).toBeUndefined()
    await vi.runAllTimersAsync()
    await pet
  })

  it('moves the held food bowl with the pointer, reverses the kitten and serves at the final point', () => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el as HTMLElement).style)
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m41: number
      constructor(transform: string) { this.m41 = parseFloat(transform.slice('translateX('.length)) }
    })
    const { stage, scene, bowl, cat } = setup()
    Object.defineProperty(cat, 'offsetWidth', { value: 96 })
    Object.defineProperty(bowl, 'offsetWidth', { value: 22 })
    cat.style.transform = 'translateX(200px)'
    scene.pose('begging')
    scene.showBowl(280, 'fish')
    scene.moveHeldBowl(430, -80)
    expect(stage.dataset.facing).toBe('right')
    expect(bowl.style.transform).toBe('translateX(419px)')
    expect(bowl.style.translate).toBe('0 -34px')
    scene.moveHeldBowl(60, 90)
    expect(stage.dataset.facing).toBe('left')
    expect(bowl.style.transform).toBe('translateX(49px)')
    expect(bowl.style.translate).toBe('0 -3px')
    const serving = scene.bowlTarget()
    expect(serving.target).toBe(31)
    expect(serving.anchor + serving.target).toBe(60)
    expect(stage.dataset.food).toBe('fish')
    scene.reset()
    scene.moveHeldBowl(400, 0)
    expect(stage.dataset.bowl).toBeUndefined()
    expect(bowl.style.translate).toBe('')
  })

  it.each([1, -1] as const)('looks at a near suspended dish and faces its actual mouth anchor after approaching from %s', async side => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el as HTMLElement).style)
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m41: number
      constructor(transform: string) { this.m41 = parseFloat(transform.slice('translateX('.length)) }
    })
    const { stage, scene, bowl, cat } = setup()
    Object.defineProperty(cat, 'offsetWidth', { value: 96 })
    Object.defineProperty(bowl, 'offsetWidth', { value: 22 })
    const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }))
    Object.defineProperty(cat, 'animate', { value: animate })
    Object.defineProperty(bowl, 'animate', { value: animate })
    scene.placeCat(side === 1 ? 0 : 404, 0)
    scene.orient(side)
    const owner = new AbortController()
    const held = new AbortController()
    const feeding = interact(scene, 'feed', false, owner.signal, held.signal)
    const center = side === 1 ? 63 : 437
    scene.moveHeldBowl(center, 18)
    expect(scene.direction).toBe(side)
    const serving = scene.bowlTarget()
    expect(serving.direction).toBe(-side)
    expect(serving.target + serving.anchor).toBe(center)
    const preview = bowl.style.transform
    held.abort()
    await vi.advanceTimersByTimeAsync(turnDuration)
    expect(stage.dataset.pose).toBe('eating')
    expect(scene.direction).toBe(serving.direction)
    expect(scene.x).toBe(serving.target)
    expect(bowl.style.transform).toBe(preview)
    expect(bowl.style.translate).toBe('')
    await vi.runAllTimersAsync()
    await feeding
    expect(stage.dataset.bowl).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses the final dragged bowl position when releasing a reduced-motion feeding', async () => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el as HTMLElement).style)
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m41: number
      constructor(transform: string) { this.m41 = parseFloat(transform.slice('translateX('.length)) }
    })
    const { stage, scene, bowl, cat } = setup()
    Object.defineProperty(cat, 'offsetWidth', { value: 96 })
    Object.defineProperty(bowl, 'offsetWidth', { value: 22 })
    const owner = new AbortController()
    const held = new AbortController()
    const feeding = interact(scene, 'feed', true, owner.signal, held.signal)
    scene.moveHeldBowl(320, 10)
    expect(stage.dataset.pose).toBe('begging')
    const serving = scene.bowlTarget()
    held.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(stage.dataset.pose).toBe('eating')
    expect(scene.x).toBe(serving.target)
    expect(scene.direction).toBe(serving.direction)
    expect(bowl.style.translate).toBe('')
    expect(bowl.style.transform).toBe('translateX(309px)')
    await vi.runAllTimersAsync()
    await feeding
    expect(stage.dataset.bowl).toBeUndefined()
  })

  it('drops the bowl vertically without moving its horizontal serving position', async () => {
    const { stage, scene, bowl } = setup()
    const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }))
    Object.defineProperty(bowl, 'animate', { value: animate })
    scene.showBowl(140, 'fish')
    const x = bowl.style.transform
    expect(bowl.style.translate).toBe('0 -22px')
    await scene.landBowl(false, new AbortController().signal)
    expect(animate).toHaveBeenCalledWith(
      [{ translate: '0 -22px' }, { translate: '0 0px' }],
      expect.objectContaining({ duration: expect.any(Number), easing: 'ease-in' }),
    )
    expect(bowl.style.transform).toBe(x)
    expect(bowl.style.translate).toBe('')
    expect(stage.dataset.bowl).toBe('true')
    scene.reset()
    expect(stage.dataset.bowl).toBeUndefined()
  })

  it('faces inward to the raised bowl when feeding near the right edge', async () => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el as HTMLElement).style)
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m41: number
      constructor(transform: string) { this.m41 = parseFloat(transform.slice('translateX('.length)) }
    })
    const { stage, scene, bowl, cat } = setup()
    cat.style.transform = 'translateX(490px)'
    const held = new AbortController()
    const owner = new AbortController()
    const feeding = interact(scene, 'feed', false, owner.signal, held.signal)
    expect(stage.dataset.pose).toBe('begging')
    expect(stage.dataset.facing).toBe('left')
    expect(parseFloat(bowl.style.transform.slice('translateX('.length))).toBeLessThan(490)
    expect(bowl.style.translate).toBe('0 -22px')
    owner.abort()
    scene.reset()
    await expect(feeding).rejects.toBe(owner.signal.reason)
    expect(bowl.style.translate).toBe('')
    expect(stage.dataset.bowl).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([1, -1] as const)('places the bowl in front of the cat facing %s', async direction => {
    const { stage, scene, bowl } = setup()
    scene.orient(direction)
    const feeding = interact(scene, 'feed', true, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(200)
    expect(stage.dataset.facing).toBe(direction === 1 ? 'right' : 'left')
    expect(bowl.style.transform).toBe(`translateX(${direction === 1 ? 56 : 18}px)`)
    await vi.runAllTimersAsync()
    await feeding
  })

  it('takes a quiet seated rest without moving or embedding yarn, then cancels immediately', async () => {
    const { stage, scene } = setup()
    vi.spyOn(Math, 'random').mockReturnValue(.31)
    const owner = new AbortController()
    const task = live(scene, owner.signal)
    await vi.advanceTimersByTimeAsync(3300)
    expect(stage.dataset.pose).toBe('sit')
    expect(stage.dataset.embeddedYarn).toBeUndefined()
    expect(vi.getTimerCount()).toBe(1)
    owner.abort()
    scene.reset()
    await expect(task).rejects.toBe(owner.signal.reason)
    expect(stage.dataset.pose).toBe('static')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('naps in place when yarn is distant, preserving its position and ownership', async () => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el as HTMLElement).style)
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m41: number
      constructor(transform: string) { this.m41 = parseFloat(transform.slice('translateX('.length)) }
    })
    const { stage, scene } = setup()
    scene.placeBall(350)
    const ball = scene.ball
    vi.spyOn(Math, 'random').mockReturnValue(.65)
    const owner = new AbortController()
    const task = live(scene, owner.signal)
    await vi.advanceTimersByTimeAsync(4000)
    expect(stage.dataset.pose).toBe('nap')
    expect(scene.x).toBe(0)
    expect(scene.ball).toBe(ball)
    expect(stage.dataset.embeddedYarn).toBeUndefined()
    await vi.advanceTimersByTimeAsync(19000)
    expect(stage.dataset.pose).toBe('nap')
    owner.abort()
    scene.reset()
    await expect(task).rejects.toBe(owner.signal.reason)
    expect(scene.ball).toBe(ball)
    expect(vi.getTimerCount()).toBe(0)
  })

  for (const rest of ['sit', 'nap'] as const) {
    it(`keeps the ${rest} atlas pose while petting and resumes the same rest`, async () => {
      const { stage, scene, cat, yarn } = setup()
      scene.pose(rest)
      const initial = stage.style.getPropertyValue('--cat-frame')
      const catX = cat.style.transform
      const ballX = yarn.style.transform
      const pet = interact(scene, 'pet', false, new AbortController().signal, undefined, rest)
      expect(stage.dataset.pose).toBe('petting')
      expect(stage.dataset.petRest).toBe(rest)
      expect(stage.style.getPropertyValue('--cat-frame')).toBe(initial)
      expect(cat.style.transform).toBe(catX)
      expect(yarn.style.transform).toBe(ballX)
      await vi.runAllTimersAsync()
      await pet
      const owner = new AbortController()
      scene.reset()
      expect(stage.dataset.petRest).toBeUndefined()
      const next = live(scene, owner.signal, rest)
      expect(stage.dataset.pose).toBe(rest)
      expect(stage.style.getPropertyValue('--cat-frame')).toBe(initial)
      owner.abort()
      await expect(next).rejects.toBe(owner.signal.reason)
      expect(vi.getTimerCount()).toBe(0)
    })
  }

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
    expect(stage.dataset.turnFrom).toBe('right')
    // Resolve the pause, but replace the owner before its continuation runs.
    vi.advanceTimersToNextTimer()
    old.abort()
    scene.reset()
    expect(stage.dataset.turnFrom).toBeUndefined()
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

  it('keeps the visual turn origin fixed across the logical midpoint in both directions', async () => {
    const { stage, scene } = setup()
    const signal = new AbortController().signal
    for (const [to, from] of [[-1, 'right'], [1, 'left']] as const) {
      const turn = scene.face(to, signal)
      expect(stage.dataset.pose).toBe('turn')
      expect(stage.dataset.turnFrom).toBe(from)
      await vi.advanceTimersByTimeAsync(turnDuration / 2)
      expect(scene.direction).toBe(to)
      expect(stage.dataset.turnFrom).toBe(from)
      await vi.advanceTimersByTimeAsync(turnDuration / 2)
      await turn
      scene.pose('idle')
      expect(stage.dataset.turnFrom).toBeUndefined()
    }
  })
})
