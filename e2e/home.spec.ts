import { randomUUID } from 'node:crypto'
import type { Locator } from '@playwright/test'
import { Temporal } from '@js-temporal/polyfill'
import { emptyHomeActivityCounts } from '../shared/homeActivity'
import { ownerScopedStorageKey } from '../src/technicalNamespace'
import { NUVYN_DIARY_ACCESS_CAPABILITY_HEADER } from '../shared/technicalNamespace'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc } from './helpers/edit-program'
import { createPeriodExpense, ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'
import { selectWorkspace } from './helpers/workspace-navigation'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } })

test('Home keeps the all-projects entry when no project is pinned', async ({ page }) => {
  await page.goto('/')
  const projects = page.getByRole('region', { name: '项目', exact: true })
  await expect(projects.getByRole('list')).toHaveCount(0)
  await expect(projects.getByText('暂无置顶项目')).toBeVisible()
  await expect(projects.getByRole('link', { name: '新建项目' })).toHaveCount(0)
  const all = projects.getByRole('link', { name: '全部项目' })
  await expect(all).toBeVisible()
  await all.click()
  const list = page.getByRole('dialog', { name: '全部项目', exact: true })
  await expect(list.getByRole('button', { name: '新建项目', exact: true })).toBeVisible()
  await list.getByRole('button', { name: '新建项目', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '新建项目', exact: true })).toBeVisible()
})

test('Home hides the document scrollbar without disabling scroll or affecting other routes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const root = page.locator('html')
  await page.goto('/ledger')
  // The HTML load may finish before the lazy workspace route mounts.
  // Assert Ledger's settled, independently hidden scrollbar instead of
  // recording the transient default document style.
  await expect(page.getByTestId('ledger-page')).toBeVisible()
  await expect(root).toHaveClass(/\bledger-mode\b/)
  await expect(root).toHaveCSS('scrollbar-width', 'none')
  await page.locator('.navbar button:has(.brand-logo)').click()
  const home = page.getByRole('article', { name: 'HOME' })
  await home.waitFor()
  await expect(root).toHaveClass(/\bhome-mode\b/)
  const width = (await home.boundingBox())!.width
  await page.setViewportSize({ width: 1440, height: 400 })

  for (const theme of ['light', 'dark']) {
    if (await root.getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
    await expect(root).toHaveAttribute('data-theme', theme)
    const state = await home.evaluate(article => {
      const root = document.documentElement
      return {
        rootScrollbar: getComputedStyle(root).scrollbarWidth,
        bodyScrollbar: getComputedStyle(document.body).scrollbarWidth,
        hidesLegacyScrollbar: !CSS.supports('selector(::-webkit-scrollbar)')
          || getComputedStyle(root, '::-webkit-scrollbar').display === 'none',
        noGutter: root.clientWidth === innerWidth,
        noHorizontalOverflow: root.scrollWidth === root.clientWidth,
        width: article.getBoundingClientRect().width,
      }
    })
    expect(state).toMatchObject({
      rootScrollbar: 'none', bodyScrollbar: 'none', hidesLegacyScrollbar: true,
      noGutter: true, noHorizontalOverflow: true,
    })
    expect(state.width).toBeCloseTo(width)
  }

  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    window.scrollTo(0, 0)
  })
  await page.mouse.move(12, 200)
  await page.mouse.wheel(0, 120)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0)
  await page.keyboard.press('End')
  await expect.poll(() => page.evaluate(() => {
    const root = document.scrollingElement!
    return root.scrollHeight - root.clientHeight - root.scrollTop
  })).toBeLessThanOrEqual(1)

  await selectWorkspace(page, 'ledger')
  await expect(page).toHaveURL(/\/ledger(?:\/|$)/)
  await expect(home).toHaveCount(0)
  await expect(root).not.toHaveClass(/\bhome-mode\b/)
  await expect(root).toHaveClass(/\bledger-mode\b/)
  await expect(root).toHaveCSS('scrollbar-width', 'none')

  // Note uses the default scrollbar style. Verify Home's rule does not
  // leak into a workspace with a different document scrollbar policy.
  await selectWorkspace(page, 'note')
  await expect(root).not.toHaveClass(/\b(?:home|ledger)-mode\b/)
  await expect(root).toHaveCSS('scrollbar-width', 'thin')
  await expect(page.locator('body')).toHaveCSS('scrollbar-width', 'thin')
})

for (const width of [1280, 1440, 1920, 2560]) {
  test(`Home cat disclosure replaces navbar search and keeps chrome aligned at ${width}px`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('article', { name: 'HOME' }).waitFor()
    const root = page.locator('html')
    const header = page.locator('.home-page-heading')
    const stage = header.locator('.home-cat')
    const navbar = page.locator('.navbar')
    const controls = navbar.getByRole('group', { name: '小黑猫互动' })
    const themeButton = navbar.locator('.theme-toggle')
    const accountButton = navbar.locator('.ab-btn-account')
    const paw = controls.getByRole('button', { name: '互动选项' })
    const actions = page.locator('.cat-actions')

    await expect(navbar.locator('.nav-search')).toHaveCount(0)
    await expect(header.locator('.cat-controls')).toHaveCount(0)
    await expect(paw).toHaveAttribute('aria-expanded', 'false')
    await expect(controls.getByRole('button')).toHaveCount(1)
    await expect(actions).toBeHidden()

    for (const theme of ['light', 'dark']) {
      if (await root.getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
      await expect(root).toHaveAttribute('data-theme', theme)
      const boxes = () => Promise.all([paw.boundingBox(), themeButton.boundingBox(), accountButton.boundingBox(), header.boundingBox(), stage.boundingBox()])
      const original = await boxes()
      expect((await controls.boundingBox())!.width).toBe(28)
      expect(original[1]!.x - original[0]!.x).toBe(34)
      expect(original[0]!.y).toBe(original[1]!.y)
      await paw.click()
      await expect(paw).toHaveAttribute('aria-expanded', 'true')
      await expect(controls.getByRole('button')).toHaveCount(1)
      await expect(actions.getByRole('button')).toHaveCount(3)
      const metrics = await actions.getByRole('button').evaluateAll(buttons => buttons.map(button => {
        const svg = button.querySelector('svg')!
        const shape = svg.querySelector('[stroke-width]')!
        const box = svg.getBoundingClientRect()
        return {
          label: button.getAttribute('aria-label'),
          iconWidth: box.width, iconHeight: box.height,
          renderedStroke: Number(getComputedStyle(shape).strokeWidth.replace('px', '')) * box.width / 24,
          fill: shape.getAttribute('fill'),
          x: button.getBoundingClientRect().x,
          y: button.getBoundingClientRect().y,
          hitWidth: button.getBoundingClientRect().width,
        }
      }))
      expect(metrics.map(metric => metric.label)).toEqual(['抚摸', '喂食', '逗猫'])
      expect(new Set(metrics.map(metric => metric.x)).size).toBe(1)
      expect(metrics.map(metric => metric.y)).toEqual(metrics.map(metric => metric.y).sort((a, b) => a - b))
      expect(metrics[0]!.y).toBeGreaterThanOrEqual(original[0]!.y + original[0]!.height)
      expect((await controls.boundingBox())!.width).toBe(28)
      expect(new Set(metrics.map(metric => metric.hitWidth)).size).toBe(1)
      for (const metric of metrics) {
        expect(metric).toMatchObject({ iconWidth: 18, iconHeight: 18, renderedStroke: 1.5, fill: 'none' })
      }
      expect(await boxes()).toEqual(original)
      if (width === 1440) {
        await page.locator('#home-upcoming-title').hover()
        await expect(paw).toHaveCSS('outline-style', 'none')
        await expect(paw).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        await page.screenshot({ path: testInfo.outputPath(`home-${theme}-cat-expanded.png`), fullPage: true })
      }
      await paw.click()
      await expect(actions).toBeHidden()
      expect(await boxes()).toEqual(original)
      if (width === 1440) {
        await page.locator('#home-upcoming-title').hover()
        await expect(paw).toHaveCSS('outline-style', 'none')
        await expect(paw).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        await page.screenshot({ path: testInfo.outputPath(`home-${theme}-cat-collapsed.png`), fullPage: true })
      }
    }
  })
}

test('Home cat disclosure supports keyboard dismissal and resets on navigation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const stage = page.locator('.home-cat')
  const controls = page.getByRole('group', { name: '小黑猫互动' })
  const paw = controls.getByRole('button', { name: '互动选项' })
  const actions = page.locator('.cat-actions')
  const pet = actions.getByRole('button', { name: '抚摸' })
  await expect(paw).toHaveAttribute('aria-expanded', 'false')

  await paw.focus()
  await page.keyboard.press('Enter')
  await expect(pet).toBeFocused()
  await expect(pet).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Space')
  await expect(stage).toHaveAttribute('data-pose', 'petting')
  await expect(paw).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(actions).toBeHidden()
  await expect(paw).toBeFocused()
  await paw.press('Space')
  await expect(actions).toBeVisible()
  await page.locator('#home-upcoming-title').click()
  await expect(actions).toBeHidden()

  await paw.click()
  await selectWorkspace(page, 'ledger')
  await expect(stage).toHaveCount(0)
  await expect(controls).toHaveCount(0)
  await page.getByRole('button', { name: 'Nuvyn 首页', exact: true }).click()
  await expect(stage).toBeVisible()
  await expect(paw).toHaveAttribute('aria-expanded', 'false')
  await expect(controls.getByRole('button')).toHaveCount(1)
})

test('Home search shortcut is unavailable while Board retains search', async ({ page }) => {
  await page.goto('/')
  const navbar = page.locator('.navbar')
  const search = navbar.locator('.nav-search')
  const palette = page.getByRole('dialog', { name: /全局搜索|Global search/ })
  const request = () => page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'p', ctrlKey: true, bubbles: true, cancelable: true,
  })))
  await expect(navbar.locator('#home-cat-nav-controls .cat-controls')).toBeVisible()
  await expect(search).toHaveCount(0)
  expect(await request()).toBe(true)
  await expect(palette).toBeHidden()
  await page.goto('/projects')
  await expect(search).toHaveCount(0)
  await expect(navbar.locator('#home-cat-nav-controls')).toHaveCount(0)
  expect(await request()).toBe(true)
  await expect(palette).toBeHidden()
  await page.goto('/board')
  await expect(search).toBeVisible()
  await search.focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p')
  await expect(palette).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
})

test('Home cat skips unused animation downloads in reduced motion', async ({ page }, testInfo) => {
  const motion = /\/(rest|walk-smooth|run-smooth|sprint-smooth|turn|reaction-smooth)(?:-[^/]+)?\.webp$/
  const requests: string[] = []
  page.on('request', request => {
    if (request.resourceType() === 'image' && motion.test(new URL(request.url()).pathname)) requests.push(request.url())
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await expect(stage).toHaveClass(/feed-ready/)
  const strips = stage.locator('.cat-rest img, .cat-walk img, .cat-run img, .cat-sprint img, .cat-turn-frames img')
  await expect(strips).toHaveCount(0)
  expect(requests).toEqual([])
  expect(await stage.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
  await stage.screenshot({ path: testInfo.outputPath('reduced-after.png') })
  // The static atlas and meal art still support reduced-motion interactions.
  await stage.evaluate(el => {
    const observer = new MutationObserver(() => {
      if (el.dataset.pose !== 'eating') return
      el.setAttribute('data-test-static-meal', JSON.stringify({
        bowl: getComputedStyle(el.querySelector('.cat-bowl-track')!).visibility,
        animations: el.getAnimations({ subtree: true }).length,
      }))
      observer.disconnect()
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await page.getByRole('button', { name: '互动选项' }).click()
  await page.getByRole('button', { name: '喂食' }).click()
  await expect(stage).toHaveAttribute('data-test-static-meal', /bowl/)
  expect(JSON.parse((await stage.getAttribute('data-test-static-meal'))!)).toEqual({ bowl: 'visible', animations: 0 })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  expect(requests).toEqual([])
})

test('Home cat loads motion strips once when the browser preference enables animation', async ({ page }) => {
  const motion = /\/(rest|walk-smooth|run-smooth|sprint-smooth|turn|reaction-smooth)(?:-[^/]+)?\.webp$/
  const requests: string[] = []
  page.on('request', request => {
    if (request.resourceType() === 'image' && motion.test(new URL(request.url()).pathname)) requests.push(request.url())
  })
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const strips = stage.locator('.cat-rest img, .cat-walk img, .cat-run img, .cat-sprint img, .cat-turn-frames img')
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await expect(strips).toHaveCount(0)
  expect(requests).toEqual([])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(strips).toHaveCount(5)
  const ready = await strips.evaluateAll(async images => {
    await Promise.all(images.map(image => (image as HTMLImageElement).decode()))
    return images.every(image => (image as HTMLImageElement).naturalWidth > 0)
  })
  expect(ready).toBe(true)
  expect(requests).toHaveLength(5)
  expect(new Set(requests).size).toBe(5)
  expect(requests.some(url => url.includes('reaction-smooth'))).toBe(false)
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  await expect(stage.locator('.cat-rest img')).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await expect(stage.locator('.cat-rest img')).toBeHidden()
  expect(await stage.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  await expect(stage.locator('.cat-rest img')).toBeVisible()
  expect(requests).toHaveLength(5)
})

test.describe('Home cat delayed artwork', () => {
  test.use({ serviceWorkers: 'block' })

  test('Home cat activates a late walk strip only at the next gesture boundary', async ({ page }) => {
    let requests = 0
    let release!: () => void
    const delayed = new Promise<void>(resolve => { release = resolve })
    await page.route(/\/walk-smooth(?:-[^/]+)?\.webp(?:\?.*)?$/, async route => {
      if (new URL(route.request().url()).searchParams.has('import')) return route.continue()
      requests++
      await delayed
      return route.continue()
    })
    await page.addInitScript(() => {
      let draws = 0
      Math.random = () => {
        const index = draws++
        if (index === 0) queueMicrotask(() => { draws = 0 })
        return index === 1 ? .95 : .55
      }
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('article', { name: 'HOME' }).waitFor()
    const stage = page.locator('.home-cat')
    const drawing = stage.locator('.cat-drawing')
    const strip = stage.locator('.cat-walk img')
    try {
      await expect(stage).toHaveAttribute('data-pose', 'static')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      const track = await page.waitForFunction(() => {
        const motion = document.querySelector('.home-cat[data-pose="walk"] .cat-track')?.getAnimations()[0]
        if (!motion || typeof motion.currentTime !== 'number' || motion.currentTime < 120) return false
        // Retain the genuine in-flight pose while its real image response
        // is released, so cloud speed cannot turn this into an idle load.
        motion.pause()
        return motion
      }, undefined, { timeout: 7000, polling: 'raf' })
      expect(requests).toBe(1)
      await expect(stage.locator('.cat-sprite')).toBeVisible()
      await expect(drawing).not.toHaveClass(/walk-ready/)
      release()
      await expect.poll(() => strip.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(48 * 106)
      await expect(stage).toHaveAttribute('data-pose', 'walk')
      await expect(drawing).not.toHaveClass(/walk-ready/)
      await expect(strip).toBeHidden()
      await expect(stage.locator('.cat-sprite')).toBeVisible()
      // Complete the genuine native track; its finished promise performs
      // the real pose handoff. The asset boundary is deterministic even
      // when a busy browser cannot advance 4s of animation in real time.
      await track.evaluate(animation => { if (animation) animation.finish() })
      await track.dispose()
      await expect(stage).toHaveAttribute('data-pose', 'idle')
      await expect(drawing).toHaveClass(/walk-ready/)

      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(stage).toHaveAttribute('data-pose', 'static')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      const started = await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>('.home-cat[data-pose="walk"] .cat-walk img')
        const motion = image?.closest('.cat-track')?.getAnimations()[0]
        if (!image?.offsetWidth || !motion || image.getAnimations().length !== 2) return false
        return { track: Number(motion.currentTime), frames: image.getAnimations().map(animation => Number(animation.currentTime)) }
      }, undefined, { timeout: 7000, polling: 'raf' })
      const next = await started.jsonValue()
      await started.dispose()
      if (!next) throw new Error('The next loaded walk did not start')
      for (const frame of next.frames) expect(Math.abs(frame - next.track)).toBeLessThanOrEqual(34)
      expect(requests).toBe(1)
    } finally {
      release()
    }
  })
})

test('Home cat stops autonomous movement at keyboard focus and resumes after Tab leaves', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .55 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const cat = stage.getByRole('button', { name: '抚摸小猫', exact: true })
  const ball = stage.getByRole('button', { name: /^毛线球：/ })
  const track = stage.locator('.cat-track')
  await expect(stage).toHaveAttribute('data-pose', 'static')
  // Establish keyboard modality outside the scene, then focus a genuinely
  // moving actor. Tab between the actual adjacent direct controls below.
  await page.keyboard.press('Tab')
  await page.locator('.theme-toggle').focus()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.waitForFunction(() => !!document.querySelector('.home-cat[data-pose="walk"] .cat-track')?.getAnimations()[0],
    undefined, { timeout: 7000, polling: 'raf' })
  await cat.focus()
  await expect(cat).toBeFocused()
  expect(await cat.evaluate(el => el.matches(':focus-visible'))).toBe(true)
  await expect(stage).toHaveAttribute('data-pose', 'static')
  expect(await track.evaluate(el => el.getAnimations().length)).toBe(0)
  const still = await track.evaluate(async el => {
    const samples: number[] = []
    for (let i = 0; i < 12; i++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      samples.push(el.getBoundingClientRect().x)
    }
    return Math.max(...samples) - Math.min(...samples)
  })
  expect(still).toBeLessThan(.5)
  const before = (await track.boundingBox())!
  await cat.press('ArrowRight')
  expect((await track.boundingBox())!.x).toBeCloseTo(before.x + 24, 0)
  await expect(cat).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(ball).toBeFocused()
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await page.keyboard.press('Tab')
  await expect(ball).not.toBeFocused()
  const moving = await page.waitForFunction(() => !!document.querySelector('.home-cat[data-pose="walk"] .cat-track')?.getAnimations()[0],
    undefined, { timeout: 7000, polling: 'raf' })
  expect(await moving.jsonValue()).toBe(true)
  await moving.dispose()
})

test('Home cat keeps the focused yarn visible through its usual autonomous sleep interval', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .65 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const cat = stage.getByRole('button', { name: '抚摸小猫', exact: true })
  const ball = stage.getByRole('button', { name: /^毛线球：/ })
  const track = stage.locator('.cat-ball-track')
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await page.keyboard.press('Tab')
  await cat.focus()
  await page.keyboard.press('Tab')
  await expect(ball).toBeFocused()
  expect(await ball.evaluate(el => el.matches(':focus-visible'))).toBe(true)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const observed = await stage.evaluate(async el => {
    const hit = el.querySelector('.cat-ball-hit')!
    const ball = el.querySelector('.cat-ball-track')!
    const x = ball.getBoundingClientRect().x
    const started = performance.now()
    let focusLost = false, hidden = false, embedded = false, active = false, displacement = 0, samples = 0
    // Sample actual browser frames across the full initial idle period.
    // The deterministic seed ordinarily makes the kitten sleep on the yarn.
    while (performance.now() - started < 7000) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      focusLost ||= document.activeElement !== hit
      hidden ||= getComputedStyle(hit).visibility !== 'visible'
      embedded ||= el.hasAttribute('data-embedded-yarn')
      active ||= el.querySelector('.cat-track')!.getAnimations().length > 0
      displacement = Math.max(displacement, Math.abs(ball.getBoundingClientRect().x - x))
      samples++
    }
    return { focusLost, hidden, embedded, active, displacement, samples }
  })
  expect(observed.samples).toBeGreaterThan(2)
  expect(observed).toMatchObject({ focusLost: false, hidden: false, embedded: false, active: false, displacement: 0 })
  const before = (await track.boundingBox())!
  await ball.press('ArrowRight')
  expect((await track.boundingBox())!.x).toBeCloseTo(before.x + 24, 0)
  await expect(ball).toBeFocused()
  await expect(stage).not.toHaveAttribute('data-embedded-yarn')
})

test('Home cat notices a nearby pointer and returns from the front glance without following the user', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const stage = page.locator('.home-cat')
  const cat = stage.locator('.cat-track')
  const yarn = stage.locator('.cat-ball-track')
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  await expect(stage.locator('.cat-drawing')).toHaveClass(/turn-ready/)
  const original = (await cat.boundingBox())!
  const ball = (await yarn.boundingBox())!
  await stage.evaluate(el => {
    const observer = new MutationObserver(() => {
      // Capture the transient pose and geometry in the same browser frame,
      // rather than relying on several driver round trips during a short glance.
      if (el.dataset.pose === 'watch') {
        const frames = el.querySelector<HTMLElement>('.cat-turn-frames img')!
        const rect = (selector: string) => {
          const { x, y, width, height } = el.querySelector(selector)!.getBoundingClientRect()
          return { x, y, width, height }
        }
        el.setAttribute('data-test-watch', JSON.stringify({
          animation: getComputedStyle(frames).animationName,
          visible: frames.getBoundingClientRect().height > 0,
          actor: rect('.cat-track'),
          yarn: rect('.cat-ball-track'),
        }))
      }
      if (el.dataset.pose === 'watch-return') {
        el.setAttribute('data-test-watch-return', 'true')
        observer.disconnect()
      }
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await page.mouse.move(original.x + original.width / 2, original.y + 20)
  await expect(stage).toHaveAttribute('data-test-watch', /cat-watch-front/)
  const glance = JSON.parse((await stage.getAttribute('data-test-watch'))!)
  expect(glance.visible).toBe(true)
  expect(glance.animation).toMatch(/^cat-watch-front/)
  expect(glance.actor).toEqual(original)
  expect(glance.yarn).toEqual(ball)
  await page.mouse.move(original.x + original.width / 2, original.y + original.height + 12)
  await expect(stage).toHaveAttribute('data-test-watch-return', 'true')
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  expect(await cat.boundingBox()).toEqual(original)
  expect(await yarn.boundingBox()).toEqual(ball)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await page.mouse.move(original.x + original.width / 2, original.y + 20)
  expect(await stage.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
})

test('Home cat turns toward the nearby side pointer without changing its ground position', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const stage = page.locator('.home-cat')
  const cat = stage.locator('.cat-track')
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  const original = (await cat.boundingBox())!
  await page.mouse.move(original.x + 8, original.y + 20)
  await expect(stage).toHaveAttribute('data-facing', 'left')
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  expect(await cat.boundingBox()).toEqual(original)
  await page.mouse.move(original.x + 8, original.y + original.height + 12)
  expect(await cat.boundingBox()).toEqual(original)
})

test('Home cat atlas preserves the aspect ratio of every sprite cell', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  // Authentication and lazy Home mounting are separate from sprite playback.
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const sprite = page.locator('.home-cat .cat-sprite')
  await expect(sprite).toBeVisible()
  const geometry = await sprite.evaluate(async element => {
    const style = getComputedStyle(element)
    const image = new Image()
    image.src = style.backgroundImage.slice(5, -2)
    await image.decode()
    const [width, height] = style.backgroundSize.split(' ')
    const renderedWidth = parseFloat(width!)
    const renderedHeight = !height || height === 'auto'
      ? renderedWidth * image.naturalHeight / image.naturalWidth
      : parseFloat(height)
    return {
      width: renderedWidth,
      height: renderedHeight,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
    }
  })
  expect(geometry.width / 4).toBe(96)
  expect(geometry.height / (geometry.naturalHeight / 96)).toBe(48)
  expect(geometry.naturalWidth / 4).toBe(192)
})

test('Home cat rests with grounded full-body frames, gentle blinking and seated idle', async ({ page }, testInfo) => {
  await page.addInitScript(() => { Math.random = () => .31 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  // Authentication and lazy Home mounting are separate from sprite playback.
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const cat = stage.locator('.cat-track')
  const strip = stage.locator('.cat-rest img')
  // Sample the idle loop and actor geometry in one browser frame. A
  // separately awaited idle assertion can go stale when the cat sits down.
  const observed = await page.waitForFunction(() => {
    const element = document.querySelector('.home-cat[data-pose="idle"]')
    const image = element?.querySelector<HTMLImageElement>('.cat-rest img')
    const animation = image?.getAnimations()[0]
    if (!image?.complete || !image.clientWidth || !image.naturalWidth || !animation) return false
    const styles = getComputedStyle(image)
    const elapsed = animation.currentTime
    const duration = Number(animation.effect!.getTiming().duration)
    const frames = [0, 12, 30, 47].map(i => {
      animation.currentTime = (i + .5) * duration / 48
      return Math.abs(new DOMMatrixReadOnly(getComputedStyle(image).transform).m41 / 96)
    })
    animation.currentTime = elapsed
    const box = (el: Element) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    }
    return {
      width: image.naturalWidth, height: image.naturalHeight, frames, duration,
      timing: styles.animationTimingFunction,
      original: box(element!.querySelector('.cat-track')!),
      ballPosition: box(element!.querySelector('.cat-ball-track')!),
    }
  }, undefined, { polling: 'raf' })
  const playback = await observed.jsonValue()
  if (!playback) throw new Error('Idle rest animation was not observed')
  const ball = stage.locator('.cat-ball-track')
  const { original, ballPosition } = playback
  expect(playback.width).toBe(192 * 48)
  expect(playback.height).toBe(96 * 4)
  expect(playback.frames).toEqual([0, 12, 30, 47])
  expect(playback.duration).toBe(3600)
  expect(playback.timing).toContain('steps(48')
  await expect(stage).toHaveAttribute('data-pose', 'sit', { timeout: 7000 })
  await expect(strip).toHaveCSS('top', '-48px')
  await expect(strip).toHaveCSS('animation-duration', '4.2s')
  expect(await cat.boundingBox()).toEqual(original)
  expect(await ball.boundingBox()).toEqual(ballPosition)
  await expect(stage).not.toHaveAttribute('data-embedded-yarn', 'true')
  await cat.screenshot({ path: testInfo.outputPath('seated.png') })
  const root = page.locator('html')
  if (await root.getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await expect(stage).toHaveAttribute('data-pose', 'sit')
  await expect(stage.locator('.cat-drawing')).toHaveCSS('filter', /drop-shadow/)
  await cat.screenshot({ path: testInfo.outputPath('seated-dark.png') })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await expect(strip).toBeHidden()
  expect(await stage.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
})

test('Home cat sleeps without pulling distant yarn and responds calmly to petting', async ({ page }, testInfo) => {
  await page.addInitScript(() => { Math.random = () => .65 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  // Authentication and lazy Home mounting are separate from sprite playback.
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const ball = stage.getByRole('button', { name: /^毛线球：/ })
  const cat = stage.locator('.cat-track')
  const original = await cat.boundingBox()
  await ball.focus()
  for (let i = 0; i < 8; i++) await ball.press('ArrowRight')
  const distant = await stage.locator('.cat-ball-track').boundingBox()
  // Keyboard focus intentionally freezes autonomous motion. Release it once
  // the yarn has been placed, so the sleep scenario actually permits idling.
  await ball.blur()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(stage).toHaveAttribute('data-pose', 'nap', { timeout: 8000 })
  const strip = stage.locator('.cat-rest img')
  await expect(strip).toBeVisible()
  await expect(strip).toHaveCSS('top', '-96px')
  await expect(strip).toHaveCSS('animation-duration', '4.8s')
  await expect(stage.locator('.cat-ball')).toBeVisible()
  expect(await cat.boundingBox()).toEqual(original)
  expect(await stage.locator('.cat-ball-track').boundingBox()).toEqual(distant)
  await cat.screenshot({ path: testInfo.outputPath('nap.png') })
  // Petting now preserves a grounded resting posture rather than waking the
  // cat into a standing sprite. Capture the short reaction in one frame.
  await stage.evaluate(el => {
    const observer = new MutationObserver(() => {
      if (el.dataset.pose !== 'petting') return
      const image = el.querySelector('.cat-rest img')!
      const { x, y, width, height } = el.querySelector('.cat-track')!.getBoundingClientRect()
      el.setAttribute('data-test-nap-petting', JSON.stringify({
        rest: el.dataset.petRest, row: getComputedStyle(image).top,
        visible: image.getBoundingClientRect().height > 0, track: { x, y, width, height },
      }))
      observer.disconnect()
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await stage.getByRole('button', { name: '抚摸小猫', exact: true }).click()
  await expect(stage).toHaveAttribute('data-test-nap-petting', /nap/)
  expect(JSON.parse((await stage.getAttribute('data-test-nap-petting'))!))
    .toEqual({ rest: 'nap', row: '-96px', visible: true, track: original })
  await expect(stage).toHaveAttribute('data-pose', 'nap')
  expect(await stage.locator('.cat-ball-track').boundingBox()).toEqual(distant)
  expect(await cat.boundingBox()).toEqual(original)
})

test('Home cat runs with the complete frame strip and a stride-timed loop', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .9 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const stage = page.locator('.home-cat')
  // A short lane exercises normal running. The full-width lane can sprint.
  await stage.evaluate(el => { el.style.flex = '0 0 214px' })
  const strip = stage.locator('.cat-run img')
  // Capture the active sprite and native travel atomically in the same frame.
  const observed = await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('.home-cat[data-pose="run"] .cat-run img')
    const travel = image?.closest('.cat-track')?.getAnimations()[0]?.effect
    if (!image?.clientWidth || !image.naturalWidth || !travel) return false
    const style = getComputedStyle(image)
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      frameWidth: image.clientWidth / 32,
      frameHeight: image.clientHeight,
      timing: style.animationTimingFunction,
      duration: parseFloat(style.animationDuration) * 1000,
      stride: parseFloat(style.getPropertyValue('--cat-period')),
      iterations: Number(style.animationIterationCount),
      travelDuration: Number(travel.getTiming().duration),
    }
  }, undefined, { polling: 'raf', timeout: 8000 })
  const playback = await observed.jsonValue()
  if (!playback) throw new Error('Run animation was not observed')
  expect(playback.iterations * playback.stride).toBeCloseTo(playback.travelDuration, 0)
  expect(playback.width).toBe(32 * 192)
  expect(playback.height).toBe(96)
  expect(playback.frameWidth).toBe(96)
  expect(playback.frameHeight).toBe(48)
  expect(playback.timing).toContain('steps(32')
  expect(playback.duration).toBeCloseTo(playback.stride, 0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await expect(strip).toBeHidden()

  // Transparent padding can hide a size change even when all the CSS boxes match.
  const { idle, run } = await stage.evaluate(async element => {
    const style = getComputedStyle(element.querySelector('.cat-sprite')!)
    const atlas = new Image()
    atlas.src = style.backgroundImage.slice(5, -2)
    const strip = element.querySelector<HTMLImageElement>('.cat-run img')!
    await Promise.all([atlas.decode(), strip.decode()])
    const canvas = document.createElement('canvas')
    canvas.width = 192
    canvas.height = 96
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    function measure(image: HTMLImageElement, x: number, y: number) {
      ctx.clearRect(0, 0, 192, 96)
      ctx.drawImage(image, -x, -y)
      const { data } = ctx.getImageData(0, 0, 192, 96)
      let area = 0
      let bottom = 0
      for (let i = 3; i < data.length; i += 4) {
        if (data[i]! < 128) continue
        area++
        bottom = Math.floor(i / (4 * 192))
      }
      return { area, bottom }
    }
    return {
      idle: measure(atlas, -2 * parseFloat(style.backgroundPositionX), -2 * parseFloat(style.backgroundPositionY)),
      run: Array.from({ length: 32 }, (_, i) => measure(strip, i * 192, 0)),
    }
  })
  for (const frame of run) {
    expect(frame.area / idle.area).toBeGreaterThan(.9)
    expect(frame.area / idle.area).toBeLessThan(1.1)
  }
  for (const contact of [run[0]!, run[30]!, run[31]!]) {
    expect(Math.abs(contact.bottom - idle.bottom)).toBeLessThanOrEqual(2)
  }
})

test('Home cat sprints at the same head and body scale without shrinking or clipping', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .9 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const stage = page.locator('.home-cat')
  // The sprint is brief: capture the rendered strip and the running native
  // travel in the same browser frame, rather than several locator round trips.
  const playback = await (await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('.home-cat[data-pose="sprint"] .cat-sprint img')
    if (!image?.complete || !image.clientWidth || !image.naturalWidth) return false
    const travel = image.closest('.cat-track')!.getAnimations()[0]?.effect as KeyframeEffect | undefined
    if (!travel) return false
    const style = getComputedStyle(image)
    const positions = travel.getKeyframes().map(frame => new DOMMatrixReadOnly(String(frame.transform)).m41)
    const drawing = image.closest('.cat-drawing')!
    const visibleAccents = Array.from(drawing.querySelectorAll('.cat-effect')).filter(el => getComputedStyle(el).display !== 'none').length
    return {
      width: image.naturalWidth, height: image.naturalHeight, slotWidth: image.clientWidth / 32,
      slotHeight: image.clientHeight, steps: style.animationTimingFunction,
      duration: Number(travel.getTiming().duration), distance: Math.abs(positions.at(-1)! - positions[0]!),
      period: parseFloat(style.animationDuration) * 1000,
      iterations: Number(style.animationIterationCount),
      visibleAccents,
    }
  }, undefined, { polling: 'raf', timeout: 8000 })).jsonValue()
  expect(playback).toBeTruthy()
  if (!playback) throw new Error('Sprint animation was not observed')
  expect(playback).toMatchObject({ width: 6144, height: 96, slotWidth: 96, slotHeight: 48 })
  expect(playback.steps).toContain('steps(32')
  expect(playback.distance / playback.duration).toBeGreaterThanOrEqual(.28)
  expect(playback.distance / playback.duration).toBeLessThanOrEqual(.35 + 1e-10)
  expect(playback.period).toBeGreaterThanOrEqual(270)
  expect(playback.duration / playback.period).toBeCloseTo(Math.round(playback.duration / playback.period))
  expect(playback.iterations * playback.period).toBeCloseTo(playback.duration, 0)
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  expect(playback.visibleAccents).toBe(0)
  await expect(stage.locator('.cat-dust, .cat-speed-lines')).toHaveCount(0)
  await expect(stage.locator('.cat-ground')).toBeVisible()
  const { idle, sprint } = await stage.evaluate(async el => {
    const atlas = new Image()
    atlas.src = getComputedStyle(el.querySelector('.cat-sprite')!).backgroundImage.slice(5, -2)
    const strip = el.querySelector<HTMLImageElement>('.cat-sprint img')!
    await Promise.all([atlas.decode(), strip.decode()])
    const canvas = document.createElement('canvas')
    canvas.width = 192
    canvas.height = 96
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    function measure(image: HTMLImageElement, x: number) {
      ctx.clearRect(0, 0, 192, 96)
      ctx.drawImage(image, -x, 0)
      const { data } = ctx.getImageData(0, 0, 192, 96)
      let area = 0, left = 192, right = 0, top = 96, bottom = 0, eyeTop = 96, eyeBottom = 0, eyeLeft = 192, eyeRight = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! < 128) continue
        const px = (i / 4) % 192, py = Math.floor(i / (4 * 192))
        area++
        left = Math.min(left, px)
        right = Math.max(right, px)
        top = Math.min(top, py)
        bottom = Math.max(bottom, py)
        if ((data[i]! + data[i + 1]! + data[i + 2]!) / 3 > 145) {
          eyeTop = Math.min(eyeTop, py)
          eyeBottom = Math.max(eyeBottom, py)
          eyeLeft = Math.min(eyeLeft, px)
          eyeRight = Math.max(eyeRight, px)
        }
      }
      return { area, left, right, top, bottom, height: bottom - top + 1, eyeHeight: eyeBottom - eyeTop + 1, eyeWidth: eyeRight - eyeLeft + 1, eyeCenterX: (eyeLeft + eyeRight) / 2 }
    }
    return { idle: measure(atlas, 0), sprint: Array.from({ length: 32 }, (_, i) => measure(strip, i * 192)) }
  })
  for (const frame of sprint) {
    // The running silhouette may extend, but the body must remain compact
    // and the visible head scale must match the standing pose.
    expect(frame.area / idle.area).toBeGreaterThan(1)
    expect(frame.area / idle.area).toBeLessThan(1.3)
    // A gathered or airborne kitten can be shorter than a standing kitten.
    // Head size still has the same lower bound; grounded endpoint heights
    // are checked separately to prevent the old apparent shrink on stopping.
    expect(frame.height / idle.height).toBeGreaterThan(.85)
    expect(frame.height / idle.height).toBeLessThan(1.15)
    expect(frame.eyeHeight / idle.eyeHeight).toBeGreaterThanOrEqual(.85)
    expect(frame.eyeHeight / idle.eyeHeight).toBeLessThanOrEqual(1.15)
    expect(frame.eyeWidth / idle.eyeWidth).toBeGreaterThanOrEqual(.8)
    expect(frame.eyeWidth / idle.eyeWidth).toBeLessThanOrEqual(1.15)
    // A sprint may lower the head, but its X anchor should not visibly jump
    // when the actor changes from idle to the sprint and plants its paws.
    expect(Math.abs(frame.eyeCenterX - idle.eyeCenterX)).toBeLessThanOrEqual(5)
    expect(frame.left).toBeGreaterThan(0)
    expect(frame.right).toBeLessThan(191)
  }
  for (const contact of [sprint[0]!, sprint[30]!, sprint[31]!]) {
    expect(Math.abs(contact.bottom - idle.bottom)).toBeLessThanOrEqual(2)
    expect(contact.height / idle.height).toBeGreaterThan(.9)
  }
})

test('Home cat sprints near 130px at the intended speed and lands without running in place', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .9 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const stage = page.locator('.home-cat')
  // 239px lane minus the 96px actor gives a 143px limit. The deterministic
  // target selection produces 17 + .9 * (143 - 17) = 130.4px.
  await stage.evaluate(el => { el.style.flex = '0 0 239px' })
  const result = await stage.evaluate(async el => {
    const track = el.querySelector<HTMLElement>('.cat-track')!
    const image = el.querySelector<HTMLImageElement>('.cat-sprint img')!
    const position = () => new DOMMatrixReadOnly(getComputedStyle(track).transform).m41
    const samples: { time: number; x: number }[] = []
    let playback: { distance: number; duration: number; period: number; timing: string; target: number } | undefined
    const deadline = performance.now() + 8000
    while (performance.now() < deadline) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const travel = track.getAnimations()[0]
      if (el.dataset.pose === 'sprint' && image.complete && image.clientWidth && travel?.effect) {
        const effect = travel.effect as KeyframeEffect
        const duration = Number(effect.getTiming().duration)
        if (!playback) {
          const positions = effect.getKeyframes().map(frame => new DOMMatrixReadOnly(String(frame.transform)).m41)
          const target = positions.at(-1)!
          const css = getComputedStyle(image)
          playback = { distance: Math.abs(target - positions[0]!), duration,
            period: parseFloat(css.animationDuration) * 1000, timing: css.animationTimingFunction, target }
        }
        if (typeof travel.currentTime === 'number') samples.push({ time: travel.currentTime, x: position() })
      } else if (playback && el.dataset.pose !== 'sprint') {
        return { playback, samples, finalPose: el.dataset.pose, finalX: position(), running: track.getAnimations().length }
      }
    }
    throw new Error('Boundary sprint did not complete')
  })
  expect(result.playback.distance).toBeGreaterThanOrEqual(130)
  expect(result.playback.distance).toBeLessThan(132)
  expect(result.playback.timing).toContain('steps(32')
  expect(result.playback.period).toBeGreaterThanOrEqual(270)
  expect(result.playback.duration / result.playback.period).toBeCloseTo(1)
  expect(result.playback.distance / result.playback.duration).toBeGreaterThanOrEqual(.28)
  expect(result.playback.distance / result.playback.duration).toBeLessThanOrEqual(.35 + 1e-10)
  expect(result.samples.length).toBeGreaterThan(2)
  const first = result.samples[0]!, last = result.samples.at(-1)!
  expect(last.time - first.time).toBeGreaterThan(100)
  const actualSpeed = Math.abs(last.x - first.x) / (last.time - first.time)
  expect(actualSpeed).toBeCloseTo(result.playback.distance / result.playback.duration, 2)
  expect(result.finalPose).toBe('idle')
  expect(result.finalX).toBeCloseTo(result.playback.target, 1)
  expect(result.running).toBe(0)
  await expect(stage.locator('.cat-sprint img')).toBeHidden()
})

test('Home cat moves independently of yarn through the full walk cycle', async ({ page }) => {
  await page.addInitScript(() => {
    // Select Walk, then a sufficiently long target to exercise the opening
    // and the entire four-stride steady loop without cheating its end time.
    let draws = 0
    Math.random = () => {
      const index = draws++
      if (index === 0) queueMicrotask(() => { draws = 0 })
      return index === 1 ? .95 : .55
    }
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const header = page.locator('.home-page-heading')
  const stage = header.locator('.home-cat')
  const cat = stage.locator('.cat-track')
  const yarn = stage.locator('.cat-ball-track')
  await expect(page.getByRole('heading', { level: 1, name: 'HOME' })).toHaveClass('sr-only')
  await expect(stage).not.toHaveAttribute('aria-hidden', 'true')
  await expect(stage.getByRole('button', { name: '抚摸小猫', exact: true })).toBeVisible()
  await expect(stage.getByRole('button', { name: /^毛线球：/ })).toBeVisible()
  await expect(cat.locator('.cat-sprite')).toHaveCount(1)
  await expect.poll(() => cat.locator('.cat-sprite').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('poses')
  const initialCat = await cat.boundingBox()
  const initialYarn = await yarn.boundingBox()
  const initialHeader = await header.boundingBox()

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const observed = await page.waitForFunction(() => {
    const el = document.querySelector<HTMLImageElement>('.home-cat[data-pose="walk"] .cat-walk img')
    if (!el?.offsetWidth || !el.naturalWidth) return false
    const [start, loop] = el.getAnimations()
    if (!start || !loop) return false
    const period = parseFloat(getComputedStyle(el).getPropertyValue('--cat-period'))
    const width = el.parentElement!.clientWidth
    const animations = [start, loop]
    const elapsed = animations.map(animation => animation.currentTime)
    const travel = el.closest('.cat-track')!.getAnimations()[0]?.effect
    const planned = Number(travel?.getTiming().duration)
    const scheduled = animations.reduce((sum, animation) => {
      const timing = animation.effect!.getTiming()
      return sum + timing.iterations * Number(timing.duration)
    }, 0)
    // Sample the center of each frame, including the first loop boundary.
    const frames = Array.from({ length: 49 }, (_, index) => {
      for (const animation of animations) {
        animation.pause()
        animation.currentTime = (index + .5) * period / 8
      }
      return Math.abs(new DOMMatrixReadOnly(getComputedStyle(el).transform).m41 / width)
    })
    animations.forEach((animation, i) => { animation.currentTime = elapsed[i]!; animation.play() })
    const fallback = [...el.closest('.cat-track')!.querySelectorAll('.cat-sprite, .cat-detail')]
      .filter(node => getComputedStyle(node).display !== 'none' && node.getBoundingClientRect().width > 0).length
    return { frames, planned, scheduled, natural: [el.naturalWidth, el.naturalHeight], fallback }
  }, undefined, { timeout: 7000, polling: 'raf' })
  const frames = await observed.jsonValue()
  await observed.dispose()
  expect(frames.fallback).toBe(0)
  expect(frames.scheduled).toBeCloseTo(frames.planned, 0)
  for (const [index, frame] of frames.frames.entries()) expect(frame).toBeCloseTo(index === 48 ? 16 : index)
  expect(frames.natural).toEqual([48 * 106, 96])
  await expect.poll(async () => (await cat.boundingBox())!.x - initialCat!.x).toBeGreaterThan(8)
  expect(await yarn.boundingBox()).toEqual(initialYarn)
  expect(await header.boundingBox()).toEqual(initialHeader)
})

test('Home cat stops safely on resize, visibility or reduced motion', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .55 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const cat = stage.locator('.cat-track')
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const moving = await page.waitForFunction(() => {
    const motion = document.querySelector('.home-cat[data-pose="walk"] .cat-track')?.getAnimations()[0]
    if (!motion) return false
    // Prevent natural completion from masking a missing pause/cleanup.
    motion.pause()
    return motion
  }, undefined, { timeout: 7000, polling: 'raf' })
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await expect.poll(() => stage.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0)
  expect(await moving.evaluate(animation => animation.playState)).toBe('idle')
  await moving.dispose()
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(stage).toHaveAttribute('data-pose', 'idle')

  await page.setViewportSize({ width: 760, height: 850 })
  const inBounds = () => stage.evaluate(el => {
    const track = el.getBoundingClientRect()
    const header = el.parentElement!.getBoundingClientRect()
    return track.right <= header.right && [...el.children].every(child => {
      const b = child.getBoundingClientRect()
      return b.left >= track.left - .5 && b.right <= track.right + .5
    })
  })
  await expect.poll(inBounds).toBe(true)
  await page.setViewportSize({ width: 760, height: 230 })
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await expect.poll(() => stage.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0)
  if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
  await expect.poll(() => cat.locator('.cat-sprite').evaluate(sprite => getComputedStyle(sprite).filter)).toContain('drop-shadow')
  expect(await inBounds()).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.goto('/projects')
  await expect(stage).toHaveCount(0)
})

test('Home cat yawns without additional objects without moving the track or hiding the yarn', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .75 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await stage.evaluate(async el => {
    const sprite = el.querySelector<HTMLElement>('.cat-sprite')!
    const cat = el.querySelector('.cat-track')!
    const box = (node: Element) => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }
    const initial = box(cat)
    const image = new Image()
    image.src = getComputedStyle(sprite).backgroundImage.slice(5, -2)
    await image.decode()
    const observer = new MutationObserver(() => {
      if (el.dataset.pose !== 'yawn') return
      const style = getComputedStyle(sprite)
      const [x, y] = style.backgroundPosition.split(' ').map(parseFloat)
      const [width, height] = style.backgroundSize.split(' ')
      const w = parseFloat(width!)
      const h = !height || height === 'auto' ? w * image.naturalHeight / image.naturalWidth : parseFloat(height)
      const ball = el.querySelector('.cat-ball')!
      el.setAttribute('data-test-yawn', JSON.stringify({
        fits: image.naturalWidth === w * 2 && image.naturalHeight === h * 2 &&
          -x! + sprite.clientWidth <= w && -y! + sprite.clientHeight <= h,
        initial, actual: box(cat),
        yarnVisible: getComputedStyle(ball).visibility === 'visible' && ball.getBoundingClientRect().width > 0,
      }))
      observer.disconnect()
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(stage).toHaveAttribute('data-test-yawn', /yarnVisible/, { timeout: 7000 })
  const result = JSON.parse((await stage.getAttribute('data-test-yawn'))!)
  expect(result.fits).toBe(true)
  expect(result.actual).toEqual(result.initial)
  expect(result.yarnVisible).toBe(true)
})

test('Home cat pets in place without shifting the actor', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const cat = scene.locator('.cat-track')
  const hand = page.getByRole('button', { name: '抚摸', exact: true })
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(page.locator('.home-page-heading time')).toHaveCount(0)
  await page.getByRole('button', { name: '互动选项' }).click()
  await hand.evaluate(button => {
    button.addEventListener('click', () => {
      queueMicrotask(() => {
        const scene = document.querySelector('.home-cat')!
        scene.setAttribute('data-test-pet-first', JSON.stringify({
          pose: scene.getAttribute('data-pose'),
          x: scene.querySelector('.cat-track')!.getBoundingClientRect().x,
        }))
      })
    }, { once: true })
  })
  await hand.click()
  await expect(scene).toHaveAttribute('data-test-pet-first', /petting/)
  const first = JSON.parse((await scene.getAttribute('data-test-pet-first'))!)
  expect(first.pose).toBe('petting')
  await hand.click()
  await expect.poll(async () => (await cat.boundingBox())!.x).toBe(first.x)
  await expect(scene).toHaveAttribute('data-pose', 'idle')
})

test('Home cat feeds with a suspended bowl and bounded meal', async ({ page }, testInfo) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const controls = page.getByRole('group', { name: '小黑猫互动' })
  const actions = page.locator('.cat-actions')
  const fish = actions.getByRole('button', { name: '喂食' })
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(page.locator('.home-page-heading time')).toHaveCount(0)
  await controls.getByRole('button', { name: '互动选项' }).click()

  await fish.hover()
  await page.mouse.down()
  await expect(scene).toHaveAttribute('data-pose', 'begging')
  await expect(scene.locator('.cat-drawing')).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)')
  const bowl = scene.locator('.cat-bowl-track')
  await expect(bowl).toBeVisible()
  const raised = (await bowl.boundingBox())!
  const sceneBounds = (await scene.boundingBox())!
  expect(raised.y + raised.height).toBeLessThan(sceneBounds.y + sceneBounds.height - 10)
  await expect(scene).toHaveAttribute('data-facing', 'right')
  await scene.screenshot({ path: testInfo.outputPath('bowl-held.png') })
  // Observe the native fall itself rather than assuming a later ground
  // position proves the motion was animated. Capture in the release turn.
  await scene.evaluate(el => {
    const captureMeal = () => {
      if (el.dataset.pose !== 'eating' || el.hasAttribute('data-test-meal-frames')) return
      const sprite = el.querySelector<HTMLImageElement>('.cat-feed img')!
      const width = sprite.parentElement!.clientWidth
      const animation = sprite.getAnimations()[0]
      if (!width || !animation) { requestAnimationFrame(captureMeal); return }
      const duration = Number(animation.effect!.getTiming().duration)
      const elapsed = animation.currentTime ?? 0
      const frames = Array.from({ length: 13 }, (_, i) => {
        const progress = i < 9 ? (i + .5) * .59 / 9 : i < 12 ? .59 + (i - 8.5) * .34 / 3 : .96
        animation.currentTime = duration * progress
        return -new DOMMatrixReadOnly(getComputedStyle(sprite).transform).m41 / width
      })
      animation.currentTime = elapsed
      const bowl = el.querySelector('.cat-bowl-track')!.getBoundingClientRect()
      el.setAttribute('data-test-meal-frames', JSON.stringify({
        frames, count: sprite.clientWidth / width, x: bowl.x, bottom: bowl.bottom,
        visibleFood: [...el.querySelectorAll('.cat-bowl-track img')].filter(img => getComputedStyle(img).display !== 'none' && img.getBoundingClientRect().width > 0).length,
        feedVisible: sprite.getBoundingClientRect().width > 0,
      }))
    }
    const observer = new MutationObserver(() => {
      captureMeal()
      if (el.dataset.pose === 'satisfied') el.setAttribute('data-test-satisfied', 'true')
      if (el.dataset.pose === 'idle' && el.hasAttribute('data-test-satisfied')) {
        el.setAttribute('data-test-meal-clean', String(getComputedStyle(el.querySelector('.cat-bowl-track')!).visibility === 'hidden'))
        observer.disconnect()
      }
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await fish.evaluate(button => {
    button.addEventListener('pointerup', () => {
      queueMicrotask(() => {
        const scene = document.querySelector('.home-cat')!
        const landing = scene.querySelector('.cat-bowl-track')!.getAnimations()[0]?.effect as KeyframeEffect | undefined
        scene.setAttribute('data-test-bowl-fall', JSON.stringify(landing?.getKeyframes().map(frame => frame.translate) ?? []))
      })
    }, { once: true })
  })
  await page.mouse.up()
  await expect(scene).toHaveAttribute('data-test-bowl-fall', /-22px/)
  await expect(scene).toHaveAttribute('data-test-meal-frames', /frames/)
  const meal = JSON.parse((await scene.getAttribute('data-test-meal-frames'))!)
  expect(meal.bottom).toBeCloseTo(sceneBounds.y + sceneBounds.height, 0)
  expect(meal.x).toBeCloseTo(raised.x, 0)
  expect(meal.feedVisible).toBe(true)
  expect(meal.visibleFood).toBe(1)
  expect(meal.count).toBe(13)
  for (const [index, frame] of meal.frames.entries()) expect(frame).toBeCloseTo(index)
  await expect(scene).toHaveAttribute('data-test-satisfied', 'true')
  await expect(scene).toHaveAttribute('data-test-meal-clean', 'true')
})

test('Cat interactions interrupt each other without queued actions or extra objects', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const controls = page.getByRole('group', { name: '小黑猫互动' })
  const actions = page.locator('.cat-actions')
  const hand = actions.getByRole('button', { name: '抚摸' })
  const fish = actions.getByRole('button', { name: '喂食' })
  const wand = actions.getByRole('button', { name: '逗猫' })
  const cat = scene.locator('.cat-track')
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await controls.getByRole('button', { name: '互动选项' }).click()
  await wand.click()
  await expect(wand).toHaveAttribute('aria-pressed', 'true')
  const lane = (await scene.boundingBox())!
  for (const item of [cat, scene.locator('.cat-ball-track')]) {
    const box = (await item.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(lane.x - .5)
    expect(box.x + box.width).toBeLessThanOrEqual(lane.x + lane.width + .5)
  }
  await wand.click()
  await expect(wand).toHaveAttribute('aria-pressed', 'false')
  await expect(scene).toHaveAttribute('data-pose', 'idle')

  await fish.click()
  // Capture the replacement at the click itself: a short petting pose can
  // finish between locator round trips on a slow browser.
  await hand.evaluate(button => {
    button.addEventListener('click', () => {
      const scene = document.querySelector('.home-cat')!
      scene.setAttribute('data-test-pet-replacement', scene.getAttribute('data-pose') ?? '')
      scene.setAttribute('data-test-replacement-cleared',
        String(!scene.hasAttribute('data-food') && getComputedStyle(scene.querySelector('.cat-bowl-track')!).visibility === 'hidden'))
    }, { once: true })
  })
  await hand.click()
  await expect(scene).toHaveAttribute('data-test-pet-replacement', 'petting')
  await expect(scene).toHaveAttribute('data-test-replacement-cleared', 'true')
  await expect(scene.locator('.cat-bowl-track')).toBeHidden()
  await expect(scene).not.toHaveAttribute('data-food')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(scene).toHaveAttribute('data-pose', 'static')
})

test('Home cat reduced-motion play stays in place and releases controls on navigation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await page.getByRole('button', { name: '互动选项' }).click()
  const wand = page.getByRole('button', { name: '逗猫', exact: true })
  await scene.evaluate(el => {
    const initial = el.querySelector('.cat-track')!.getBoundingClientRect().x
    const observer = new MutationObserver(() => {
      if (el.dataset.pose !== 'teasing') return
      el.setAttribute('data-test-reduced-play', JSON.stringify({
        x: el.querySelector('.cat-track')!.getBoundingClientRect().x - initial,
        animations: el.getAnimations({ subtree: true }).length,
      }))
      observer.disconnect()
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await wand.click()
  await expect(scene).toHaveAttribute('data-test-reduced-play', /animations/)
  expect(JSON.parse((await scene.getAttribute('data-test-reduced-play'))!)).toEqual({ x: 0, animations: 0 })
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await page.getByRole('button', { name: '喂食' }).click()
  const actor = await scene.elementHandle()
  await selectWorkspace(page, 'ledger')
  await expect(scene).toHaveCount(0)
  expect(await actor!.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
})

test('Home cat responds to petting with a grounded slow blink and gentle lean', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const cat = page.getByRole('button', { name: '抚摸小猫', exact: true })
  const track = stage.locator('.cat-track')
  const ground = stage.locator('.cat-ground')
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  await expect(stage.locator('.cat-drawing')).toHaveClass(/rest-ready/)
  const originalTrack = (await track.boundingBox())!
  const originalGround = (await ground.boundingBox())!
  await cat.click()
  const handle = await page.waitForFunction(() => {
    const stage = document.querySelector('.home-cat[data-pose="petting"]')
    const art = stage?.querySelector<HTMLElement>('.cat-rest')
    const image = art?.querySelector<HTMLImageElement>('img')
    if (!art?.offsetWidth || !image?.naturalWidth) return false
    const [lean] = art.getAnimations()
    const [blink] = image.getAnimations()
    if (!lean?.effect || !blink?.effect) return false
    const elapsed = [lean.currentTime, blink.currentTime]
    const timing = blink.effect.getTiming()
    const duration = Number(timing.duration)
    const track = stage!.querySelector('.cat-track')!.getBoundingClientRect()
    const ground = stage!.querySelector('.cat-ground')!.getBoundingClientRect()
    const samples = [0, .16, .30, .4, .55, .72, .88, 1].map(progress => {
      lean.currentTime = duration * progress
      blink.currentTime = duration * progress
      const rest = art.getBoundingClientRect()
      const matrix = new DOMMatrixReadOnly(getComputedStyle(art).transform)
      return {
        frame: -new DOMMatrixReadOnly(getComputedStyle(image).transform).m41 / 96,
        bottom: rest.bottom, scaleY: matrix.m22,
      }
    })
    lean.currentTime = elapsed[0]
    blink.currentTime = elapsed[1]
    return {
      width: image.naturalWidth, height: image.naturalHeight,
      duration, iterations: timing.iterations, samples, trackBottom: track.bottom,
      ground: { x: ground.x, y: ground.y, width: ground.width, height: ground.height },
      originalHidden: getComputedStyle(stage!.querySelector('.cat-sprite')!).display === 'none',
      effects: stage!.querySelectorAll('.cat-reaction, .cat-effect, .cat-surprise').length,
    }
  }, undefined, { polling: 'raf' })
  const playback = await handle.jsonValue()
  await handle.dispose()
  if (!playback) throw new Error('The grounded petting motion was not observed')
  expect(playback).toMatchObject({ width: 9216, height: 384, duration: 1100, iterations: 1, originalHidden: true, effects: 0 })
  expect(playback.ground).toEqual(originalGround)
  expect(playback.samples.map(sample => sample.frame)).toEqual([26, 27, 29, 30, 30, 30, 31, 33])
  for (const sample of playback.samples) {
    expect(sample.bottom).toBeCloseTo(playback.trackBottom, 1)
    expect(sample.scaleY).toBeGreaterThanOrEqual(.97)
    expect(sample.scaleY).toBeLessThanOrEqual(1)
  }
  expect(playback.samples[4]!.scaleY).toBeLessThan(.99)
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  expect(await track.boundingBox()).toEqual(originalTrack)
  expect(await ground.boundingBox()).toEqual(originalGround)

  // Check every actual exposed drawing, including both ends and the closed
  // eye hold. Alpha-ground/area verifies planted proportions and the
  // bright eye pixels distinguish a genuine blink from a static idle.
  const frames = await stage.evaluate(async el => {
    const image = el.querySelector<HTMLImageElement>('.cat-rest img')!
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 192
    canvas.height = 96
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    return Array.from({ length: 8 }, (_, index) => {
      ctx.clearRect(0, 0, 192, 96)
      ctx.drawImage(image, -(26 + index) * 192, 0)
      const data = ctx.getImageData(0, 0, 192, 96).data
      let bottom = 0, area = 0, bright = 0, left = 192, right = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! < 128) continue
        area++
        const x = i / 4 % 192
        bottom = Math.max(bottom, Math.floor(i / 4 / 192))
        left = Math.min(left, x)
        right = Math.max(right, x)
        if ((data[i]! + data[i + 1]! + data[i + 2]!) / 3 > 145) bright++
      }
      return { area, bottom, bright, left, right }
    })
  })
  for (const frame of frames) {
    expect(frame.bottom).toBe(frames[0]!.bottom)
    expect(frame.area / frames[0]!.area).toBeGreaterThan(.95)
    expect(frame.area / frames[0]!.area).toBeLessThan(1.05)
    expect(frame.left).toBeGreaterThan(0)
    expect(frame.right).toBeLessThan(191)
  }
  expect(frames[4]!.bright).toBeLessThan(frames[0]!.bright / 3)
  expect(frames[7]!.bright).toBe(frames[0]!.bright)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await stage.evaluate(el => {
    const observer = new MutationObserver(() => {
      if (el.dataset.pose !== 'petting') return
      el.setAttribute('data-test-static-pet', JSON.stringify({
        atlas: getComputedStyle(el.querySelector('.cat-sprite')!).display !== 'none',
        animations: el.getAnimations({ subtree: true }).length,
      }))
      observer.disconnect()
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await cat.click()
  await expect(stage).toHaveAttribute('data-test-static-pet', /atlas/)
  expect(JSON.parse((await stage.getAttribute('data-test-static-pet'))!)).toEqual({ atlas: true, animations: 0 })
  await expect(stage.locator('.cat-effect:visible')).toHaveCount(0)
  await expect(ground).toBeVisible()
  await expect(stage).toHaveAttribute('data-pose', 'static')
})

test.describe('Home cat missing resting artwork', () => {
  test.use({ serviceWorkers: 'block' })

  test('Home cat pets using the grounded atlas nuzzle when resting art fails', async ({ page }) => {
    let failures = 0
    await page.route(/\/rest(?:-[^/]+)?\.webp(?:\?.*)?$/, route => {
      if (new URL(route.request().url()).searchParams.has('import')) return route.continue()
      failures++
      return route.abort()
    })
    await page.addInitScript(() => { Math.random = () => .1 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('article', { name: 'HOME' }).waitFor()
    const stage = page.locator('.home-cat')
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    await expect.poll(() => failures).toBe(1)
    await expect(stage.locator('.cat-drawing')).not.toHaveClass(/rest-ready/)
    const track = stage.locator('.cat-track')
    const before = await track.boundingBox()
    await stage.evaluate(el => {
      const observer = new MutationObserver(() => {
        if (el.dataset.pose !== 'petting') return
        const sprite = el.querySelector('.cat-sprite')!
        const detail = el.querySelector('.cat-detail')!
        const track = el.querySelector('.cat-track')!
        const bounds = track.getBoundingClientRect()
        el.setAttribute('data-test-fallback-pet', JSON.stringify({
          atlas: getComputedStyle(sprite).display !== 'none',
          head: getComputedStyle(detail).display !== 'none',
          rest: getComputedStyle(el.querySelector('.cat-rest')!).display,
          lift: getComputedStyle(el.querySelector('.cat-lift')!).transform,
          trackAnimations: track.getAnimations().length,
          bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
        }))
        observer.disconnect()
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
    })
    await stage.getByRole('button', { name: '抚摸小猫', exact: true }).click()
    await expect(stage).toHaveAttribute('data-test-fallback-pet', /atlas/)
    expect(JSON.parse((await stage.getAttribute('data-test-fallback-pet'))!)).toEqual({
      atlas: true, head: true, rest: 'none', lift: 'none', trackAnimations: 0, bounds: before,
    })
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    expect(failures).toBe(1)
  })
})

for (const [initial, seed, rest, row, activation] of [
  ['sit', .30, 'sit', -48, 'pointer'],
  ['sleep', .65, 'nap', -96, 'pointer'],
  ['sit', .30, 'sit', -48, 'keyboard'],
] as const) {
  test(`Home cat keeps its ${initial} posture when petted by ${activation}`, async ({ page }) => {
    await page.addInitScript(seed => { Math.random = () => seed }, seed)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('article', { name: 'HOME' }).waitFor()
    const stage = page.locator('.home-cat')
    const hit = stage.getByRole('button', { name: '抚摸小猫', exact: true })
    await expect(stage).toHaveAttribute('data-pose', 'static')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(stage).toHaveAttribute('data-pose', initial, { timeout: 7000 })
    await expect(stage.locator('.cat-drawing')).toHaveClass(/rest-ready/)
    if (initial === 'sleep') await expect(stage).toHaveAttribute('data-embedded-yarn', 'true')
    const before = (await stage.locator('.cat-track').boundingBox())!
    const ground = (await stage.locator('.cat-ground').boundingBox())!
    await stage.evaluate(el => {
      const hit = el.querySelector<HTMLButtonElement>('.cat-hit')!
      const snapshot = () => {
        const cat = el.querySelector('.cat-track')!.getBoundingClientRect()
        const ground = el.querySelector('.cat-ground')!.getBoundingClientRect()
        return {
          pose: el.dataset.pose, rest: el.dataset.petRest ?? null,
          row: parseFloat(getComputedStyle(el.querySelector('.cat-rest img')!).top),
          embedded: el.hasAttribute('data-embedded-yarn'),
          visibleBall: getComputedStyle(el.querySelector('.cat-ball')!).visibility === 'visible',
          track: { x: cat.x, y: cat.y, width: cat.width, height: cat.height },
          ground: { x: ground.x, y: ground.y, width: ground.width, height: ground.height },
        }
      }
      hit.addEventListener('pointerdown', () => el.setAttribute('data-test-rest-pressed', JSON.stringify(snapshot())), { once: true })
      let petting = false
      const observer = new MutationObserver(() => {
        if (el.dataset.pose === 'petting') {
          petting = true
          el.setAttribute('data-test-rest-petting', JSON.stringify(snapshot()))
        } else if (petting) {
          el.setAttribute('data-test-rest-resumed', JSON.stringify(snapshot()))
          observer.disconnect()
        }
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
    })
    if (activation === 'pointer') await hit.click()
    else await hit.press('Enter')
    if (activation === 'pointer') {
      const pressed = JSON.parse((await stage.getAttribute('data-test-rest-pressed'))!)
      expect(pressed).toMatchObject({ pose: rest, track: before, ground, row, embedded: false, visibleBall: true })
    }
    await expect(stage).toHaveAttribute('data-test-rest-petting', /petting/)
    const petted = JSON.parse((await stage.getAttribute('data-test-rest-petting'))!)
    expect(petted).toEqual({ pose: 'petting', rest, row, embedded: false, visibleBall: true, track: before, ground })
    await expect(stage).toHaveAttribute('data-test-rest-resumed', /visibleBall/)
    const resumed = JSON.parse((await stage.getAttribute('data-test-rest-resumed'))!)
    expect(resumed).toEqual({ pose: rest, rest: null, row, embedded: false, visibleBall: true, track: before, ground })
  })
}

test('Home cat and yarn respond directly in reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const cat = scene.getByRole('button', { name: '抚摸小猫', exact: true })
  const ball = scene.getByRole('button', { name: /^毛线球：/ })
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await scene.evaluate(el => {
    const observer = new MutationObserver(() => {
      if (el.dataset.pose === 'petting') el.setAttribute('data-test-direct-pet', 'true')
      if (el.dataset.pose === 'teasing') el.setAttribute('data-test-direct-tease', 'true')
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await cat.click()
  await expect(scene).toHaveAttribute('data-test-direct-pet', 'true')
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await ball.click()
  await expect(scene).toHaveAttribute('data-test-direct-tease', 'true')
  await expect(scene).toHaveAttribute('data-pose', 'static')
})

test('Home cat long-press yarn dragging stays inside the lane', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const ball = scene.getByRole('button', { name: /^毛线球：/ })
  const ballTrack = scene.locator('.cat-ball-track')
  const catTrack = scene.locator('.cat-track')
  await expect(scene).toHaveAttribute('data-pose', 'static')
  const lane = (await scene.boundingBox())!
  const initialCat = (await catTrack.boundingBox())!
  await ball.focus()
  const initialBall = (await ballTrack.boundingBox())!
  await ball.press('ArrowRight')
  expect((await ballTrack.boundingBox())!.x).toBeCloseTo(initialBall.x + 24, 0)
  const moved = (await ballTrack.boundingBox())!
  await ball.hover()
  await page.mouse.down()
  // A movement before the hold threshold must not drag or activate play.
  await page.mouse.move(moved.x + 70, moved.y + 6)
  await page.mouse.up()
  expect((await ballTrack.boundingBox())!.x).toBe(moved.x)
  expect(await scene.getAttribute('data-pose')).toBe('static')

  await ball.hover()
  await page.mouse.down()
  await expect(ball).toHaveClass(/is-dragging/)
  await page.mouse.move(lane.x + lane.width + 50, lane.y - 50)
  const right = (await ballTrack.boundingBox())!
  const lifted = (await scene.locator('.cat-ball').boundingBox())!
  expect(right.x).toBeGreaterThan(moved.x)
  expect(right.x + right.width).toBeLessThanOrEqual(lane.x + lane.width)
  expect(lifted.y).toBeCloseTo(lane.y, 0)
  expect(lifted.y).toBeLessThan(right.y)
  expect((await ball.boundingBox())!.y + 4).toBeCloseTo(lifted.y, 0)
  expect((await scene.locator('.cat-ball-ground').boundingBox())!.y).toBeGreaterThan(lifted.y + lifted.height)
  await page.mouse.move(lane.x - 40, lane.y - 50)
  const left = (await ballTrack.boundingBox())!
  expect(left.x).toBeLessThan(moved.x)
  expect(left.x).toBeGreaterThanOrEqual(lane.x)
  await page.mouse.up()
  await expect(ball).not.toHaveClass(/is-dragging/)
  expect((await ballTrack.boundingBox())!.x).toBe(left.x)
  expect((await scene.locator('.cat-ball').boundingBox())!.y).toBeCloseTo(left.y, 0)
  expect(await scene.getAttribute('data-pose')).toBe('static')
  expect(await scene.boundingBox()).toEqual(lane)
  expect(await catTrack.boundingBox()).toEqual(initialCat)
  expect(await scene.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
})

test('Home cat cancels a held yarn on escape or resize and can play again', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const ball = scene.getByRole('button', { name: /^毛线球：/ })
  await expect(scene).toHaveAttribute('data-pose', 'static')
  // Cancelling or resizing during a drag releases pointer ownership.
  await ball.hover()
  await page.mouse.down()
  await expect(ball).toHaveClass(/is-dragging/)
  await page.keyboard.press('Escape')
  await expect(ball).not.toHaveClass(/is-dragging/)
  await page.mouse.up()
  await ball.hover()
  await page.mouse.down()
  await expect(ball).toHaveClass(/is-dragging/)
  await scene.evaluate(el => { el.style.flex = '0 0 110px' })
  await expect(ball).not.toHaveClass(/is-dragging/)
  await page.mouse.up()
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await scene.evaluate(el => {
    const observer = new MutationObserver(() => {
      if (el.dataset.pose !== 'teasing') return
      el.setAttribute('data-test-resized-tease', 'true')
      observer.disconnect()
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await ball.click()
  await expect(scene).toHaveAttribute('data-test-resized-tease', 'true')
})

test('Home cat can be held, dragged and released without moving the ground shadow or yarn', async ({ page }, testInfo) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const hit = stage.getByRole('button', { name: '抚摸小猫', exact: true })
  const track = stage.locator('.cat-track')
  const art = stage.locator('.cat-lift')
  const ground = stage.locator('.cat-ground')
  const yarn = stage.locator('.cat-ball-track')
  const lane = (await stage.boundingBox())!
  const original = (await track.boundingBox())!
  const ball = (await yarn.boundingBox())!
  await hit.hover()
  await page.mouse.down()
  await expect(hit).toHaveClass(/is-dragging/)
  await expect(stage).toHaveAttribute('data-pose', 'held')
  await page.mouse.move(lane.x + 220, lane.y - 50)
  const moved = (await track.boundingBox())!
  const raised = (await art.boundingBox())!
  expect(moved.x).toBeGreaterThan(original.x)
  expect(moved.x + moved.width).toBeLessThanOrEqual(lane.x + lane.width)
  expect(raised.y).toBeCloseTo(moved.y - 10, 0)
  const shadow = (await ground.boundingBox())!
  expect(shadow.y + shadow.height).toBeCloseTo(moved.y + moved.height, 0)
  expect(await yarn.boundingBox()).toEqual(ball)
  await stage.screenshot({ path: testInfo.outputPath('kitten-held.png') })
  await page.mouse.up()
  await expect(hit).not.toHaveClass(/is-dragging/)
  await expect(stage).toHaveAttribute('data-pose', 'static')
  expect((await track.boundingBox())!.x).toBeCloseTo(moved.x, 0)
  expect((await art.boundingBox())!.y).toBeCloseTo(moved.y, 0)
  expect(await stage.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)

  await hit.hover()
  await page.mouse.down()
  await expect(stage).toHaveAttribute('data-pose', 'held')
  await page.keyboard.press('Escape')
  await expect(hit).not.toHaveClass(/is-dragging/)
  await page.mouse.up()
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await stage.evaluate(el => {
    const observer = new MutationObserver(() => {
      if (el.dataset.pose !== 'petting') return
      el.setAttribute('data-test-held-key-pet', 'true')
      observer.disconnect()
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await hit.press('Enter')
  await expect(stage).toHaveAttribute('data-test-held-key-pet', 'true')
  await expect(stage).toHaveAttribute('data-pose', 'static')
})

test('Home cat lands after a keyboard-focused control is taken over by the pointer', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  const hit = stage.getByRole('button', { name: '抚摸小猫', exact: true })
  const art = stage.locator('.cat-lift')
  const yarn = stage.locator('.cat-ball-track')
  await expect(stage).toHaveAttribute('data-pose', 'static')
  const ball = (await yarn.boundingBox())!
  // A keyboard-visible target remains static on enabling motion, but a
  // real pointer press takes over and must restore ordinary autonomy.
  await page.keyboard.press('Tab')
  await hit.focus()
  await expect(hit).toBeFocused()
  expect(await hit.evaluate(el => el.matches(':focus-visible'))).toBe(true)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await hit.hover()
  await page.mouse.down()
  await expect(stage).toHaveAttribute('data-pose', 'held')
  await hit.evaluate(button => {
    button.addEventListener('pointerup', () => {
      const stage = button.closest('.home-cat')!
      const landing = stage.querySelector('.cat-lift')!.getAnimations()[0]?.effect as KeyframeEffect | undefined
      stage.setAttribute('data-test-cat-drop', JSON.stringify(landing?.getKeyframes().map(f =>
        new DOMMatrixReadOnly(String(f.transform)).m42) ?? []))
    }, { once: true })
  })
  await page.mouse.up()
  await expect(stage).toHaveAttribute('data-test-cat-drop', /-7/)
  const heights = JSON.parse((await stage.getAttribute('data-test-cat-drop'))!) as number[]
  expect(heights).toEqual([-7, 0])
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  expect(await art.evaluate(el => getComputedStyle(el).transform)).toBe('none')
  expect(await yarn.boundingBox()).toEqual(ball)
})

test('Home yarn can be lifted and thrown within its lane with a fixed floor shadow', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const stage = page.locator('.home-cat')
  const ball = stage.getByRole('button', { name: /^毛线球：/ })
  const track = stage.locator('.cat-ball-track')
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  const bounds = (await stage.boundingBox())!
  await ball.hover()
  await page.mouse.down()
  await expect(ball).toHaveClass(/is-dragging/)
  await page.mouse.move(bounds.x + 180, bounds.y - 40)
  const lifted = (await stage.locator('.cat-ball').boundingBox())!
  expect(lifted.y).toBeCloseTo(bounds.y, 0)
  const grounded = (await track.boundingBox())!
  expect(lifted.x).toBeCloseTo(grounded.x, 0)
  const shadow = (await stage.locator('.cat-ball-ground').boundingBox())!
  expect(shadow.y + shadow.height).toBeCloseTo(grounded.y + grounded.height, 0)
  await ball.evaluate(button => {
    button.addEventListener('pointerup', () => {
      const stage = button.closest('.home-cat')!
      const animation = stage.querySelector('.cat-ball-lift')!.getAnimations()[0]?.effect as KeyframeEffect | undefined
      const heights = animation?.getKeyframes().map(f => new DOMMatrixReadOnly(String(f.transform)).m42)
      stage.setAttribute('data-test-drop-heights', JSON.stringify(heights ?? []))
    }, { once: true })
  })
  await page.mouse.up()
  await expect(stage).toHaveAttribute('data-test-drop-heights', /\[/)
  const heights = JSON.parse((await stage.getAttribute('data-test-drop-heights'))!) as number[]
  expect(heights).toHaveLength(4)
  expect(heights[0]).toBeCloseTo(lifted.y - grounded.y, 0)
  expect(heights[1]).toBe(0)
  expect(heights[2]).toBeLessThan(0)
  expect(heights[3]).toBe(0)
  await expect.poll(async () => (await stage.locator('.cat-ball').boundingBox())!.y).toBeCloseTo(grounded.y, 0)
  expect((await track.boundingBox())!.x).toBeCloseTo(grounded.x, 0)
  await expect(ball).not.toHaveClass(/is-dragging/)
  await expect(stage).toHaveAttribute('data-pose', 'idle')
})

test('Home cat chases the ball when clicked in normal motion', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const scene = page.locator('.home-cat')
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  // Observe the actual short catch pose, then the landing. Polling for a
  // fleeting pose could miss it and fail for the correct animation.
  await scene.evaluate(el => {
    let catchAt: number | undefined
    let catchX = 0
    let lastPose = el.getAttribute('data-pose')
    let catches = 0
    const track = el.querySelector('.cat-track')!
    const observer = new MutationObserver(() => {
      const pose = el.getAttribute('data-pose')
      if (pose === 'run') el.setAttribute('data-test-chase-run', 'true')
      if (pose === 'yarn-chase' && pose !== lastPose) {
        catches++
        el.setAttribute('data-test-catch-count', String(catches))
      }
      lastPose = pose
      if (pose === 'yarn-chase' && catchAt === undefined) {
        catchAt = performance.now()
        catchX = track.getBoundingClientRect().x
        el.setAttribute('data-test-catch-effects', String(Array.from(el.querySelectorAll('.cat-effect'))
          .filter(accent => getComputedStyle(accent).display !== 'none').length))
      } else if (catchAt !== undefined && pose !== 'yarn-chase' && !el.hasAttribute('data-test-landing-ms')) {
        el.setAttribute('data-test-landing-ms', String(performance.now() - catchAt))
        el.setAttribute('data-test-landing-pose', pose ?? '')
        el.setAttribute('data-test-landing-dx', String(Math.abs(track.getBoundingClientRect().x - catchX)))
        el.setAttribute('data-test-landing-embedded', String(el.hasAttribute('data-embedded-yarn')))
      }
      if (catches > 0 && pose === 'idle') observer.disconnect()
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await page.getByRole('button', { name: /^毛线球：/ }).click()
  await expect(scene).toHaveAttribute('data-test-landing-ms')
  await expect(scene).toHaveAttribute('data-test-chase-run', 'true')
  const held = Number(await scene.getAttribute('data-test-landing-ms'))
  expect(held).toBeGreaterThanOrEqual(90)
  expect(held).toBeLessThan(260)
  await expect(scene).toHaveAttribute('data-test-landing-pose', 'crouch')
  expect(Number(await scene.getAttribute('data-test-landing-dx'))).toBeLessThan(1)
  await expect(scene).toHaveAttribute('data-test-landing-embedded', 'false')
  await expect(scene).toHaveAttribute('data-test-catch-effects', '0')
  await expect(scene.locator('.cat-catch-stars')).toHaveCount(0)
  // The deterministic .1 seed selects no follow-up, so direct play ends
  // naturally after the first chase instead of looping through three.
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(scene).toHaveAttribute('data-test-catch-count', '1')
})

for (const [kind, seed] of [['tap', .45], ['roll', .72], ['carry', .95]] as const) {
  test(`Home cat starts nearby play with ${kind} instead of a mandatory chase`, async ({ page }) => {
    // Keep the initial autonomous idle deterministic, then choose the
    // requested opening only after the real page has mounted.
    await page.addInitScript(() => { Math.random = () => .1 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/')
    const stage = page.locator('.home-cat')
    const yarn = stage.locator('.cat-ball-track')
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    if (kind === 'carry') await expect(stage.locator('.cat-drawing')).toHaveClass(/walk-ready/)
    const initialBall = (await yarn.boundingBox())!
    await stage.evaluate((el, seed) => {
      Math.random = () => seed
      const poses: string[] = []
      let pivot: { x: number; y: number } | undefined
      const observer = new MutationObserver(() => {
        const pose = el.getAttribute('data-pose')!
        if (poses.at(-1) === 'yarn-roll' && pose === 'crouch' && pivot) {
          const ball = el.querySelector('.cat-ball')!.getBoundingClientRect()
          const track = el.querySelector('.cat-ball-track')!
          const horizontal = track.getAnimations()[0]?.effect as KeyframeEffect | undefined
          const vertical = el.querySelector('.cat-ball-lift')!.getAnimations()
            .map(animation => animation.effect as KeyframeEffect)
            .find(effect => effect.getKeyframes()[0]?.transform)
          el.setAttribute('data-test-toss-release', JSON.stringify({
            dx: ball.x + ball.width / 2 - pivot.x,
            dy: ball.y + ball.height / 2 - pivot.y,
            pivotX: pivot.x,
            horizontal: horizontal?.getKeyframes().map(frame => new DOMMatrixReadOnly(String(frame.transform)).m41),
            vertical: vertical?.getKeyframes().map(frame => new DOMMatrixReadOnly(String(frame.transform)).m42),
          }))
        }
        if (poses.at(-1) !== pose) poses.push(pose)
        if (pose === 'yarn-roll') {
          const actor = el.querySelector('.cat-track')!.getBoundingClientRect()
          const [x, y] = getComputedStyle(el).getPropertyValue('--cat-pivot').split(' ').map(parseFloat)
          pivot = { x: el.getAttribute('data-facing') === 'right' ? actor.left + x! : actor.right - x!, y: actor.top + y! }
        }
        if (pose === 'yarn-carry') {
          const strip = el.querySelector<HTMLImageElement>('.cat-walk img')!
          const actor = el.querySelector('.cat-track')!
          const toy = el.querySelector('.cat-carried-yarn')!
          let cycles: number | undefined
          let period: number | undefined
          const initial = actor.getBoundingClientRect().x
          const offsets = new Set<number>()
          let maxAnchorError = 0
          let maxTravel = 0
          const sample = () => {
            if (el.getAttribute('data-pose') !== 'yarn-carry') {
              el.setAttribute('data-test-carry-gait', JSON.stringify({
                frames: offsets.size, maxAnchorError, maxTravel,
                cycles, period,
              }))
              return
            }
            const cat = actor.getBoundingClientRect()
            const carried = toy.getBoundingClientRect()
            const [x, y] = getComputedStyle(el).getPropertyValue('--cat-pivot').split(' ').map(parseFloat)
            const anchor = el.getAttribute('data-facing') === 'right' ? cat.left + x! : cat.right - x!
            maxAnchorError = Math.max(maxAnchorError, Math.abs(carried.x + carried.width / 2 - anchor), Math.abs(carried.y + carried.height / 2 - cat.top - y!))
            maxTravel = Math.max(maxTravel, Math.abs(cat.x - initial))
            const transform = getComputedStyle(strip).transform
            offsets.add(transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m41)
            // Capture timing after the browser has actually started the
            // CSS animation, not the pose's initial mutation microtask.
            const timing = strip.getAnimations()[0]?.effect?.getTiming()
            if (timing && Number(timing.duration) > 0) {
              cycles = Number(timing.iterations) * 4
              period = Number(timing.duration) / 4
            }
            requestAnimationFrame(sample)
          }
          sample()
        }
        if (pose.startsWith('yarn-')) {
          el.setAttribute('data-test-opening', JSON.stringify({
            pose, embedded: el.getAttribute('data-embedded-yarn'),
            visibility: getComputedStyle(el.querySelector('.cat-ball')!).visibility,
          }))
        }
        if (pose === 'idle' && poses.length > 1) {
          el.setAttribute('data-test-play-poses', JSON.stringify(poses))
          observer.disconnect()
        }
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
    }, seed)
    await stage.getByRole('button', { name: /^毛线球：/ }).click()
    await expect(stage).toHaveAttribute('data-test-opening', new RegExp(`yarn-${kind}`))
    expect(JSON.parse((await stage.getAttribute('data-test-opening'))!))
      .toEqual({ pose: `yarn-${kind}`, embedded: 'true', visibility: 'hidden' })
    await expect(stage).toHaveAttribute('data-test-play-poses', /idle/)
    const poses = JSON.parse((await stage.getAttribute('data-test-play-poses'))!) as string[]
    expect(poses.filter(pose => pose.startsWith('yarn-'))).toEqual([`yarn-${kind}`])
    expect(poses).not.toContain('run')
    expect(poses).not.toContain('sprint')
    await expect(stage).not.toHaveAttribute('data-embedded-yarn')
    await expect(stage.locator('.cat-ball')).toBeVisible()
    const finalBall = (await yarn.boundingBox())!
    expect(finalBall.y).toBeCloseTo(initialBall.y, 0)
    if (kind === 'carry') {
      await expect(stage).toHaveAttribute('data-test-carry-gait', /frames/)
      const gait = JSON.parse((await stage.getAttribute('data-test-carry-gait'))!)
      expect(gait.frames).toBeGreaterThan(4)
      expect(gait.maxAnchorError).toBeLessThan(1)
      expect(gait.maxTravel).toBeGreaterThan(50)
      expect(gait.cycles).toBeGreaterThanOrEqual(1)
      expect(Number.isInteger(gait.cycles)).toBe(true)
      expect(gait.period).toBeGreaterThanOrEqual(310)
    }
    if (kind === 'roll') {
      const release = JSON.parse((await stage.getAttribute('data-test-toss-release'))!)
      expect(Math.abs(release.dx)).toBeLessThan(1)
      expect(Math.abs(release.dy)).toBeLessThan(1)
      expect(release.horizontal).toHaveLength(2)
      expect(Math.abs(release.horizontal[1] - release.horizontal[0])).toBeGreaterThan(20)
      expect(Math.abs(finalBall.x + finalBall.width / 2 - release.pivotX)).toBeGreaterThan(30)
      expect(release.vertical).toHaveLength(4)
      expect(release.vertical[0]).toBeLessThan(-20)
      expect(release.vertical[1]).toBe(0)
      expect(release.vertical[3]).toBe(0)
      const actor = (await stage.locator('.cat-track').boundingBox())!
      const anchor = (await stage.getAttribute('data-facing')) === 'right' ? 80.31 : 96 - 80.31
      expect(finalBall.x + finalBall.width / 2 - actor.x).toBeCloseTo(anchor, 0)
    }
  })
}

test.describe('Home cat unavailable motion asset', () => {
  // Disable the service worker only for the intentional network-failure
  // fixture; otherwise it may satisfy the image from its own cache.
  test.use({ serviceWorkers: 'block' })
  test('Home cat preserves the original single carrying pose if the walk strip fails to load', async ({ page }) => {
    let blocked = 0
    await page.route(/\/walk-smooth(?:-[^/]+)?\.webp(?:\?.*)?$/, route => {
      // Vite serves an import module before the real image in dev mode.
      if (new URL(route.request().url()).searchParams.has('import')) return route.continue()
      blocked++
      return route.abort()
    })
    await page.addInitScript(() => { Math.random = () => .1 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('article', { name: 'HOME' }).waitFor()
    const stage = page.locator('.home-cat')
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    await stage.evaluate(el => {
      Math.random = () => .95
      const observer = new MutationObserver(() => {
        if (el.dataset.pose !== 'yarn-carry') return
        const visible = (selector: string) => {
          const child = el.querySelector(selector)!
          return getComputedStyle(child).display !== 'none' && child.getBoundingClientRect().width > 0
        }
        el.setAttribute('data-test-carry-fallback', JSON.stringify({
          atlas: visible('.cat-sprite'), strip: visible('.cat-walk img'),
          overlay: visible('.cat-carried-yarn'), independent: getComputedStyle(el.querySelector('.cat-ball-track')!).visibility,
        }))
        observer.disconnect()
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
    })
    await stage.getByRole('button', { name: /^毛线球：/ }).click()
    await expect(stage).toHaveAttribute('data-test-carry-fallback', /atlas/)
    expect(JSON.parse((await stage.getAttribute('data-test-carry-fallback'))!))
      .toEqual({ atlas: true, strip: false, overlay: false, independent: 'hidden' })
    expect(blocked).toBeGreaterThan(0)
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    await expect(stage).not.toHaveAttribute('data-embedded-yarn')
    await expect(stage.locator('.cat-ball')).toBeVisible()
  })
})

test('Home cat returns a single outward-falling ball when petting interrupts a toss release', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const stage = page.locator('.home-cat')
  await expect(stage).toHaveAttribute('data-pose', 'idle')
  // Observe and interrupt the actual two-axis motion in the same frame.
  await stage.evaluate(el => {
    Math.random = () => .72
    const observer = new MutationObserver(() => {
      if (el.getAttribute('data-pose') === 'yarn-roll') el.setAttribute('data-test-toss-contact', 'true')
      if (el.getAttribute('data-pose') !== 'crouch' || el.hasAttribute('data-embedded-yarn')) return
      const track = el.querySelector('.cat-ball-track')!
      const lift = el.querySelector('.cat-ball-lift')!
      const horizontal = track.getAnimations()[0]
      const vertical = lift.getAnimations().find(a => (a.effect as KeyframeEffect).getKeyframes()[0]?.transform)
      if (!horizontal || !vertical) return
      observer.disconnect()
      // Seek the actual native animations to the same airborne instant.
      // This tests the real interruption geometry without depending on how
      // many frames a busy CI browser renders during the short fall.
      for (const animation of [horizontal, ...lift.getAnimations()]) {
        animation.pause()
        animation.currentTime = 70
      }
      const center = (element: Element) => {
        const bounds = element.getBoundingClientRect()
        return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
      }
      // A rotated square's bounding-box edge moves even at a fixed center.
      const before = center(lift)
      const floor = center(track)
      // Capture the first settled idle before a later autonomous play
      // session can legitimately embed the ball again.
      const settled = new MutationObserver(() => {
        if (el.dataset.pose !== 'idle') return
        const ball = el.querySelector('.cat-ball')!
        const rect = ball.getBoundingClientRect()
        el.setAttribute('data-test-toss-settled', JSON.stringify({
          embedded: el.hasAttribute('data-embedded-yarn'),
          visible: getComputedStyle(ball).visibility === 'visible' && rect.width > 0 && rect.height > 0,
          animations: track.getAnimations({ subtree: true }).length,
        }))
        settled.disconnect()
      })
      settled.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
      el.querySelector<HTMLButtonElement>('.cat-hit')!.click()
      const after = center(lift)
      el.setAttribute('data-test-toss-interrupt', JSON.stringify({
        dx: Math.abs(before.x - after.x), dy: Math.abs(before.y - after.y),
        airborne: before.y < floor.y - 1,
        oldHorizontal: horizontal.playState, oldVertical: vertical.playState,
      }))
    })
    observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
  })
  await stage.getByRole('button', { name: /^毛线球：/ }).click()
  // First prove the intended roll contact happened. The subsequent
  // interruption is sampled during the native release, not a fixed delay.
  await expect(stage).toHaveAttribute('data-test-toss-contact', 'true')
  await expect(stage).toHaveAttribute('data-test-toss-interrupt', /airborne/)
  const result = JSON.parse((await stage.getAttribute('data-test-toss-interrupt'))!)
  expect(result.airborne).toBe(true)
  expect(result.dx).toBeLessThan(1)
  expect(result.dy).toBeLessThan(1)
  expect(result.oldHorizontal).toBe('idle')
  expect(result.oldVertical).toBe('idle')
  await expect(stage).toHaveAttribute('data-test-toss-settled', /animations/)
  expect(JSON.parse((await stage.getAttribute('data-test-toss-settled'))!)).toEqual({
    embedded: false, visible: true, animations: 0,
  })
})

test('Home cat turns through five grounded frames without shifting its track', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const ball = scene.getByRole('button', { name: /^毛线球：/ })
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await page.getByRole('button', { name: '互动选项' }).click()
  await page.getByRole('button', { name: '喂食' }).click()
  await expect(scene).toHaveAttribute('data-pose', 'eating')
  await expect(scene).toHaveAttribute('data-pose', 'satisfied')
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  const lane = (await scene.boundingBox())!
  await ball.hover()
  await page.mouse.down()
  await expect(ball).toHaveClass(/is-dragging/)
  await page.mouse.move(lane.x + 30, lane.y + lane.height - 6)
  await page.mouse.up()
  // The chase may turn several times. Observe the first right-to-left
  // native turn in the browser, not a later turn after driver round trips.
  await scene.evaluate(stage => {
    const inspect = () => {
      if (stage.dataset.pose !== 'turn' || stage.dataset.turnFrom !== 'right' || stage.hasAttribute('data-test-ground-turn')) return
      const img = stage.querySelector<HTMLImageElement>('.cat-turn-frames img')!
      if (!img.offsetWidth) return
      const animation = img.getAnimations()[0]
      if (!animation) { requestAnimationFrame(inspect); return }
      const track = stage.querySelector('.cat-track')!
      const duration = Number(animation.effect!.getTiming().duration)
      const elapsed = animation.currentTime ?? 0
      const width = img.parentElement!.clientWidth
      const startX = track.getBoundingClientRect().x
      const frames = Array.from({ length: 5 }, (_, i) => {
        animation.currentTime = i < 4 ? (i + .5) * duration / 4 : duration
        return Math.abs(new DOMMatrixReadOnly(getComputedStyle(img).transform).m41 / width)
      })
      animation.currentTime = elapsed
      stage.setAttribute('data-test-ground-turn', JSON.stringify({
        frames, from: stage.dataset.turnFrom, count: img.naturalWidth / 192, height: img.naturalHeight,
        displacement: track.getBoundingClientRect().x - startX,
      }))
    }
    const observer = new MutationObserver(() => {
      inspect()
      if (stage.hasAttribute('data-test-ground-turn') && stage.dataset.facing === 'left' && !stage.dataset.turnFrom) {
        stage.setAttribute('data-test-ground-turn-done', 'true')
        observer.disconnect()
      }
    })
    observer.observe(stage, { attributes: true, attributeFilter: ['data-pose', 'data-facing', 'data-turn-from'] })
  })
  await ball.click()
  await expect(scene).toHaveAttribute('data-test-ground-turn', /frames/)
  expect(JSON.parse((await scene.getAttribute('data-test-ground-turn'))!))
    .toEqual({ frames: [0, 1, 2, 3, 4], from: 'right', count: 5, height: 96, displacement: 0 })
  await expect(scene).toHaveAttribute('data-test-ground-turn-done', 'true')
})

test.describe('Home cat touch feeding', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 400 } })

  test('Home cat keeps a dragged bowl under the touch instead of scrolling Home', async ({ page, context }, testInfo) => {
    await page.addInitScript(() => { Math.random = () => .1 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('article', { name: 'HOME' }).waitFor()
    const stage = page.locator('.home-cat')
    const bowl = stage.locator('.cat-bowl-track')
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true)
    await page.getByRole('button', { name: '互动选项' }).tap()
    const feed = page.getByRole('button', { name: '喂食', exact: true })
    await expect(feed).toBeVisible()
    const base = (await stage.boundingBox())!
    const cat = (await stage.locator('.cat-track').boundingBox())!
    const button = (await feed.boundingBox())!
    const finger = { x: button.x + button.width / 2, y: button.y + button.height / 2 }
    const scroll = await page.evaluate(() => scrollY)
    await feed.evaluate(el => {
      // The popover may unmount after the touch release; preserve the
      // native event observation on the still-mounted scene.
      const scene = document.querySelector('.home-cat')!
      el.addEventListener('pointercancel', () => scene.setAttribute('data-test-touch-cancel', 'true'))
      el.addEventListener('pointerup', event => scene.setAttribute('data-test-touch-release', event.pointerType))
    })
    await stage.evaluate(el => {
      const observer = new MutationObserver(() => {
        if (el.dataset.pose !== 'eating') return
        const bowl = el.querySelector('.cat-bowl-track')!.getBoundingClientRect()
        const stage = el.getBoundingClientRect()
        el.setAttribute('data-test-touch-landing', JSON.stringify({ center: bowl.x + bowl.width / 2, bottomError: Math.abs(bowl.bottom - stage.bottom) }))
        observer.disconnect()
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
    })

    const touch = await context.newCDPSession(page)
    try {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] })
      await expect(stage).toHaveAttribute('data-pose', 'begging')
      // Real upward pan on a scrollable Home, not synthetic PointerEvents.
      for (let step = 1; step <= 5; step++) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: finger.x - step * 12, y: Math.max(10, finger.y - step * 16) }],
        })
      }
      await expect(stage).toHaveAttribute('data-pose', 'begging')
      await expect(bowl).toBeVisible()
      expect(await page.evaluate(() => scrollY)).toBe(scroll)
      await expect(stage).not.toHaveAttribute('data-test-touch-cancel')
      // Serve just beyond the current forepaws. This case verifies the
      // touch gesture, not the separate long-distance travel scenario.
      const target = { x: Math.min(base.x + base.width - 20, cat.x + cat.width + 28), y: base.y + 20 }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [target] })
      // Chromium may deliver a coalesced touch move on the next frame.
      // Wait for the actual held-bowl geometry, not the CDP dispatch reply.
      await expect.poll(async () => {
        const held = (await bowl.boundingBox())!
        return held.x + held.width / 2
      }).toBeCloseTo(target.x, 0)
      const held = (await bowl.boundingBox())!
      expect(held.y + held.height).toBeLessThan(base.y + base.height - 10)
      await page.screenshot({ path: testInfo.outputPath('touch-bowl-held.png') })
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(stage).toHaveAttribute('data-test-touch-release', 'touch')
      await expect(stage).not.toHaveAttribute('data-test-touch-cancel')
      await expect(stage).toHaveAttribute('data-test-touch-landing', /bottomError/)
      const landing = JSON.parse((await stage.getAttribute('data-test-touch-landing'))!)
      expect(landing.center).toBeCloseTo(target.x, 0)
      expect(landing.bottomError).toBeLessThan(1)
      expect(await page.evaluate(() => scrollY)).toBe(scroll)

      // The gesture target alone owns touch. A new pan on Home still scrolls.
      const content = { x: 4, y: 320 }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [content] })
      for (let step = 1; step <= 5; step++) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: content.x, y: content.y - step * 20 }] })
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(scroll)
    } finally {
      await touch.detach()
    }
  })
})

test('Home cat tracks a dragged suspended food bowl and lands at the final serving position', async ({ page }, testInfo) => {
  await page.addInitScript(() => { Math.random = () => .1 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const cat = scene.locator('.cat-track')
  const bowl = scene.locator('.cat-bowl-track')
  const lane = (await scene.boundingBox())!
  // Start at the middle so both directions can be exercised.
  await scene.getByRole('button', { name: '抚摸小猫', exact: true }).focus()
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight')
  const original = (await cat.boundingBox())!
  await page.getByRole('button', { name: '互动选项' }).click()
  const fish = page.getByRole('button', { name: '喂食', exact: true })
  await fish.hover()
  await page.mouse.down()
  await expect(scene).toHaveAttribute('data-pose', 'begging')
  await page.mouse.move(lane.x + lane.width - 50, lane.y - 20)
  await expect(scene).toHaveAttribute('data-facing', 'right')
  const right = (await bowl.boundingBox())!
  expect(right.x + right.width / 2).toBeCloseTo(lane.x + lane.width - 50, 0)
  expect(right.y).toBeCloseTo(lane.y, 0)
  await page.mouse.move(lane.x + 60, lane.y + lane.height - 2)
  await expect(scene).toHaveAttribute('data-facing', 'left')
  const left = (await bowl.boundingBox())!
  expect(left.x + left.width / 2).toBeCloseTo(lane.x + 60, 0)
  expect(left.y + left.height).toBeCloseTo(lane.y + lane.height - 3, 0)
  expect(await cat.boundingBox()).toEqual(original)
  await expect.poll(() => fish.evaluate(button => {
    for (let el: Element | null = button; el; el = el.parentElement) {
      if (getComputedStyle(el).opacity === '0') return true
    }
    return false
  })).toBe(true)
  await scene.screenshot({ path: testInfo.outputPath('food-bowl-follow-left.png') })
  await page.mouse.up()
  await expect(page.getByRole('button', { name: '互动选项' })).toHaveAttribute('aria-expanded', 'false')
  await expect(scene).toHaveAttribute('data-pose', 'eating')
  const grounded = (await bowl.boundingBox())!
  const arrived = (await cat.boundingBox())!
  expect(grounded.x).toBeCloseTo(left.x, 0)
  expect(grounded.y + grounded.height).toBeCloseTo(lane.y + lane.height, 0)
  expect(arrived.x + 29).toBeCloseTo(grounded.x + grounded.width / 2, 0)
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(bowl).toBeHidden()
})

for (const side of ['right', 'left'] as const) {
  test(`Home cat faces a near suspended bowl on the ${side} before turning to eat at its final mouth anchor`, async ({ page }) => {
    await page.addInitScript(() => { Math.random = () => .1 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('article', { name: 'HOME' }).waitFor()
    const stage = page.locator('.home-cat')
    const cat = stage.locator('.cat-track')
    const bowl = stage.locator('.cat-bowl-track')
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    const lane = (await stage.boundingBox())!
    if (side === 'left') {
      const origin = (await cat.boundingBox())!
      await page.mouse.move(origin.x + origin.width / 2, origin.y + 22)
      await page.mouse.down()
      await expect(stage.locator('.cat-hit')).toHaveClass(/is-dragging/)
      await page.mouse.move(lane.x + lane.width - origin.width / 2 + 20, origin.y + 22)
      await page.mouse.up()
      await expect(stage).toHaveAttribute('data-pose', 'idle')
    }
    const initial = (await cat.boundingBox())!
    const target = side === 'right' ? lane.x + 63 : lane.x + lane.width - 63
    await page.getByRole('button', { name: '互动选项' }).click()
    const fish = page.getByRole('button', { name: '喂食', exact: true })
    await fish.hover()
    await page.mouse.down()
    await expect(stage).toHaveAttribute('data-pose', 'begging')
    // Move past the long-press drag threshold before placing a nearby dish.
    await page.mouse.move(lane.x + lane.width / 2, lane.y + 8)
    await page.mouse.move(target, lane.y + 18)
    await expect(stage).toHaveAttribute('data-facing', side)
    const held = (await bowl.boundingBox())!
    expect(held.x + held.width / 2).toBeCloseTo(target, 0)
    expect((await cat.boundingBox())!.x).toBeCloseTo(initial.x, 0)
    await stage.evaluate(el => {
      const observer = new MutationObserver(() => {
        if (el.dataset.pose !== 'eating') return
        const actor = el.querySelector('.cat-track')!.getBoundingClientRect()
        const bowl = el.querySelector('.cat-bowl-track')!.getBoundingClientRect()
        const facing = el.dataset.facing
        const mouth = actor.x + (facing === 'right' ? 67 : 29)
        el.setAttribute('data-test-near-eating', JSON.stringify({
          facing, x: bowl.x, bottom: bowl.bottom, mouthError: Math.abs(mouth - bowl.x - bowl.width / 2),
        }))
        observer.disconnect()
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
    })
    await page.mouse.up()
    await expect(stage).toHaveAttribute('data-test-near-eating', /mouthError/)
    const result = JSON.parse((await stage.getAttribute('data-test-near-eating'))!)
    expect(result.facing).toBe(side === 'right' ? 'left' : 'right')
    expect(result.mouthError).toBeLessThan(1)
    expect(result.x).toBeCloseTo(held.x, 0)
    expect(result.bottom).toBeCloseTo(lane.y + lane.height, 0)
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    await expect(bowl).toBeHidden()
  })
}

for (const cancellation of ['pointercancel', 'lostpointercapture', 'escape', 'blur'] as const) {
  test(`Home cat cancels held feeding without leaving a bowl or a queued serving (${cancellation})`, async ({ page }) => {
    // A stationary actor makes cancellation observable without waiting for the
    // next idle cycle; these are real pointer presses on the mounted control.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('article', { name: 'HOME' }).waitFor()
    const scene = page.locator('.home-cat')
    const toggle = page.getByRole('button', { name: '互动选项' })
    const fish = page.getByRole('button', { name: '喂食' })
    const bowl = scene.locator('.cat-bowl-track')
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    await fish.evaluate(button => {
      button.addEventListener('pointerdown', event => {
        (button as HTMLElement).dataset.testPointerId = String((event as PointerEvent).pointerId)
      }, { once: true })
    })
    await fish.hover()
    await page.mouse.down()
    await expect(scene).toHaveAttribute('data-pose', 'begging')
    await expect(bowl).toBeVisible()
    await expect(bowl).toHaveCSS('translate', '0px -22px')
    const pointerId = Number(await fish.getAttribute('data-test-pointer-id'))
    expect(pointerId).toBeGreaterThan(0)
    const button = (await fish.elementHandle())!
    expect(await button.evaluate((el, id) => el.hasPointerCapture(id), pointerId)).toBe(true)
    if (cancellation === 'escape') await page.keyboard.press('Escape')
    else if (cancellation === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    else await fish.dispatchEvent(cancellation, { pointerId })
    // The abort must be immediate, not a meal that finishes before a retrying assertion.
    expect(await scene.getAttribute('data-pose')).toBe('static')
    expect(await scene.getAttribute('data-bowl')).toBeNull()
    expect(await scene.getAttribute('data-food')).toBeNull()
    expect(await button.evaluate((el, id) => el.hasPointerCapture(id), pointerId)).toBe(false)
    await button.dispose()
    await page.mouse.up()
    expect(await scene.getAttribute('data-pose')).toBe('static')
    await expect(bowl).toBeHidden()
    // A subsequent real click still works, and resizing while the dish is
    // visible clears both its DOM state and the outstanding feeding action.
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    await scene.evaluate(el => {
      const observer = new MutationObserver(() => {
        if (el.dataset.pose !== 'eating') return
        observer.disconnect()
        const visible = getComputedStyle(el.querySelector('.cat-bowl-track')!).visibility === 'visible'
        el.setAttribute('data-test-resize-while-eating', String(visible))
        // Resize at the actual eating transition, not after the short meal
        // might have finished while the browser was busy.
        el.style.flex = '0 0 68px'
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
    })
    await fish.click()
    await expect(scene).toHaveAttribute('data-test-resize-while-eating', 'true')
    await expect(scene).toHaveAttribute('data-pose', 'static')
    await expect(bowl).toBeHidden()
    await expect(scene).not.toHaveAttribute('data-bowl')
    await expect(scene).not.toHaveAttribute('data-food')
    await expect(fish).not.toHaveAttribute('data-active', 'true')
  })
}

test('Home cat releases held feeding capture immediately when the page becomes hidden', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await page.getByRole('button', { name: '互动选项' }).click()
  const fish = page.getByRole('button', { name: '喂食' })
  await fish.evaluate(button => {
    button.addEventListener('pointerdown', event => {
      (button as HTMLElement).dataset.testPointerId = String((event as PointerEvent).pointerId)
    }, { once: true })
  })
  await fish.hover()
  await page.mouse.down()
  await expect(scene).toHaveAttribute('data-pose', 'begging')
  const pointerId = Number(await fish.getAttribute('data-test-pointer-id'))
  expect(await fish.evaluate((el, id) => el.hasPointerCapture(id), pointerId)).toBe(true)
  const cancelled = await fish.evaluate((button, id) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    const stage = document.querySelector('.home-cat')!
    return { capture: button.hasPointerCapture(id), pose: stage.getAttribute('data-pose'), bowl: stage.hasAttribute('data-bowl') }
  }, pointerId)
  expect(cancelled).toEqual({ capture: false, pose: 'static', bowl: false })
  await page.mouse.up()
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await expect(scene.locator('.cat-bowl-track')).toBeHidden()
  await expect(fish).not.toHaveAttribute('data-active', 'true')
})

test('Home cat keeps only the last interaction and cancels it on resize or hide', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const scene = page.locator('.home-cat')
  const controls = page.locator('.cat-controls')
  const actions = page.locator('.cat-actions')
  const active = actions.locator('button[data-active="true"]')
  await expect(scene).toHaveAttribute('data-pose', 'idle')

  await controls.getByRole('button', { name: '互动选项' }).click()
  // Retire several actions in the same task, before any abort continuations can run.
  await actions.evaluate(el => {
    const buttons = el.querySelectorAll('button')
    for (let i = 0; i < 8; i++) buttons.forEach(button => button.click())
  })
  await expect(active).toHaveAttribute('aria-label', '逗猫')
  await expect(scene.locator('.cat-ball-track')).toHaveCount(1)

  // Read after ResizeObserver delivery, while an uncancelled tease would still be running.
  expect(await scene.evaluate(async el => {
    el.style.flex = '0 0 68px'
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return el.querySelectorAll('.cat-track, .cat-ball-track, .cat-bowl-track').length !== 3 ||
      el.hasAttribute('data-bowl') || el.hasAttribute('data-food')
  })).toBe(false)
  await expect(active).toHaveCount(0)
  await expect(scene.locator('.cat-bowl-track')).toBeHidden()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await actions.getByRole('button', { name: '喂食' }).click()
  await expect(scene).toHaveAttribute('data-pose', 'eating')
  expect(await scene.evaluate(el => {
    const lane = el.getBoundingClientRect()
    return lane.width === 68 && el.getAnimations({ subtree: true }).length === 0 &&
      [...el.children].every(child => {
        const rect = child.getBoundingClientRect()
        return rect.left >= lane.left - .5 && rect.right <= lane.right + .5 &&
          rect.top >= lane.top - .5 && rect.bottom <= lane.bottom + .5
      })
  })).toBe(true)

  expect(await scene.evaluate(el => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    return el.hasAttribute('data-bowl') || el.hasAttribute('data-food')
  })).toBe(false)
  await expect(scene.locator('.cat-bowl-track')).toBeHidden()
  await expect(active).toHaveCount(0)
  await scene.evaluate(el => el.style.removeProperty('flex'))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  expect(errors).toEqual([])
})

test('Home cat resumes after a motion failure and releases the moving track on SPA navigation', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => { Math.random = () => .55 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('article', { name: 'HOME' }).waitFor()
  const scene = page.locator('.home-cat')
  const track = scene.locator('.cat-track')
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await page.getByRole('button', { name: '互动选项' }).click()
  await track.evaluate(el => {
    el.animate = () => {
      Reflect.deleteProperty(el, 'animate')
      throw new Error('Injected cat motion failure')
    }
  })
  await page.getByRole('button', { name: '喂食' }).click()
  await expect.poll(() => track.evaluate(el => Object.hasOwn(el, 'animate'))).toBe(false)
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(scene.locator('.cat-bowl-track')).toBeHidden()
  await expect(scene).not.toHaveAttribute('data-bowl')
  await expect(scene).not.toHaveAttribute('data-food')

  // Hold the next walk open so natural completion cannot mask missing cleanup.
  const walk = await page.waitForFunction(() => {
    const motion = document.querySelector('.home-cat[data-pose="walk"] .cat-track')?.getAnimations()[0]
    if (!motion) return
    motion.pause()
    return motion
  }, undefined, { timeout: 8000 })
  await selectWorkspace(page, 'ledger')
  await expect(scene).toHaveCount(0)
  expect(await walk.evaluate(animation => animation?.playState)).toBe('idle')
  await walk.dispose()
  // Start the remounted scene from its static pose, then observe the
  // native track in the walking frame rather than after driver round trips.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('button', { name: 'Nuvyn 首页', exact: true }).click()
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const remounted = await page.waitForFunction(() => {
    const track = document.querySelector('.home-cat[data-pose="walk"] .cat-track')
    const count = track?.getAnimations().length
    return count ? { count } : false
  }, undefined, { timeout: 7000, polling: 'raf' })
  expect(await remounted.jsonValue()).toEqual({ count: 1 })
  await remounted.dispose()
  expect(errors).toEqual([])
})

for (const [kind, seed] of [['chase', .45], ['roll', .7], ['carry', .96]] as const) {
  test(`Home cat makes contact before ${kind} and releases a single ball on interruption`, async ({ page }) => {
    // Start with the actual static preference so the autonomous timer cannot
    // elapse while a slow browser mounts Home. Arm the observation and then
    // enable motion to exercise the normal first autonomous action.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    const stage = page.locator('.home-cat')
    await expect(stage).toHaveAttribute('data-pose', 'static')
    await page.getByRole('button', { name: '互动选项' }).click()
    await stage.evaluate((el, { kind, seed }) => {
      let second = false
      Math.random = () => {
        if (second) return seed
        second = true
        queueMicrotask(() => { second = false })
        return .8
      }
      const track = el.querySelector('.cat-ball-track')!
      const initialX = track.getBoundingClientRect().x
      const first = kind === 'chase' ? 'yarn-tap' : `yarn-${kind}`
      let contact: { embedded: string | null; visibility: string } | undefined
      let together = false
      let interrupted = false
      const observer = new MutationObserver(() => {
        const pose = el.getAttribute('data-pose')
        if (pose === first && !contact) {
          contact = { embedded: el.getAttribute('data-embedded-yarn'), visibility: getComputedStyle(el.querySelector('.cat-ball')!).visibility }
        }
        if (pose === 'run') {
          const observeChase = () => {
            if (el.getAttribute('data-pose') !== 'run') return
            if (track.getAnimations().length && el.querySelector('.cat-track')!.getAnimations().length && track.getBoundingClientRect().x > initialX) {
              together = true
            } else {
              requestAnimationFrame(observeChase)
            }
          }
          observeChase()
        }
        if (interrupted) {
          if (pose === 'idle') {
            el.setAttribute('data-test-cancelled-play-idle', String(track.getAnimations({ subtree: true }).length))
            observer.disconnect()
          }
          return
        }
        if (pose !== `yarn-${kind}` || !el.hasAttribute('data-embedded-yarn')) return
        interrupted = true
        const actor = el.querySelector('.cat-track')!.getBoundingClientRect()
        const [x, y] = getComputedStyle(el).getPropertyValue('--cat-pivot').split(' ').map(parseFloat)
        const expected = el.getAttribute('data-facing') === 'right' ? actor.left + x! : actor.right - x!
        document.querySelector<HTMLButtonElement>('#home-cat-actions button')!.click()
        const ball = el.querySelector('.cat-ball')!.getBoundingClientRect()
        const floor = el.querySelector('.cat-ball-ground')!.getBoundingClientRect()
        const bounds = track.getBoundingClientRect()
        const landing = el.querySelector('.cat-ball-lift')!.getAnimations()[0]?.effect as KeyframeEffect | undefined
        el.setAttribute('data-test-cancelled-play', JSON.stringify({
          contact, together, replacement: el.getAttribute('data-pose'),
          dx: Math.abs(ball.left + ball.width / 2 - expected),
          dy: Math.abs(ball.top + ball.height / 2 - actor.top - y!),
          actorShift: el.querySelector('.cat-track')!.getBoundingClientRect().left - actor.left,
          shadowAtFloor: Math.abs(floor.bottom - bounds.bottom) < .5,
          landing: landing ? { duration: Number(landing.getTiming().duration), offsets: landing.getKeyframes().map(f => f.offset),
            heights: landing.getKeyframes().map(f => new DOMMatrixReadOnly(String(f.transform)).m42) } : null,
        }))
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-pose'] })
    }, { kind, seed })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(stage).toHaveAttribute('data-test-cancelled-play', /replacement/, { timeout: 9500 })
    const result = JSON.parse((await stage.getAttribute('data-test-cancelled-play'))!)
    expect(result.contact).toEqual({ embedded: 'true', visibility: 'hidden' })
    if (kind === 'chase') expect(result.together).toBe(true)
    expect(result.replacement).toBe('petting')
    expect(result.dx).toBeLessThan(1)
    expect(result.dy).toBeLessThan(1)
    expect(result.actorShift).toBeCloseTo(0, 1)
    expect(result.shadowAtFloor).toBe(true)
    if (kind !== 'chase') {
      const landing = result.landing!
      expect(landing).not.toBeNull()
      expect(landing.duration).toBeLessThan(310)
      expect(landing.offsets).toHaveLength(4)
      expect(landing.heights[0]).toBeLessThan(-3)
      expect(landing.heights[1]).toBe(0)
      expect(landing.heights[2]).toBeGreaterThan(landing.heights[0]!)
      expect(landing.heights[2]).toBeLessThan(0)
      expect(landing.heights[3]).toBe(0)
    }
    await expect(stage).toHaveAttribute('data-test-cancelled-play-idle', '0')
    await expect(stage.locator('.cat-ball')).toBeVisible()
  })
}

test('Sprite yarn poses use the embedded ball without painting a second copy', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .83 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const scene = page.locator('.home-cat')
  const yarn = scene.locator('.cat-ball-track')
  await expect(yarn).toBeVisible()
  // Capture visibility while the embedded pose is on screen, not several
  // locator round trips later when the ball may legitimately be released.
  const contact = await page.waitForFunction(() => {
    const el = document.querySelector('.home-cat[data-pose="yarn-tangled"]')
    if (!el) return false
    return { embedded: el.getAttribute('data-embedded-yarn'), visibility: getComputedStyle(el.querySelector('.cat-ball-track')!).visibility }
  }, undefined, { timeout: 12_000, polling: 'raf' })
  expect(await contact.jsonValue()).toEqual({ embedded: 'true', visibility: 'hidden' })
  await contact.dispose()
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(yarn).toBeVisible()
  await expect(scene).not.toHaveAttribute('data-embedded-yarn', 'true')
})

test('Activity opens each historical file of one commit after moving, renaming and reusing a path', async ({ page, request }) => {
  const created: string[] = []
  const prefix = 'recap-' + randomUUID()
  const original = ['literature/' + prefix + '-a', 'literature/' + prefix + '-b']
  const targets = ['archive/' + prefix + '-moved', 'literature/' + prefix + '-renamed']
  try {
    const notes = []
    for (const slug of original) notes.push(await createDoc(request, slug, '# ' + slug + '\n', created))
    const paths = original.map(path => path + '.md')
    const hashes = await request.post('/api/history/content-hashes', { data: { paths } })
    expect(hashes.ok(), await hashes.text()).toBe(true)
    const commit = await request.post('/api/history/commits', { data: { paths, expected: (await hashes.json()).hashes, message: 'Hidden commit message ' + prefix } })
    expect(commit.ok(), await commit.text()).toBe(true)
    const { sha } = await commit.json()
    for (const [i, targetPath] of targets.entries()) {
      const moved = await request.patch('/api/posts/' + original[i], { data: { targetPath } })
      expect(moved.ok(), await moved.text()).toBe(true)
      created[i] = targetPath
    }
    await createDoc(request, original[0]!, 'Replacement', created)
    await page.goto('/')
    for (const [i, note] of notes.entries()) {
      // Return through the real Home entry point between historical files.
      // A second full document reload re-evaluates the entire Note chunk and
      // makes this identity test depend on cold browser startup throughput.
      if (i > 0) {
        await page.getByRole('button', { name: 'Nuvyn 首页', exact: true }).click()
        await expect(page).toHaveURL('/')
      }
      await page.locator('.activity-cell[aria-current="date"]').click()
      const group = page.locator('.recap-note').filter({ hasText: prefix })
      await expect(group).toHaveCount(1)
      await expect(group).not.toContainText('Hidden commit message')
      await expect(group.locator('small')).toHaveCount(1)
      await expect(group.getByRole('button').first().locator('small')).toBeVisible()
      await expect(group.getByRole('button').last().locator('small')).toHaveCount(0)
      await expect(group.getByRole('button')).toHaveCount(2)
      const version = page.waitForResponse(response => {
        const url = new URL(response.url())
        return url.pathname === '/api/history/file' && url.searchParams.get('path') === paths[i] && url.searchParams.get('ref') === sha
      })
      await group.getByRole('button').nth(i).click()
      await expect(page).toHaveURL('/note/' + note.documentId)
      expect((await (await version).json()).content).toBe(note.raw)
      await expect(page.locator('.history-comparison-pane .history-diff-stats')).toBeVisible()
    }
  } finally { await cleanupCreatedPaths(request, created) }
})

test('Activity replaces a stale page once and refreshes both the recap and the year', async ({ page }) => {
  const date = Temporal.Now.plainDateISO('Asia/Shanghai').toString()
  const cursors: (string | null)[] = []
  let changed = false
  const counts = () => ({ ...emptyHomeActivityCounts(), board: changed ? 1 : 51 })
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: { today: date, days: [{ date, ...counts() }] } }))
  await page.route('**/api/home/activity/day?**', route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    cursors.push(cursor)
    if (cursor) {
      changed = true
      return route.fulfill({ status: 409, json: { code: 'home-activity-changed' } })
    }
    const items = Array.from({ length: changed ? 1 : 50 }, (_, i) => ({ kind: 'board', id: String(i), at: i, title: changed ? 'Current' : 'Stale' }))
    return route.fulfill({ json: { date, today: date, items, counts: counts(), cursor: changed ? null : 'previous:50' } })
  })
  await page.goto('/')
  const cell = page.locator(`[data-activity-date="${date}"]`)
  await expect(cell).toHaveAccessibleName(/51 次活动$/)
  await cell.click()
  const dialog = page.locator('.daily-activity-modal')
  await expect(dialog.getByText('Stale')).toHaveCount(50)
  await dialog.getByRole('button', { name: '加载更多' }).click()
  await expect(dialog.getByText('Current')).toHaveCount(1)
  await expect(dialog.getByText('Stale')).toHaveCount(0)
  await expect(dialog.locator('.recap-total')).toHaveText('1 次活动')
  await expect(dialog.locator('.recap-category strong')).toHaveText('1')
  await expect(cell).toHaveAccessibleName(/1 次活动$/)
  expect(cursors).toEqual([null, 'previous:50', null])
})

test('Activity opens an empty date in the recap and preserves Home', async ({ page }) => {
  const year = Temporal.Now.plainDateISO('Asia/Shanghai').year - 1
  const date = `${year}-01-07`
  const legacyRequests: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.endsWith('/diary/life/home-activity') || path.endsWith('/ledger/finance-calendar')) legacyRequests.push(path)
  })
  await page.goto('/')
  const activity = page.getByRole('region', { name: '年度活动', exact: true })
  await activity.getByRole('button', { name: '上一年', exact: true }).click()
  const cell = activity.locator(`[data-activity-date="${date}"]`)
  await expect(cell).toHaveAttribute('data-level', '0')
  await expect(page.getByRole('region', { name: '时间轴', exact: true })).toHaveCount(0)
  await cell.click()
  const dialog = page.getByRole('dialog', { name: /活动回顾/ })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('当天没有活动')).toBeVisible()
  await expect(page).toHaveURL('/')
  await dialog.getByRole('button', { name: '上一日', exact: true }).click()
  await expect(dialog.locator('.recap-date strong')).toHaveText('6')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(legacyRequests).toEqual([])
})


test('Activity permits the next Ledger year and never retries a failed first page automatically', async ({ page }) => {
  const year = Temporal.Now.plainDateISO('Asia/Shanghai').year + 1
  const date = year + '-01-01'
  let calls = 0
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: { today: date, days: [] } }))
  await page.route('**/api/home/activity/day?**', route => {
    calls++
    return route.fulfill({ status: 409, json: { code: 'home-activity-changed' } })
  })
  await page.goto('/')
  const years = page.locator('.activity-years')
  await expect(years.getByRole('button', { name: '下一年' })).toBeEnabled()
  await expect(years.locator('span[aria-live]')).toHaveText(String(year - 1))
  await years.getByRole('button', { name: '下一年' }).click()
  await page.locator(`[data-activity-date="${date}"]`).click()
  await expect(page.locator('.daily-activity-modal').getByRole('button', { name: '重试' })).toBeVisible()
  expect(calls).toBe(1)
})

for (const recovering of [false, true]) test(`Activity drops a pending authorized ${recovering ? 'snapshot recovery' : 'recap'} response immediately on Diary lock`, async ({ page, request, baseURL }) => {
  test.setTimeout(75_000)
  const password = 'e2e-diary-access-password-strong-123'
  const date = `${Temporal.Now.plainDateISO('Asia/Shanghai').year - 1}-07-13`
  const originalMode = (await (await request.get('/api/diary/access/status')).json()).mode
  const origin = { Origin: baseURL!, 'X-Diary-Time-Zone': 'Asia/Shanghai' }
  const privateEntry = 'Activity late response private fixture'
  let originalDay: { moodId: string | null; entries: string[]; version: number } | undefined
  const modal = page.getByRole('dialog', { name: /活动回顾/ })
  if (originalMode !== 'protected') {
    const policy = await request.post('/api/diary/access/policy', { headers: origin, data: { mode: 'protected', password } })
    expect(policy.ok(), await policy.text()).toBe(true)
  }
  expect((await request.post('/api/diary/access/lock', { headers: origin })).ok()).toBe(true)
  try {
    await page.goto('/')
    const unlockResponse = page.waitForResponse(response => response.url().endsWith('/api/diary/access/unlock'))
    await page.getByRole('button', { name: '解锁日程活动', exact: true }).click()
    await page.locator('.diary-access-dialog #diary-access-password').fill(password)
    await page.locator('.diary-access-dialog').getByRole('button', { name: '解锁', exact: true }).click()
    const unlocked = await unlockResponse
    expect(unlocked.ok()).toBe(true)
    const { capability } = await unlocked.json()
    const headers = { ...origin, [NUVYN_DIARY_ACCESS_CAPABILITY_HEADER]: capability }
    originalDay = await (await request.get(`/api/diary/life/days/${date}`, { headers })).json()
    const seeded = await request.put(`/api/diary/life/days/${date}`, { headers, data: { moodId: null, entries: [privateEntry], expectedVersion: originalDay!.version } })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    const activity = page.getByRole('region', { name: '年度活动', exact: true })
    await activity.getByRole('button', { name: '上一年', exact: true }).click()
    const cell = activity.locator(`[data-activity-date="${date}"]`)
    await expect(cell).toHaveAccessibleName(/1 次活动$/)
    let release!: () => void
    let capture!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const received = new Promise<void>(resolve => { capture = resolve })
    let first = true
    await page.route('**/api/home/activity/day?**', async route => {
      if (recovering && new URL(route.request().url()).searchParams.has('cursor')) {
        await route.fulfill({ status: 409, json: { code: 'home-activity-changed' } })
        return
      }
      const response = await route.fetch()
      if (response.ok() && (await response.json()).counts.diary > 0) {
        if (recovering && first) {
          first = false
          await route.fulfill({ response, json: { ...await response.json(), cursor: 'stale:50' } })
          return
        }
        capture()
        await gate
      }
      await route.fulfill({ response }).catch(() => {})
    })
    try {
      await cell.click()
      if (recovering) {
        await expect(modal.getByText(privateEntry)).toBeVisible()
        await modal.getByRole('button', { name: '加载更多' }).click()
      }
      await received
      await expect(modal).toBeVisible()
      await expect(modal.getByText(privateEntry)).toHaveCount(0)
      expect((await request.post('/api/diary/access/lock', { headers: origin })).ok()).toBe(true)
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(modal.locator('.recap-total')).toHaveText('0 次活动')
      await expect(modal.getByText(privateEntry)).toHaveCount(0)
    } finally {
      release()
      await page.unrouteAll({ behavior: 'wait' })
    }
    await expect(modal.locator('.recap-section')).toHaveCount(0)
    await expect(cell).toHaveAccessibleName(/0 次活动$/)
    await page.keyboard.press('Escape')
  } finally {
    if (originalDay) {
      const reopened = await request.post('/api/diary/access/unlock', { headers: origin, data: { password, rememberDevice: false } })
      if (reopened.ok()) {
        const { capability } = await reopened.json()
        const headers = { ...origin, [NUVYN_DIARY_ACCESS_CAPABILITY_HEADER]: capability }
        const current = await (await request.get(`/api/diary/life/days/${date}`, { headers })).json()
        await request.put(`/api/diary/life/days/${date}`, { headers, data: { moodId: originalDay.moodId, entries: originalDay.entries, expectedVersion: current.version } })
      }
    }
    if (originalMode !== 'protected') {
      const restore = await request.post('/api/diary/access/policy', { headers: origin, data: { mode: 'standard', password } })
      expect(restore.ok(), await restore.text()).toBe(true)
    } else {
      await request.post('/api/diary/access/lock', { headers: origin })
    }
  }
})

test('Diary date links retain the highlighted day on reload without opening a record', async ({ page }) => {
  const date = `${Temporal.Now.plainDateISO('Asia/Shanghai').year - 1}-01-07`
  await page.goto(`/diary?date=${date}`)
  await page.locator('.diary-life-calendar').waitFor({ state: 'visible' })
  await page.reload()
  const selected = page.locator(`.diary-life-calendar [data-date="${date}"] .life-date-action`)
  await selected.waitFor({ state: 'visible' })
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.diary-life-dialog')).toHaveCount(0)
})

test('Phone Home is the entry, renders only three panels, and stays on Home when resized', async ({ page, request }) => {
  const { user } = await (await request.get('/api/auth/status')).json()
  const key = ownerScopedStorageKey('nuvyn.workspace.default', user)
  const desktopRequests: string[] = []
  const ledgerRequests: string[] = []
  page.on('request', outgoing => {
    const path = new URL(outgoing.url()).pathname
    if (/^\/api\/(projects(?:\b|\/)|home\/(?:recent|activity))/.test(path)) desktopRequests.push(path)
    if (path === '/api/ledger/budgets/current/overview') ledgerRequests.push(path)
  })
  const home = page.locator('.home-page')
  const phonePanels = async () => {
    await expect(home).toBeVisible()
    await expect(home.locator('.home-panel')).toHaveCount(3)
    await expect(home.locator('.home-panel h2')).toHaveText(['即将发生', '预算', '支出构成'])
    await expect(page.locator('.home-cat, #home-cat-nav-controls')).toHaveCount(0)
    await expect(page.getByTestId('mobile-workspace-selector')).toHaveText('首页')
    await expect(page.locator('.navbar-inner')).toHaveCSS('height', '36px')
    await expect(page.locator('.navbar .brand-wordmark')).toBeHidden()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  }

  await page.setViewportSize({ width: 430, height: 850 })
  await page.goto('/diary')
  await page.evaluate(key => localStorage.setItem(key, 'board'), key)
  await page.goto('/')
  await expect(page).toHaveURL('/')
  await phonePanels()
  await expect.poll(() => ledgerRequests.length).toBeGreaterThan(0)
  expect(desktopRequests).toEqual([])
  await page.goto('/projects?create=1')
  await expect(page).toHaveURL('/')
  await phonePanels()
  await page.goto('/collection/723622ef-e8d5-4946-ba11-1090a2c40905')
  await expect(page).toHaveURL('/')
  await phonePanels()
  expect(desktopRequests).toEqual([])

  await selectWorkspace(page, 'ledger')
  await page.reload()
  await expect(page).toHaveURL('/ledger')
  await page.getByTestId('mobile-workspace-selector').click()
  const picker = page.getByRole('dialog', { name: '切换工作区' })
  await expect(picker.locator('.workspace-switcher-card')).toHaveCount(4)
  await expect(picker.getByTestId('workspace-switcher-home')).toHaveCount(0)
  await expect(picker.getByTestId('workspace-switcher-ledger')).toHaveAttribute('aria-current', 'page')
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await page.locator('.navbar button:has(.brand-logo)').click()
  await expect(page).toHaveURL('/')
  await phonePanels()
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull()

  await page.context().clearCookies()
  await page.goto('/?from=phone')
  await expect(page).toHaveURL(/\/login\?/)
  await page.locator('#login-username').fill('e2e-owner')
  await page.locator('#login-password').fill('e2e-owner-password-strong-123')
  await page.locator('form button[type="submit"]').click()
  await expect(page).toHaveURL('/?from=phone')
  await phonePanels()
  expect(desktopRequests).toEqual([])

  await page.setViewportSize({ width: 760, height: 850 })
  await expect(page.locator('.home-cat')).toBeVisible()
  await expect(page.locator('#home-cat-nav-controls .cat-controls')).toBeVisible()
  await expect(home.locator('.home-panel-heading h2')).toHaveText(['项目', '年度活动', '即将发生', '最近访问', '预算', '支出构成'])
  await expect.poll(() => desktopRequests.some(path => path.startsWith('/api/home/recent'))).toBe(true)
  // A temporary 1px screenshot viewport must not alter navigation.
  await page.setViewportSize({ width: 1, height: 850 })
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(page).toHaveURL('/?from=phone')
  await page.setViewportSize({ width: 430, height: 850 })
  await phonePanels()
  await expect(page).toHaveURL('/?from=phone')
  await page.setViewportSize({ width: 320, height: 700 })
  await phonePanels()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('.home-cat')).toBeVisible()
  await expect(home.locator('.home-panel-heading h2')).toHaveText(['项目', '年度活动', '即将发生', '最近访问', '预算', '支出构成'])
  await expect(page).toHaveURL('/?from=phone')
})

test('Home shows activity and recent visits, opens sources, and hides protected rows on lock', async ({ page, request, baseURL }) => {
  test.setTimeout(75_000)
  const password = 'e2e-diary-access-password-strong-123'
  const date = Temporal.Now.plainDateISO('Asia/Shanghai').subtract({ days: 1 }).toString()
  const earlier = Temporal.PlainDate.from(date).subtract({ days: 63 }).toString()
  const title = '周末散步'
  const today = Temporal.Now.plainDateISO('Asia/Shanghai')
  const previousActivityDay = `${today.year - 1}-01-05`
  const homeRequests: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.endsWith('/diary/life/home-activity')
        || (new URL(page.url()).pathname === '/' && path.endsWith('/ledger/finance-calendar'))) homeRequests.push(path)
  })
  const note = '这段日记正文不应出现在首页'
  const olderTitle = '读完《程序员修炼之道》'
  const futureTitle = '周末路线确认'
  const upcoming = page.getByRole('region', { name: '即将发生', exact: true })
  const recent = page.getByRole('region', { name: '最近访问', exact: true })
  const projects = page.getByRole('region', { name: '项目', exact: true })
  const notePaths: string[] = []
  const projectIds: string[] = []
  let boardId: string | undefined
  await ensureLedgerDashboardFixtures(request)
  const { categoryId, timezone } = await ensurePeriodNavigationFixtures(request)
  const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
  const occurredAt = Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: timezone, plainTime: '12:00' }).epochMilliseconds
  await createPeriodExpense(request, { accountId: account.id, categoryId, amountMinor: 3250, occurredAt, payee: '午餐', key: randomUUID() })
  const budget = page.getByRole('region', { name: '预算', exact: true })
  const setBudget = async (amountMinor: number | null) => {
    const response = await request.put('/api/ledger/budgets', { data: { kind: 'default', amountMinor } })
    expect(response.ok(), await response.text()).toBe(true)
    return await response.json()
  }
  await setBudget(null)

  const initialMode = await request.get('/api/diary/access/status')
  const originallyProtected = (await initialMode.json()).mode === 'protected'
  if (!originallyProtected) {
    const setPolicy = await request.post('/api/diary/access/policy', {
      headers: { Origin: baseURL! }, data: { mode: 'protected', password },
    })
    expect(setPolicy.status(), await setPolicy.text()).toBe(200)
  }
  const lock = await request.post('/api/diary/access/lock', { headers: { Origin: baseURL! } })
  expect(lock.ok()).toBe(true)

  const home = page.getByRole('button', { name: 'Nuvyn 首页', exact: true })
  const unlock = page.getByRole('button', { name: '解锁日程', exact: true })
  const showHome = async () => {
    await home.click()
    await expect(page.getByRole('heading', { level: 1, name: 'HOME' })).toBeVisible()
  }

  try {
    for (const [name, description] of [['Nuvyn', '整理本周验收清单'], ['English', '精读与词汇笔记'], ['Guitar', '']]) {
      const made = await request.post('/api/projects', { data: { name, description, pinned: true } })
      expect(made.status()).toBe(201)
      projectIds.push((await made.json()).project.id)
    }
    // The application shard shares a server with other specs. Seed a prior
    // visit and compare the complete Recent response before and after API-only
    // fixture creation, rather than assuming that no visits already exist.
    const priorSource = 'inbox/home-prior-visit-' + randomUUID()
    const priorNote = await request.post('/api/posts', { data: { path: priorSource, title: 'Prior visit' } })
    expect(priorNote.status(), await priorNote.text()).toBe(201)
    notePaths.push(priorSource)
    const priorDetail = await request.get('/api/posts/' + priorSource)
    expect(priorDetail.ok()).toBe(true)
    const priorId = (await priorDetail.json()).metadata.id
    const priorVisit = await request.post('/api/home/recent/notes/' + priorId)
    expect(priorVisit.status(), await priorVisit.text()).toBe(204)
    const initialRecentResponse = await request.get('/api/home/recent')
    expect(initialRecentResponse.ok()).toBe(true)
    const initialRecent = await initialRecentResponse.json()
    expect(initialRecent.items).toContainEqual(expect.objectContaining({ kind: 'note', id: priorId }))

    const source = 'inbox/home-reading-' + randomUUID().slice(0, 6)
    const { documentId } = await createDoc(request, source, '# Reading notes\n', notePaths)
    expect((await request.get('/api/posts/' + source)).ok()).toBe(true)
    const board = await request.post('/api/board', { data: { title: '产品草图', folderId: null } })
    expect(board.status()).toBe(201)
    boardId = (await board.json()).metadata.id
    expect(await (await request.get('/api/home/recent')).json()).toEqual(initialRecent)
    const recorded = page.waitForResponse(response => response.url().endsWith('/api/home/recent/notes/' + documentId))
    await page.goto('/note/' + documentId)
    expect((await recorded).status()).toBe(204)
    await page.goto('/board/' + boardId)
    await expect(page.getByTestId('board-editor-surface')).toBeVisible()
    await expect.poll(async () => {
      const response = await request.get('/api/home/recent')
      return (await response.json()).items.some((item: { id: string }) => item.id === boardId)
    }).toBe(true)
    // The Board editor is immersive and intentionally has no global logo.
    await page.goto('/')
    await expect(recent.getByRole('link', { name: /产品草图/ })).toHaveAttribute('href', '/board/' + boardId)
    await expect(recent.locator('a[href="/note/' + documentId + '"]')).toBeVisible()
    await expect(unlock).toBeVisible()
    await expect(budget.getByText('本周期未设置预算')).toBeVisible()
    expect((await setBudget(0)).budgetMinor).toBe(0)
    await page.reload()
    await expect(budget.getByRole('img', { name: /^零预算/ })).toBeVisible()
    await expect(budget.locator('.ring-label strong')).toHaveText('—')
    const configured = await setBudget(1)
    await page.reload()
    await expect(budget.getByRole('button', { name: '预算设置' })).toBeVisible()
    if (configured.spentMinor > 1) await expect(budget.getByText('已超支', { exact: true })).toBeVisible()
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/diary/access/unlock')),
      (async () => {
        await unlock.click()
        const dialog = page.locator('.diary-access-dialog')
        await dialog.locator('#diary-access-password').fill(password)
        await page.getByTestId('diary-remember-device').click()
        await dialog.getByRole('button', { name: '解锁', exact: true }).click()
      })(),
    ])
    expect(response.ok()).toBe(true)
    const { capability } = await response.json()
    const headers = { Origin: baseURL!, [NUVYN_DIARY_ACCESS_CAPABILITY_HEADER]: capability, 'X-Diary-Time-Zone': 'Asia/Shanghai' }
    const save = async (path: string, data: object) => {
      const result = await request.put(`/api/diary/life${path}`, { data, headers })
      expect(result.status(), await result.text()).toBe(200)
    }
    const daily = await request.get(`/api/diary/life/days/${date}`, { headers })
    const version = (await daily.json()).version
    await save(`/days/${date}`, { moodId: null, entries: [note], expectedVersion: version })
    for (const [startDate, eventTitle] of [[date, title], [earlier, olderTitle], [previousActivityDay, '上一年活动']]) {
      await save(`/events/${randomUUID()}`, {
        title: eventTitle, description: 'private detail', emoji: '🎯', type: 'milestone',
        startDate, endDate: startDate, recurrence: 'none', allDay: true, startTime: null, endTime: null,
        isPrimary: false, showCountdown: false, expectedVersion: 0,
      })
    }
    const taskId = randomUUID()
    await save(`/tasks/${taskId}`, { title: '整理家庭账单', description: '', startDate: null, dueDate: date, dueTime: null, expectedVersion: 0 })
    const complete = await request.post(`/api/diary/life/tasks/${taskId}/complete`, { headers, data: { expectedVersion: 1 } })
    expect(complete.status(), await complete.text()).toBe(200)

    const upcomingDate = Temporal.Now.plainDateISO('Asia/Shanghai').add({ days: 2 }).toString()
    const upcomingEvent = randomUUID()
    await save(`/events/${upcomingEvent}`, {
      title: futureTitle, description: 'Do not expose this', emoji: '🎯', type: 'milestone',
      startDate: upcomingDate, endDate: upcomingDate, recurrence: 'none', allDay: true, startTime: null, endTime: null,
      isPrimary: false, showCountdown: false, expectedVersion: 0,
    })
    await save(`/tasks/${randomUUID()}`, {
      title: '打印手册', description: '', startDate: null, dueDate: upcomingDate, dueTime: null, expectedVersion: 0,
    })
    await page.reload() // Existing remember-device restores access after reload.
    await expect(unlock).toBeHidden()
    const upcomingEventRow = upcoming.getByRole('button', { name: new RegExp(futureTitle) })
    await expect(upcomingEventRow).toBeVisible()
    await expect(upcomingEventRow.locator('img')).toHaveAttribute('src', '/emoji/event-goal.svg')
    await expect(upcoming.getByText('整理家庭账单')).toHaveCount(0)
    await expect(upcoming.getByText('Do not expose this')).toHaveCount(0)
    if (await page.locator('html').getAttribute('data-theme') === 'dark') await page.locator('.theme-toggle').click()
    const wide = await upcoming.boundingBox()
    const recentWide = await recent.boundingBox()
    expect(wide?.y).toBe(recentWide?.y)
    expect(wide?.height).toBe(recentWide?.height)
    expect(wide?.width).toBe(recentWide?.width)
    await page.setViewportSize({ width: 820, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await expect(upcoming.getByText(futureTitle)).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    const activity = page.getByRole('region', { name: '年度活动', exact: true })
    const oldCell = activity.locator(`[data-activity-date="${earlier}"]`)
    if (earlier.slice(0, 4) !== Temporal.Now.plainDateISO('Asia/Shanghai').toString().slice(0, 4)) {
      await activity.getByRole('button', { name: '上一年' }).click()
    }
    await expect(oldCell).toHaveAttribute('data-level', '1')
    await oldCell.hover()
    await expect(activity.getByRole('tooltip')).toContainText('1 次活动')
    await expect(activity.getByRole('tooltip')).not.toContainText('日程：1')
    await expect(activity.getByRole('tooltip')).not.toContainText('日记：')
    await expect(activity.getByRole('tooltip')).not.toContainText('支出：')
    await expect(activity.locator('button.activity-cell[tabindex="0"]')).toHaveCount(1)
    if (earlier.slice(0, 4) !== date.slice(0, 4)) await activity.getByRole('button', { name: '下一年' }).click()
    const mixed = activity.locator(`[data-activity-date="${date}"]`)
    await expect(mixed).toHaveAccessibleName(/3 次活动$/)
    await mixed.hover()
    await expect(activity.getByRole('tooltip')).toContainText('3 次活动')
    await expect(activity.getByRole('tooltip')).not.toContainText('32.50')
    if (earlier.slice(0, 4) !== date.slice(0, 4)) await activity.getByRole('button', { name: '上一年' }).click()
    await oldCell.click()
    const activityModal = page.getByRole('dialog', { name: /活动回顾/ })
    await expect(activityModal).toBeVisible()
    await expect(activityModal.locator('.recap-total')).toHaveText('1 次活动')
    await expect(activityModal.locator('.recap-section')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(activityModal).toHaveCount(0)
    await showHome()
    await activity.getByRole('button', { name: '上一年' }).click()
    await expect(activity.locator(`[data-activity-date="${previousActivityDay}"]`)).toHaveAttribute('data-level', '1')
    await expect(page.getByRole('region', { name: '时间轴', exact: true })).toHaveCount(0)
    expect(homeRequests).toEqual([])

    await budget.getByRole('button', { name: '预算设置' }).click()
    await expect(page).toHaveURL('/')
    const budgetModal = page.getByRole('dialog', { name: '预算设置', exact: true })
    await expect(budgetModal.getByRole('heading', { name: '周期预算' })).toBeVisible()
    const monthAmount = budgetModal.getByRole('textbox', { name: '所选周期预算', exact: true })
    await monthAmount.fill('1200')
    await budgetModal.locator('form').filter({ has: page.getByRole('textbox', { name: '所选周期预算', exact: true }) }).getByRole('button', { name: '保存', exact: true }).click()
    await expect(budgetModal.getByText('使用独立预算')).toBeVisible()
    await budgetModal.getByRole('button', { name: '恢复默认', exact: true }).click()
    await expect(budgetModal.getByText('使用默认预算')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(budgetModal).toBeHidden()
    await showHome()
    await selectWorkspace(page, 'note')
    await showHome()

    await page.setViewportSize({ width: 760, height: 850 })
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(upcoming.getByText(futureTitle)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await expect(recent.getByRole('link', { name: /产品草图/ })).toBeVisible()

    await page.getByTestId('account-button').click()
    await page.getByTestId('account-lock-diary').click()
    await expect(unlock).toBeVisible()
    await expect(upcoming.getByText(futureTitle)).toHaveCount(0)
    await expect(activity.getByRole('button', { name: '解锁日程活动' })).toBeVisible()
    await expect(activity.locator('.activity-cell:not([data-level="0"])')).toHaveCount(2)
    await expect(activity.locator('button[aria-label*="完成待办"]')).toHaveCount(0)
    const ledgerCell = activity.locator(`[data-activity-date="${date}"]`)
    await expect(ledgerCell).toHaveAccessibleName(/1 次活动$/)
    await expect(ledgerCell).not.toHaveAccessibleName(/日记：|日程：/)
    const upcomingLocked = await request.get('/api/diary/life/home-upcoming')
    expect(upcomingLocked.status()).toBe(423)
    expect(await upcomingLocked.json()).toEqual({ code: 'diary-locked' })
    await expect(budget).toBeVisible()
    const annualLocked = await request.get(`/api/home/activity/year?year=${today.year}`, { headers: { 'X-Diary-Time-Zone': 'Asia/Shanghai' } })
    expect(annualLocked.status()).toBe(200)
    expect((await annualLocked.json()).days).toEqual([{ date, diary: 0, event: 0, task: 0, note: 0, board: 0, ledger: 1 }, { date: today.toString(), diary: 0, event: 0, task: 0, note: 0, board: 1, ledger: 0 }])
    await activity.locator(`[data-activity-date="${date}"]`).click()
    const lockedModal = page.getByRole('dialog', { name: /活动回顾/ })
    await expect(lockedModal).toBeVisible()
    await expect(lockedModal.locator('.recap-total')).toHaveText('1 次活动')
    await expect(lockedModal.locator('.recap-section')).toHaveCount(1)
    await expect(lockedModal.locator('.recap-section h3')).toHaveText('账本')
    await expect(lockedModal.locator('.activity-modal-title')).toHaveText('活动回顾')
    const activityRow = lockedModal.locator('.ledger-recent-row')
    await expect(activityRow.locator('.ledger-recent-amount')).toHaveText('-¥32.5')
    await expect(activityRow.locator('.ledger-recent-info small')).toHaveText(/^12:00 · .+ · .+$/)
    await expect(activityRow.locator('.ledger-recent-info small')).toContainText(account.name)
    // Compare actual computed styling of the same original transaction in both contexts.
    const recentStyle = (row: Locator) => row.evaluate(el => {
      const style = (target: Element, keys: string[]) => keys.map(key => getComputedStyle(target).getPropertyValue(key))
      return {
        row: style(el, ['display', 'min-height', 'gap', 'padding', 'border-radius', 'cursor', 'background-color']),
        icon: style(el.querySelector('.ledger-recent-icon')!, ['width', 'height', 'border-radius', 'font-size', 'font-weight', 'background-color', 'color']),
        title: style(el.querySelector('.ledger-recent-info strong')!, ['font-size', 'font-weight', 'color']),
        meta: style(el.querySelector('.ledger-recent-info small')!, ['font-size', 'font-weight', 'color']),
        amount: style(el.querySelector('.ledger-recent-amount')!, ['font-size', 'font-weight', 'color', 'font-variant-numeric', 'text-align']),
      }
    })
    await activityRow.hover()
    const recapStyle = await recentStyle(activityRow)
    await page.keyboard.press('Escape')
    await expect(lockedModal).toHaveCount(0)
    await selectWorkspace(page, 'ledger')
    const originalRow = page.getByTestId('ledger-recent-transactions').locator('.ledger-recent-row').filter({ hasText: '午餐' })
    await expect(originalRow).toBeVisible()
    await originalRow.hover()
    expect(await recentStyle(originalRow)).toEqual(recapStyle)
    await showHome()

    // A stale authorized annual response cannot repopulate a locked heatmap.
    let release!: () => void
    let captured!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fetched = new Promise<void>(resolve => { captured = resolve })
    await page.route('**/api/home/activity/year?year=**', async route => {
      const response = await route.fetch()
      if (response.ok() && (await response.json()).days.some((day: { diary: number }) => day.diary > 0)) {
        captured()
        await gate
      }
      await route.fulfill({ response }).catch(() => {})
    })
    try {
      await unlock.click()
      const dialog = page.locator('.diary-access-dialog')
      await dialog.locator('#diary-access-password').fill(password)
      await dialog.getByRole('button', { name: '解锁', exact: true }).click()
      await fetched
      await page.getByTestId('account-button').click()
      const lockedYear = page.waitForResponse(response => response.url().includes('/api/home/activity/year?')
        && !response.request().headers()[NUVYN_DIARY_ACCESS_CAPABILITY_HEADER.toLowerCase()])
      await page.getByTestId('account-lock-diary').click()
      await expect(unlock).toBeVisible()
      // Let the public request finish before removing the route handling both requests.
      expect((await lockedYear).ok()).toBe(true)
    } finally {
      release()
      await page.unrouteAll({ behavior: 'wait' })
    }
    await expect(upcoming.getByText(futureTitle)).toHaveCount(0)
    await expect(activity.locator('.activity-cell:not([data-level="0"])')).toHaveCount(2)
    await expect(activity.locator('button[aria-label*="完成待办"]')).toHaveCount(0)
    await expect(ledgerCell).toHaveAccessibleName(/1 次活动$/)


  } finally {
    await setBudget(null)
    for (const id of projectIds) await request.delete('/api/projects/' + id)
    if (boardId) await request.delete('/api/board/' + boardId)
    await cleanupCreatedPaths(request, notePaths)
    if (!originallyProtected) {
      const restored = await request.post('/api/diary/access/policy', {
        headers: { Origin: baseURL! }, data: { mode: 'standard', password },
      })
      expect(restored.status(), await restored.text()).toBe(200)
    }
  }
})
