import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { NUVYN_BROWSER_STORAGE_KEYS, ownerScopedStorageKey } from '../src/technicalNamespace'
import { NUVYN_DIARY_ACCESS_CAPABILITY_HEADER } from '../shared/technicalNamespace'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc } from './helpers/edit-program'
import { createPeriodExpense, ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'
import { selectWorkspace } from './helpers/workspace-navigation'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } })

test('Home keeps project actions visible when no project is pinned', async ({ page }) => {
  await page.goto('/')
  const projects = page.getByRole('region', { name: '项目', exact: true })
  await expect(projects.getByRole('list')).toHaveCount(0)
  await expect(projects.getByRole('link', { name: '新建项目' })).toBeVisible()
  await expect(projects.getByRole('link', { name: '全部项目' })).toBeVisible()
})

test('Home cat moves independently of yarn and stops safely on resize or reduced motion', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .55 }) // weighted Walk, including a destination to the right
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const header = page.locator('.home-page-heading')
  const stage = header.locator('.home-cat')
  const cat = stage.locator('.cat-track')
  const yarn = stage.locator('.cat-ball-track')
  await expect(page.getByRole('heading', { level: 1, name: 'HOME' })).toHaveClass('sr-only')
  await expect(stage).toHaveAttribute('aria-hidden', 'true')
  await expect(cat.locator('.cat-sprite')).toHaveCount(1)
  await expect.poll(() => cat.locator('.cat-sprite').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('poses')
  const initialCat = await cat.boundingBox()
  const initialYarn = await yarn.boundingBox()
  const initialHeader = await header.boundingBox()

  await expect(stage).toHaveAttribute('data-pose', 'walk', { timeout: 7000 })
  await expect.poll(async () => (await cat.boundingBox())!.x - initialCat!.x).toBeGreaterThan(8)
  expect(await yarn.boundingBox()).toEqual(initialYarn)
  expect(await header.boundingBox()).toEqual(initialHeader)

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(stage).toHaveAttribute('data-pose', 'static')
  await expect.poll(() => stage.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(stage).toHaveAttribute('data-pose', 'idle')

  await page.setViewportSize({ width: 760, height: 850 })
  const inBounds = () => stage.evaluate(el => {
    const track = el.getBoundingClientRect()
    const date = el.nextElementSibling!.getBoundingClientRect()
    return track.right <= date.left && [...el.children].every(child => {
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

test('Cat interactions interrupt each other without queued actions or escaped props', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const scene = page.locator('.home-cat')
  const controls = page.getByRole('group', { name: '小黑猫互动' })
  const hand = controls.getByRole('button', { name: '抚摸' })
  const fish = controls.getByRole('button', { name: '喂食' })
  const wand = controls.getByRole('button', { name: '逗猫棒' })
  const cat = scene.locator('.cat-track')
  const prop = scene.locator('.cat-prop-track')
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(page.locator('.home-page-heading time')).toHaveCount(0)

  await hand.click()
  await expect(scene).toHaveAttribute('data-pose', 'petting')
  const petX = (await cat.boundingBox())!.x
  await hand.click()
  await expect.poll(async () => (await cat.boundingBox())!.x).toBe(petX)
  await expect(scene).toHaveAttribute('data-pose', 'idle')

  await fish.click()
  await expect(scene).toHaveAttribute('data-prop', 'fish')
  await expect(scene).toHaveAttribute('data-pose', 'eating')
  await expect(scene).toHaveAttribute('data-pose', 'satisfied')
  await expect(scene).not.toHaveAttribute('data-prop', 'fish')
  await expect(scene).toHaveAttribute('data-pose', 'idle')

  await wand.click()
  await expect(wand).toHaveAttribute('aria-pressed', 'true')
  await expect(scene).toHaveAttribute('data-pose', 'pounce')
  await expect(scene).toHaveAttribute('data-prop', 'wand')
  const lane = (await scene.boundingBox())!
  for (const item of [cat, prop, scene.locator('.cat-ball-track')]) {
    const box = (await item.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(lane.x - .5)
    expect(box.x + box.width).toBeLessThanOrEqual(lane.x + lane.width + .5)
  }
  await wand.click()
  await expect(wand).toHaveAttribute('aria-pressed', 'false')
  await expect(scene).not.toHaveAttribute('data-prop', 'wand')
  await expect(scene).toHaveAttribute('data-pose', 'idle')

  await fish.click()
  await hand.click()
  await expect(scene).toHaveAttribute('data-pose', 'petting')
  await expect(scene).not.toHaveAttribute('data-prop', 'fish')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(scene).toHaveAttribute('data-pose', 'static')
  const staticX = (await cat.boundingBox())!.x
  await wand.click()
  await expect(scene).toHaveAttribute('data-pose', 'teasing')
  expect((await cat.boundingBox())!.x).toBe(staticX)
  expect(await scene.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await fish.click()
  const actor = await scene.elementHandle()
  await page.getByRole('link', { name: '全部项目' }).click()
  await expect(scene).toHaveCount(0)
  expect(await actor!.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
})

test('Home cat keeps only the last interaction and cancels it on resize or hide', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const scene = page.locator('.home-cat')
  const controls = page.locator('.cat-controls')
  const active = controls.locator('button[data-active="true"]')
  await expect(scene).toHaveAttribute('data-pose', 'idle')

  // Retire several actions in the same task, before any abort continuations can run.
  await controls.evaluate(el => {
    const buttons = el.querySelectorAll('button')
    for (let i = 0; i < 8; i++) buttons.forEach(button => button.click())
  })
  await expect(active).toHaveAttribute('aria-label', '逗猫棒')
  await expect(scene).toHaveAttribute('data-pose', 'pounce')
  await expect(scene).toHaveAttribute('data-prop', 'wand')

  // Read after ResizeObserver delivery, while an uncancelled tease would still be running.
  expect(await scene.evaluate(async el => {
    el.style.flex = '0 0 68px'
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return el.hasAttribute('data-prop')
  })).toBe(false)
  await expect(active).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(scene).toHaveAttribute('data-pose', 'static')
  await controls.getByRole('button', { name: '喂食' }).click()
  await expect(scene).toHaveAttribute('data-prop', 'fish')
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
    return el.hasAttribute('data-prop')
  })).toBe(false)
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
  await page.goto('/')
  const scene = page.locator('.home-cat')
  const track = scene.locator('.cat-track')
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await track.evaluate(el => {
    el.animate = () => {
      Reflect.deleteProperty(el, 'animate')
      throw new Error('Injected cat motion failure')
    }
  })
  await page.getByRole('button', { name: '喂食' }).click()
  await expect.poll(() => track.evaluate(el => Object.hasOwn(el, 'animate'))).toBe(false)
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(scene).not.toHaveAttribute('data-prop')

  // Hold the next walk open so natural completion cannot mask missing cleanup.
  const walk = await page.waitForFunction(() => {
    const motion = document.querySelector('.home-cat[data-pose="walk"] .cat-track')?.getAnimations()[0]
    if (!motion) return
    motion.pause()
    return motion
  }, undefined, { timeout: 8000 })
  await page.getByRole('link', { name: '全部项目' }).click()
  await expect(scene).toHaveCount(0)
  expect(await walk.evaluate(animation => animation?.playState)).toBe('idle')
  await walk.dispose()
  await page.getByRole('button', { name: 'Nuvyn 首页', exact: true }).click()
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(scene).toHaveAttribute('data-pose', 'walk', { timeout: 7000 })
  expect(await track.evaluate(el => el.getAnimations().length)).toBe(1)
  expect(errors).toEqual([])
})

for (const [kind, seed] of [['chase', .45], ['roll', .7], ['carry', .96]] as const) {
  test(`Home cat makes contact before ${kind} and releases a single ball on interruption`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/')
    const stage = page.locator('.home-cat')
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    const original = await stage.locator('.cat-ball-track').boundingBox()
    // The action and its variant are drawn in the same turn after initial idle.
    await page.evaluate(variant => {
      let second = false
      Math.random = () => {
        if (second) return variant
        second = true
        queueMicrotask(() => { second = false })
        return .8
      }
    }, seed)

    const first = kind === 'chase' ? 'yarn-tap' : `yarn-${kind}`
    await page.waitForFunction(name => document.querySelector('.home-cat')?.getAttribute('data-pose') === name,
      first, { timeout: 9500 })
    await expect(stage.locator('.cat-ball')).toBeHidden()
    if (kind === 'chase') {
      const together = await page.waitForFunction(() => {
        const el = document.querySelector('.home-cat[data-pose="run"]')
        const ball = el?.querySelector('.cat-ball-track')
        if (ball?.getAnimations().length && el?.querySelector('.cat-track')?.getAnimations().length) {
          return ball.getBoundingClientRect().x
        }
      }, undefined, { timeout: 2500 })
      expect(await together.jsonValue()).toBeGreaterThan(original!.x)
      await page.waitForFunction(() => document.querySelector('.home-cat[data-pose="yarn-chase"]'))
    }

    const result = await stage.evaluate(el => {
      const actor = el.querySelector('.cat-track')!.getBoundingClientRect()
      const [x, y] = getComputedStyle(el).getPropertyValue('--cat-pivot').split(' ').map(parseFloat)
      const expected = el.getAttribute('data-facing') === 'right' ? actor.left + x! : actor.right - x!
      el.nextElementSibling!.querySelector('button')!.click()
      const ball = el.querySelector('.cat-ball')!.getBoundingClientRect()
      return {
        dx: Math.abs(ball.left + ball.width / 2 - expected),
        dy: Math.abs(ball.top + ball.height / 2 - actor.top - y!),
        actorShift: el.querySelector('.cat-track')!.getBoundingClientRect().left - actor.left,
      }
    })
    expect(result.dx).toBeLessThan(1)
    expect(result.dy).toBeLessThan(1)
    expect(result.actorShift).toBeCloseTo(0, 1)
    await expect(stage.locator('.cat-ball')).toBeVisible()
    await expect(stage).toHaveAttribute('data-pose', 'petting')
    await expect(stage).toHaveAttribute('data-pose', 'idle')
    expect(await stage.locator('.cat-ball-track').evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
  })
}

test('Sprite yarn poses use the embedded ball without painting a second copy', async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .83 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const scene = page.locator('.home-cat')
  const yarn = scene.locator('.cat-ball-track')
  await expect(yarn).toBeVisible()
  await expect(scene).toHaveAttribute('data-pose', 'yarn-tangled', { timeout: 12_000 })
  await expect(scene).toHaveAttribute('data-embedded-yarn', 'true')
  await expect(yarn).toBeHidden()
  await expect(scene).toHaveAttribute('data-pose', 'idle')
  await expect(yarn).toBeVisible()
  await expect(scene).not.toHaveAttribute('data-embedded-yarn', 'true')
})

test('Timeline pans and scales in a fixed viewport and locates empty historical dates', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const rail = page.locator('.timeline-scroll')
  const axis = page.getByRole('region', { name: '时间轴', exact: true })
  const activity = page.getByRole('region', { name: '年度活动', exact: true })
  const today = Temporal.Now.plainDateISO('Asia/Shanghai').toString()
  const readLeft = () => rail.evaluate(node => node.scrollLeft)
  await expect(rail).toBeVisible()
  await expect(axis.locator('.timeline-today')).toBeAttached()
  await expect.poll(readLeft).toBeGreaterThan(1000)
  await rail.scrollIntoViewIfNeeded()
  const height = (await axis.boundingBox())!.height
  const original = await readLeft()
  const box = (await rail.boundingBox())!
  await page.mouse.move(box.x + box.width * .31, box.y + 14)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .67, box.y + 14, { steps: 14 })
  await page.mouse.up()
  await expect.poll(readLeft).toBeLessThan(original - 250)
  const dragged = await readLeft()
  await page.mouse.wheel(-150, 0)
  await expect.poll(readLeft).toBeLessThan(dragged - 50)
  await expect(axis).toHaveAttribute('data-scale', 'week')
  // Dragging from a tick must pan rather than activating the tick on release.
  const tick = axis.locator('[data-tick]').filter({ visible: true })
  const midTick = tick.nth(Math.floor(await tick.count() / 2))
  const tickBox = (await midTick.boundingBox())!
  await page.mouse.move(tickBox.x + tickBox.width / 2, tickBox.y + tickBox.height / 2)
  const beforeTickDrag = await readLeft()
  await page.mouse.down()
  await page.mouse.move(tickBox.x + tickBox.width / 2 + 90, tickBox.y + tickBox.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect.poll(readLeft).toBeLessThan(beforeTickDrag - 50)
  await expect(axis.locator('[data-selected-date]')).toHaveCount(0)
  await expect(axis.getByRole('button', { name: '查看更早' })).toHaveCount(0)

  await activity.getByRole('button', { name: '上一年' }).click()
  const date = `${Number(today.slice(0, 4)) - 1}-02-28`
  await activity.locator(`[data-activity-date="${date}"]`).click()
  const selected = axis.locator(`[data-selected-date="${date}"]`)
  await expect(selected).toBeInViewport()
  const selectionCenter = async () => {
    const box = (await selected.boundingBox())!
    return box.x + box.width / 2
  }
  await expect(activity.locator(`[data-activity-date="${date}"]`)).toHaveAttribute('aria-pressed', 'true')
  const before = await selectionCenter()
  await axis.getByRole('button', { name: '日', exact: true }).click()
  await expect(axis).toHaveAttribute('data-scale', 'day')
  await expect(selected).toBeInViewport()
  expect(Math.abs(await selectionCenter() - before)).toBeLessThan(2)
  await axis.getByRole('button', { name: '月', exact: true }).click()
  await expect(selected).toBeInViewport()
  expect(Math.abs(await selectionCenter() - before)).toBeLessThan(2)
  expect((await axis.boundingBox())!.height).toBe(height)
  expect(await axis.locator('[data-tick]').count()).toBeLessThan(20)

  await axis.getByRole('button', { name: '今天', exact: true }).click()
  await expect(axis).toHaveAttribute('data-scale', 'month')
  await expect(selected).toHaveCount(0)
  await expect(axis.locator('.timeline-today')).toBeInViewport()
  // Activity must locate an empty date at the current scale, not silently reset to Week.
  await activity.locator(`[data-activity-date="${date}"]`).click()
  await expect(axis).toHaveAttribute('data-scale', 'month')
  await expect(selected).toBeInViewport()
  await expect(selected).toHaveText('02/28')
  await axis.getByRole('button', { name: '周', exact: true }).click()
  await axis.getByRole('button', { name: '今天', exact: true }).click()
  await page.setViewportSize({ width: 760, height: 850 })
  await rail.scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760)
  await expect(axis.locator('.timeline-today')).toBeInViewport()
})

test('Phone Home visits and live resizing use the saved workspace without starting Home requests', async ({ page, request }) => {
  const { user } = await (await request.get('/api/auth/status')).json()
  const key = ownerScopedStorageKey(NUVYN_BROWSER_STORAGE_KEYS.defaultWorkspace, user)
  const homeRequests: string[] = []
  page.on('request', outgoing => {
    if (/\/api\/(projects(?:\b|\/)|home\/recent|diary\/life\/home-(?:upcoming|activity))/.test(outgoing.url())) homeRequests.push(outgoing.url())
  })
  await page.setViewportSize({ width: 430, height: 850 })
  await page.goto('/diary')
  await page.evaluate(key => localStorage.setItem(key, 'diary'), key)
  await page.goto('/')
  await expect(page).toHaveURL('/diary')
  await expect(page.getByRole('button', { name: 'Nuvyn 首页' })).toHaveCount(0)
  await expect(page.locator('.home-page')).toHaveCount(0)
  await page.goto('/projects?create=1')
  await expect(page).toHaveURL('/diary')
  await page.reload()
  await expect(page).toHaveURL('/diary')
  expect(homeRequests).toEqual([])

  await page.evaluate(key => localStorage.setItem(key, 'ledger'), key)
  await page.goto('/')
  await expect(page).toHaveURL('/ledger')
  await expect(page.getByRole('button', { name: 'Nuvyn 首页' })).toHaveCount(0)

  await page.context().clearCookies()
  await page.goto('/?from=phone')
  await expect(page).toHaveURL(/\/login\?/)
  await page.locator('#login-username').fill('e2e-owner')
  await page.locator('#login-password').fill('e2e-owner-password-strong-123')
  await page.locator('form button[type="submit"]').click()
  await expect(page).toHaveURL('/ledger')
  expect(homeRequests).toEqual([])

  await page.setViewportSize({ width: 760, height: 850 })
  await page.getByRole('button', { name: 'Nuvyn 首页' }).click()
  await expect(page.locator('.home-cat')).toBeVisible()
  await page.setViewportSize({ width: 430, height: 850 })
  await expect(page).toHaveURL('/ledger')
  await expect(page.locator('.home-cat')).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page).toHaveURL('/ledger')
  await page.getByRole('button', { name: 'Nuvyn 首页' }).click()
  await expect(page.locator('.home-cat')).toBeVisible()
})

test('Home shows activity and recent visits, opens sources, and hides protected rows on lock', async ({ page, request, baseURL }) => {
  test.setTimeout(75_000)
  const password = 'e2e-diary-access-password-strong-123'
  const date = Temporal.Now.plainDateISO('Asia/Shanghai').subtract({ days: 1 }).toString()
  const earlier = Temporal.PlainDate.from(date).subtract({ days: 63 }).toString()
  const title = '周末散步'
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
  const submit = async (path: string, data: object) => {
    const response = await request.post(`/api/ledger/${path}`, { data, headers: { 'Idempotency-Key': randomUUID() } })
    expect(response.status(), await response.text()).toBe(201)
    return await response.json()
  }
  const credit = await submit('accounts', { name: '时间线测试信用卡', type: 'credit_card', nature: 'liability',
    openingDate: Temporal.PlainDate.from(date).subtract({ days: 1 }).toString(), openingBalanceMinor: 100000, currency: account.currency, note: '' })
  const [incomeCategory] = await (await request.get('/api/ledger/categories?kind=income')).json()
  await submit('transactions', { type: 'income', amountMinor: 987654321, accountId: account.id, categoryId: incomeCategory.id, occurredAt })
  await submit('transactions', { type: 'transfer', transferKind: 'repayment', fromAccountId: account.id, toAccountId: credit.id, amountMinor: 3000, occurredAt })
  const budget = page.getByRole('region', { name: 'BUDGET', exact: true })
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
  const timeline = page.getByRole('region', { name: '时间轴', exact: true })
  const day = timeline.locator(`[data-date="${date}"]`)
  const ledgerDay = timeline.locator(`[data-finance-date="${date}"]`)
  const rail = timeline.locator('.timeline-scroll')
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
    const source = 'inbox/home-reading-' + randomUUID().slice(0, 6)
    const { documentId } = await createDoc(request, source, '# Reading notes\n', notePaths)
    expect((await request.get('/api/posts/' + source)).ok()).toBe(true)
    const board = await request.post('/api/board', { data: { title: '产品草图', folderId: null } })
    expect(board.status()).toBe(201)
    boardId = (await board.json()).metadata.id
    expect(await (await request.get('/api/home/recent')).json()).toEqual({ items: [] })
    const recorded = page.waitForResponse(response => response.url().endsWith('/api/home/recent/notes/' + documentId))
    await page.goto('/note/' + documentId)
    expect((await recorded).status()).toBe(204)
    await page.goto('/board/' + boardId)
    await expect(page.getByTestId('board-editor-surface')).toBeVisible()
    // The Board editor is immersive and intentionally has no global logo.
    await page.goto('/')
    await expect(recent.getByRole('link', { name: /产品草图/ })).toHaveAttribute('href', '/board/' + boardId)
    await expect(recent.locator('a[href="/note/' + documentId + '"]')).toBeVisible()
    await expect(unlock).toBeVisible()
    await expect(budget).toHaveCount(0)
    await expect(ledgerDay).toBeVisible()
    expect((await setBudget(0)).budgetMinor).toBe(0)
    await page.reload()
    await expect(budget.getByText('零预算')).toBeVisible()
    const configured = await setBudget(1)
    await page.reload()
    await expect(budget.getByRole('link', { name: '月度支出预算' })).toHaveAttribute('href', '/ledger/budget')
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
    for (const [startDate, eventTitle] of [[date, title], [earlier, olderTitle]]) {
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
    await expect(day.getByRole('button', { name: new RegExp(title) })).toBeVisible()
    await expect(day.getByRole('button', { name: /日记记录/ })).toBeVisible()
    await expect(timeline.getByRole('button', { name: /整理家庭账单/ })).toBeVisible()
    await expect(timeline.getByText(note)).toHaveCount(0)
    await expect(timeline.getByRole('button', { name: new RegExp(olderTitle) })).toHaveCount(0)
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
    await timeline.getByRole('button', { name: '筛选动态类型' }).click()
    const ledgerFilter = page.getByRole('checkbox', { name: '账本' })
    const entry = day.getByRole('button', { name: new RegExp(title) })
    await expect(ledgerFilter).toBeVisible()
    await expect(page.getByRole('checkbox', { name: '日记' })).toBeVisible()
    const beforeFilter = await entry.boundingBox()
    const track = await day.evaluate(el => (el as HTMLElement).style.left)
    expect(await ledgerDay.evaluate(el => (el as HTMLElement).style.left)).toBe(track)
    await ledgerFilter.click()
    await expect(ledgerDay).toHaveCount(0)
    expect((await entry.boundingBox())?.x).toBe(beforeFilter?.x)
    await ledgerFilter.click()
    await expect(ledgerDay.locator('span')).toHaveText(['+¥9.9M', '−¥32.5', '¥30'])
    await expect(ledgerDay).toHaveAccessibleName(/收入.*9,876,543.21.*支出.*还款本金/)
    await timeline.getByRole('button', { name: '筛选动态类型' }).click()
    await expect(ledgerFilter).toBeHidden()
    await entry.hover()
    await expect(page.getByText(new RegExp(title))).toBeVisible()
    await expect(entry.locator('img')).toHaveAttribute('src', '/emoji/event-goal.svg')

    const activity = page.getByRole('region', { name: '年度活动', exact: true })
    const oldCell = activity.locator(`[data-activity-date="${earlier}"]`)
    if (earlier.slice(0, 4) !== Temporal.Now.plainDateISO('Asia/Shanghai').toString().slice(0, 4)) {
      await activity.getByRole('button', { name: '上一年' }).click()
    }
    await expect(oldCell).toHaveAttribute('data-level', '1')
    await oldCell.hover()
    await expect(activity.getByRole('tooltip')).toContainText('日记 0 · 日程 1 · 完成待办 0')
    await oldCell.click()
    await expect(timeline.locator('[data-selected-date]')).toHaveAttribute('data-selected-date', earlier)
    await expect(timeline.getByRole('button', { name: new RegExp(olderTitle) })).toBeInViewport()
    await expect(activity.locator('button.activity-cell[tabindex="0"]')).toHaveCount(1)
    await timeline.getByRole('button', { name: '月', exact: true }).click()
    await expect(timeline).toHaveAttribute('data-scale', 'month')
    await expect(timeline.locator('[data-selected-date]')).toHaveAttribute('data-selected-date', earlier)
    await expect(timeline.getByRole('button', { name: new RegExp(`放大月份.*${earlier.slice(0, 7)}`) }).first()).toBeInViewport()
    await timeline.getByRole('button', { name: new RegExp(`放大月份.*${earlier.slice(0, 7)}`) }).first().click()
    await expect(timeline).toHaveAttribute('data-scale', 'week')
    await timeline.getByRole('button', { name: '今天', exact: true }).click()
    await expect(timeline.locator('[data-selected-date]')).toHaveCount(0)
    await expect(day.getByRole('button', { name: new RegExp(title) })).toBeInViewport()
    expect(await rail.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)
    await day.getByRole('button', { name: new RegExp(title) }).click()
    await expect(page).toHaveURL(/\/diary(?:\/|$)/)
    await expect(page.locator('.diary-life-calendar')).toBeVisible()
    await expect(page.locator('.diary-event-row').filter({ hasText: title })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.diary-life-dialog')).toBeHidden()
    await showHome()
    await ledgerDay.click()
    await expect(page).toHaveURL(new RegExp(`/ledger/transactions\\?from=${date}&to=${date}`))
    await showHome()
    await budget.getByRole('link', { name: '月度支出预算' }).click()
    await expect(page).toHaveURL(/\/ledger\/budget$/)
    await expect(page.getByRole('heading', { name: '月度支出预算' })).toBeVisible()
    const monthAmount = page.getByRole('textbox', { name: '所选月预算', exact: true })
    await monthAmount.fill('1200')
    await page.locator('form').filter({ has: monthAmount }).getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText('使用单月设置')).toBeVisible()
    await page.getByRole('button', { name: '恢复默认', exact: true }).click()
    await expect(page.getByText('使用当时生效的默认预算')).toBeVisible()
    await showHome()
    await selectWorkspace(page, 'note')
    await showHome()

    await page.setViewportSize({ width: 760, height: 850 })
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(day.getByRole('button', { name: new RegExp(title) })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await expect(recent.getByRole('link', { name: /产品草图/ })).toBeVisible()

    await page.getByTestId('account-button').click()
    await page.getByTestId('account-lock-diary').click()
    await expect(unlock).toBeVisible()
    await expect(upcoming.getByText(futureTitle)).toHaveCount(0)
    await expect(activity.getByRole('button', { name: '解锁年度活动' })).toBeVisible()
    await expect(activity.locator('.activity-cell:not([data-level="0"])')).toHaveCount(0)
    await expect(activity.locator('button[aria-label*="完成待办"]')).toHaveCount(0)
    const upcomingLocked = await request.get('/api/diary/life/home-upcoming')
    expect(upcomingLocked.status()).toBe(423)
    expect(await upcomingLocked.json()).toEqual({ code: 'diary-locked' })
    await expect(timeline.getByRole('button', { name: new RegExp(title) })).toHaveCount(0)
    await expect(timeline.getByRole('button', { name: /整理家庭账单/ })).toHaveCount(0)
    await expect(ledgerDay).toBeVisible()
    await expect(budget).toBeVisible()
    const locked = await request.get(`/api/diary/life/home-activity?start=${date}&end=${date}`)
    expect(locked.status()).toBe(423)
    expect(await locked.json()).toEqual({ code: 'diary-locked' })

    // Hold a successful authorized response across a lock. It must not
    // repopulate the Timeline after its session has been retired.
    let release!: () => void
    let captured!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fetched = new Promise<void>(resolve => { captured = resolve })
    await page.route('**/api/diary/life/home-activity?start=**', async route => {
      const response = await route.fetch()
      captured()
      await gate
      await route.fulfill({ response }).catch(() => {})
    })
    try {
      await unlock.click()
      const dialog = page.locator('.diary-access-dialog')
      await dialog.locator('#diary-access-password').fill(password)
      await dialog.getByRole('button', { name: '解锁', exact: true }).click()
      await fetched
      await page.getByTestId('account-button').click()
      await page.getByTestId('account-lock-diary').click()
      await expect(unlock).toBeVisible()
    } finally {
      release()
      await page.unrouteAll({ behavior: 'wait' })
    }
    await expect(upcoming.getByText(futureTitle)).toHaveCount(0)
    await expect(activity.locator('.activity-cell:not([data-level="0"])')).toHaveCount(0)
    await expect(timeline.locator('.timeline-agenda')).toHaveCount(0)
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
