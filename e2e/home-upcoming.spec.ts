import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { NUVYN_DIARY_ACCESS_CAPABILITY_HEADER } from '../shared/technicalNamespace'
import type { Locator } from '@playwright/test'
import { expect, test as base } from './fixtures/auth'

const zone = 'Asia/Shanghai'
const path = '/api/diary/life/home-upcoming'
type UpcomingFixture = {
  panel: Locator
  more: Locator
  list: Locator
  unlock: Locator
  password: string
  daily: string
  date: (days: number) => string
  refresh: () => Promise<import('@playwright/test').Response>
  comparePanels: () => Promise<void>
  headers: Record<string, string>
  entries: string[]
  paging: RegExp
}
const test = base.extend<{ upcoming: UpcomingFixture }>({
  upcoming: [async ({ page, request, baseURL }, use) => {
    const origin = { Origin: baseURL! }
    const password = 'e2e-diary-access-password-strong-123'
    const policyUrl = '/api/diary/access/policy'
    const status = await request.get('/api/diary/access/status')
    expect(status.ok()).toBe(true)
    const initiallyStandard = (await status.json()).mode === 'standard'
    if (initiallyStandard) {
      const response = await request.post(policyUrl, { headers: origin, data: { mode: 'protected', password } })
      expect(response.ok(), await response.text()).toBe(true)
    }
    const panel = page.getByRole('region', { name: '即将发生', exact: true })
    const recent = page.getByRole('region', { name: '最近访问', exact: true })
    const more = panel.getByRole('button', { name: '加载更多', exact: true })
    const list = panel.getByRole('list')
    const paging = /\/api\/diary\/life\/home-upcoming\?cursor=[^&]+$/
    const unlock = panel.getByRole('button', { name: '解锁日程' })
    const comparePanels = async () => {
      const left = (await panel.boundingBox())!
      const right = (await recent.boundingBox())!
      expect(left.y).toBeCloseTo(right.y)
      expect(left.width).toBeCloseTo(right.width)
      expect(left.height).toBeCloseTo(right.height)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    const day = Temporal.Now.plainDateISO(zone)
    const date = (days: number) => day.add({ days }).toString()
    const entries: string[] = []
    const daily = randomUUID()
    const starts = new Map<string, string>()
    try {
      expect((await request.post('/api/diary/access/lock', { headers: origin })).ok()).toBe(true)
      const accessReady = page.waitForResponse(response => response.url().endsWith('/api/diary/access/status') && response.ok())
      await page.goto('/')
      await accessReady
      await expect(unlock).toBeVisible()
      await expect(panel.getByRole('list')).toHaveCount(0)
      await expect(panel.getByText('暂无后续安排')).toHaveCount(0)
      const unlocked = page.waitForResponse(response => response.url().endsWith('/api/diary/access/unlock'))
      await unlock.click()
      await page.locator('#diary-access-password').fill(password)
      await page.locator('.diary-access-dialog').getByRole('button', { name: '解锁', exact: true }).click()
      const unlockedResponse = await unlocked
      expect(unlockedResponse.ok()).toBe(true)
      const capability = (await unlockedResponse.json()).capability
      const headers = { ...origin, [NUVYN_DIARY_ACCESS_CAPABILITY_HEADER]: capability, 'X-Diary-Time-Zone': zone }
      const save = async (relative: string, data: object) => {
        const response = await request.put('/api/diary/life' + relative, { headers, data: { ...data, expectedVersion: 0 } })
        expect(response.ok(), await response.text()).toBe(true)
        entries.push(relative)
      }
      await expect(panel.getByText('暂无后续安排')).toBeVisible()
      await page.route('**/api/diary/life/home-upcoming', route => route.fulfill({
        status: 503, json: { code: 'diary-unavailable' },
      }), { times: 1 })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(panel.getByRole('alert')).toHaveText('无法加载安排')
      await expect(panel.getByText('暂无后续安排')).toHaveCount(0)
      await panel.getByRole('button', { name: '重试' }).click()
      await expect(panel.getByText('暂无后续安排')).toBeVisible()
      for (const [title, startDate, emoji] of [
        ['今天去图书馆', date(0), '📚'],
        ['提前预订春季车票的长标题：记得查出行方案和备选路线', date(55), '🚆'],
        ['年底整理照片', date(380), '📷'],
        ['更晚的安排，不占前五', date(550), '🎯'],
        ...Array.from({ length: 7 }, (_, i) => [`后续安排 ${i + 7}`, date(551 + i), '🎯'] as const),
      ] as const) {
        const id = randomUUID()
        starts.set(title, startDate)
        await save('/events/' + id, {
          title, description: '私有备注不出现在首页', emoji, startDate, endDate: startDate,
          type: 'milestone', allDay: true, recurrence: 'none', startTime: null, endTime: null,
          showCountdown: false, isPrimary: false,
        })
      }
      await save('/tasks/' + randomUUID(), { title: '明天取快递', description: '', startDate: null, dueDate: date(1), dueTime: null })
      await save('/task-series/' + daily, { title: '每周复盘', description: '', dueTime: null, recurrence: { frequency: 'weekly', startDate: date(9), untilDate: null } })
      async function refresh() {
        const response = page.waitForResponse(response => new URL(response.url()).pathname === path && response.ok())
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        return response
      }
      const result = await (await refresh()).json()
      expect(result.items.map((item: { date: string }) => item.date)).toEqual([date(0), date(1), date(9), date(55), date(380)])
      await expect(panel.getByRole('listitem')).toHaveCount(5)
      await expect(panel.getByRole('button', { name: /今天去图书馆.*今天/ })).toBeVisible()
      await expect(panel.getByRole('button', { name: /明天取快递.*明天/ })).toBeVisible()
      await expect(panel.getByRole('button', { name: /每周复盘.*9天后/ })).toHaveCount(1)
      await expect(panel.getByRole('button', { name: /年底整理照片/ }).locator('time')).toHaveAttribute('datetime', starts.get('年底整理照片')!)
      await expect(panel.getByRole('button', { name: /年底整理照片/ }).locator('time')).toContainText(date(380).slice(0, 4))
      await expect(panel.getByText('私有备注不出现在首页')).toHaveCount(0)
      await comparePanels()

      await use({ panel, more, list, unlock, password, daily, date, refresh, comparePanels, headers, entries, paging })
    } finally {
      if (entries.length) {
        const response = await request.post('/api/diary/access/unlock', { headers: origin, data: { password, rememberDevice: false } })
        expect(response.ok(), await response.text()).toBe(true)
        const headers = { ...origin, [NUVYN_DIARY_ACCESS_CAPABILITY_HEADER]: (await response.json()).capability }
        for (const relative of entries) {
          const deleted = await request.delete('/api/diary/life' + relative, { headers, data: { expectedVersion: 1 } })
          expect(deleted.ok(), await deleted.text()).toBe(true)
        }
      }
      if (initiallyStandard) {
        const restored = await request.post(policyUrl, { headers: origin, data: { mode: 'standard', password } })
        expect(restored.ok(), await restored.text()).toBe(true)
      }
    }
  }, { timeout: 60_000 }], // Separate real auth, fixture creation and cleanup from the browser assertions.
})
test.use({ locale: 'zh-CN', timezoneId: zone, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Upcoming pages without growing or moving its viewport, and retries a failed page', async ({ page, upcoming }) => {
  const { panel, more, list, paging, refresh, comparePanels } = upcoming
  const height = (await panel.boundingBox())!.height
  const headerOffset = (await more.boundingBox())!.y - (await panel.boundingBox())!.y
  const output = process.env.NUVYN_UPCOMING_SCREENSHOTS
  if (output) {
    if (await page.locator('html').getAttribute('data-theme') === 'dark') await page.locator('.theme-toggle').click()
    await more.hover()
    await expect(page.getByText('加载更多', { exact: true })).toBeVisible()
    await page.screenshot({ path: `${output}/upcoming-before-light.png` })
  }
  await page.route(paging, route => route.fulfill({ status: 503, json: { code: 'diary-unavailable' } }), { times: 1 })
  await more.click()
  await expect(panel.getByRole('alert')).toHaveText('加载更多失败，点击重试')
  await expect(panel.getByRole('listitem')).toHaveCount(5)
  const releasePage = Promise.withResolvers<void>()
  const pageCaptured = Promise.withResolvers<void>()
  const pageFulfilled = Promise.withResolvers<void>()
  let pageRequests = 0
  page.on('request', outgoing => { if (paging.test(outgoing.url())) pageRequests++ })
  await page.route(paging, async route => {
    const real = await route.fetch()
    pageCaptured.resolve()
    await releasePage.promise
    try {
      await route.fulfill({ response: real })
    } finally {
      pageFulfilled.resolve()
    }
  }, { times: 1 })
  try {
    await more.click()
    await pageCaptured.promise
    // A synthetic second click verifies the request guard even if it bypasses button actionability.
    await more.evaluate(button => (button as HTMLButtonElement).click())
    expect(pageRequests).toBe(1)
    await expect(panel.getByRole('listitem')).toHaveCount(5)
  } finally {
    releasePage.resolve()
  }
  await pageFulfilled.promise
  await expect(panel.getByRole('listitem')).toHaveCount(10)
  expect(pageRequests).toBe(1)
  await expect(list).toHaveCSS('scrollbar-width', 'none')
  await list.focus()
  await list.evaluate(node => {
    node.addEventListener('scrollend', () => node.setAttribute('data-scroll-ended', ''), { once: true })
  })
  await page.keyboard.press('PageDown')
  await expect(list).toHaveAttribute('data-scroll-ended', '')
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  const scrollTop = await list.evaluate(el => el.scrollTop)
  expect((await panel.boundingBox())!.height).toBe(height)
  expect((await more.boundingBox())!.y - (await panel.boundingBox())!.y).toBe(headerOffset)
  if (output) await page.screenshot({ path: `${output}/upcoming-scrolled-light.png` })
  await more.click()
  await expect(panel.getByRole('listitem')).toHaveCount(13)
  await expect(more).toHaveCount(0)
  expect(await list.evaluate(el => el.scrollTop)).toBe(scrollTop)
  const allRows = await panel.getByRole('listitem').allTextContents()
  expect(new Set(allRows).size).toBe(13)
  expect(allRows.filter(row => row.includes('每周复盘'))).toHaveLength(1)
  const validated = await (await refresh()).json()
  expect(validated.items).toEqual([])
  expect(await list.evaluate(el => el.scrollTop)).toBe(scrollTop)
  await expect(panel.getByRole('listitem')).toHaveCount(13)
  expect((await panel.boundingBox())!.height).toBe(height)
  await comparePanels()
  if (output) await page.screenshot({ path: `${output}/upcoming-after-light.png` })

  await page.setViewportSize({ width: 1024, height: 820 })
  if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await comparePanels()
  if (output) await page.screenshot({ path: `${output}/upcoming-after-dark.png` })

})

test('Upcoming reloads a stale prefix and discards an in-flight page after Diary lock', async ({ page, request, upcoming }) => {
  const { panel, more, list, unlock, password, daily, date, headers, entries, paging } = upcoming
  const opened = page.waitForResponse(response => response.url().endsWith(`/task-series/${daily}/occurrences/${date(9)}`))
  await panel.getByRole('button', { name: /每周复盘/ }).click()
  expect((await opened).ok()).toBe(true)
  await expect(page).toHaveURL(/\/diary$/)
  await expect(page.locator('[data-search-highlight="task"]').getByText('每周复盘')).toBeVisible()
  await page.getByRole('button', { name: '关闭当天待办' }).click()
  const returned = page.waitForResponse(response => new URL(response.url()).pathname === path && response.ok())
  await page.getByRole('button', { name: 'Nuvyn 首页', exact: true }).click()
  await returned
  await expect(panel.getByText('每周复盘')).toBeVisible()
  await expect(panel.getByRole('listitem')).toHaveCount(5)
  const removed = entries[0]!
  expect((await request.delete('/api/diary/life' + removed, { headers, data: { expectedVersion: 1 } })).ok()).toBe(true)
  entries.shift()
  const stale = page.waitForResponse(response => paging.test(response.url()) && response.status() === 409)
  const reset = page.waitForResponse(response => response.url().endsWith(path) && response.ok())
  await more.click()
  await stale
  await reset
  await expect(panel.getByText('今天去图书馆')).toHaveCount(0)
  await expect(panel.getByRole('listitem')).toHaveCount(5)

  const held = Promise.withResolvers<void>()
  const captured = Promise.withResolvers<void>()
  await page.route(paging, async route => {
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    captured.resolve()
    await held.promise
    await route.fulfill({ response }).catch(() => undefined)
  }, { times: 1 })
  try {
    await more.click()
    await captured.promise
    await page.getByTestId('account-button').click()
    await page.getByTestId('account-lock-diary').click()
    await expect(unlock).toBeVisible()
    await expect(panel.getByRole('list')).toHaveCount(0)
    await expect(more).toHaveCount(0)
    await expect(panel.getByText('暂无后续安排')).toHaveCount(0)
  } finally {
    held.resolve()
    await page.unrouteAll({ behavior: 'wait' })
  }
  const locked = await request.get(path + '?cursor=invalid', { headers })
  expect(locked.status()).toBe(423)
  expect(await locked.json()).toEqual({ code: 'diary-locked' })
  await expect(panel.getByText('每周复盘')).toHaveCount(0)
  await unlock.click()
  await page.locator('#diary-access-password').fill(password)
  await page.locator('.diary-access-dialog').getByRole('button', { name: '解锁', exact: true }).click()
  await expect(panel.getByRole('listitem')).toHaveCount(5)
  await expect(more).toBeVisible()
  expect(await list.evaluate(el => el.scrollTop)).toBe(0)
})

test('Upcoming cancels a stale refresh retry on Diary lock', async ({ page, upcoming }) => {
  const { panel, unlock } = upcoming
  await page.clock.install()
  const requests: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === path) requests.push(request.url())
  })
  await page.route('**/api/diary/life/home-upcoming**', route => route.fulfill({
    status: 503, json: { code: 'diary-unavailable' },
  }), { times: 1 })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(panel.getByRole('alert')).toHaveText('刷新失败，显示上次数据')
  await expect(panel.getByRole('listitem')).toHaveCount(5)
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-lock-diary').click()
  await expect(unlock).toBeVisible()
  await expect(panel.getByRole('list')).toHaveCount(0)
  await expect(panel.getByRole('alert')).toHaveCount(0)
  const before = requests.length
  await page.clock.fastForward(120_000)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  expect(requests).toHaveLength(before)
  await expect(panel.getByRole('list')).toHaveCount(0)
  await expect(panel.getByRole('alert')).toHaveCount(0)
})
