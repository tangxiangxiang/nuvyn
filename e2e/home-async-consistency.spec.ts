import { Temporal } from '@js-temporal/polyfill'
import { emptyHomeActivityCounts, type HomeActivityItem } from '../shared/homeActivity'
import { NUVYN_DIARY_ACCESS_CAPABILITY_HEADER } from '../shared/technicalNamespace'
import { expect, test } from './fixtures/auth'

const zone = 'Asia/Shanghai'
test.use({ locale: 'zh-CN', timezoneId: zone, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Upcoming retains explicitly stale rows and retries a failed timer refresh', async ({ page, request, baseURL }) => {
  const init = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(init.ok(), await init.text()).toBe(true)
  await page.clock.install()
  const today = Temporal.Now.plainDateISO(zone).toString()
  const requests: URL[] = []
  const path = '/api/diary/life/home-upcoming'
  await page.route('**/api/diary/life/home-upcoming**', route => {
    requests.push(new URL(route.request().url()))
    if (requests.length === 2 || requests.length === 3) {
      return route.fulfill({ status: 503, json: { code: 'diary-unavailable' } })
    }
    if (requests.length === 4) return route.fulfill({ status: 409, json: { code: 'home-upcoming-changed' } })
    const first = requests.length === 1
    return route.fulfill({ json: {
      today, refreshAfterMs: first ? 5000 : 3600_000,
      items: [{ kind: 'task', id: 'test-task', title: first ? '旧事项' : '新事项', date: today }],
      cursor: first ? '1.' + 'a'.repeat(64) : null, hasMore: first,
    } })
  })
  await page.goto('/')
  const panel = page.getByRole('region', { name: '即将发生', exact: true })
  const stale = panel.getByRole('alert')
  const retry = panel.getByRole('button', { name: '重试', exact: true })
  await expect(panel.getByText('旧事项')).toBeVisible()
  await expect(panel.getByRole('button', { name: '加载更多' })).toBeVisible()
  const before = await panel.boundingBox()
  const failed = page.waitForResponse(response => response.url().includes(path) && response.status() === 503)
  await page.clock.fastForward(6000)
  await failed
  await expect(stale).toHaveText('刷新失败，显示上次数据')
  await expect(panel.getByText('旧事项')).toBeVisible()
  await expect(retry).toBeEnabled()
  await expect(panel.getByRole('button', { name: '加载更多' })).toHaveCount(0)
  expect((await panel.boundingBox())!.height).toBe(before!.height)
  expect(requests).toHaveLength(2)

  // The retry interval is bounded, not a tight loop.
  await page.clock.fastForward(30_000)
  expect(requests).toHaveLength(2)
  const retried = page.waitForResponse(response => response.url().includes(path) && response.status() === 503)
  await page.clock.fastForward(31_000)
  await retried
  await expect(retry).toBeEnabled()
  await expect(stale).toBeVisible()
  expect(requests).toHaveLength(3)
  // A user retry revalidates the prefix and can reset a changed snapshot.
  await retry.click()
  await expect(panel.getByText('新事项')).toBeVisible()
  await expect(panel.getByText('旧事项')).toHaveCount(0)
  await expect(stale).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  expect(requests).toHaveLength(5)
  expect(requests.slice(1, 4).every(url => url.searchParams.get('check') === '1')).toBe(true)
  expect(requests[4]!.searchParams.has('cursor')).toBe(false)
})

test('Activity preserves each newer recap, including a zero count, when an older year arrives', async ({ page, request, baseURL }) => {
  const init = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(init.ok(), await init.text()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone)
  const year = today.year - 1
  const first = year + '-06-15'
  const second = year + '-06-14'
  const third = year + '-06-13'
  const unrelated = year + '-06-12'
  const hold = Promise.withResolvers<void>()
  const captured = Promise.withResolvers<void>()
  let firstVisits = 0
  const counters = (board: number) => ({ ...emptyHomeActivityCounts(), board })
  await page.route('**/api/home/activity/year?**', async route => {
    const selected = Number(new URL(route.request().url()).searchParams.get('year'))
    if (selected !== year) return route.fulfill({ json: { today: today.toString(), days: [] } })
    captured.resolve()
    await hold.promise
    await route.fulfill({ json: { today: today.toString(), days: [
      { date: third, ...counters(1) },
      { date: unrelated, ...counters(3) },
    ] } }).catch(() => {})
  })
  await page.route('**/api/home/activity/day?**', route => {
    const date = new URL(route.request().url()).searchParams.get('date')!
    const count = date === first ? ++firstVisits : date === second ? 1 : 0
    const items: HomeActivityItem[] = Array.from({ length: count }, (_, i) => ({
      kind: 'board', id: date + '-' + i, title: '白板 ' + date + ' ' + i, at: 0,
    }))
    return route.fulfill({ json: { today: today.toString(), date, counts: counters(count), items, cursor: null } })
  })
  const activity = page.getByRole('region', { name: '年度活动', exact: true })
  const cell = (date: string) => activity.locator(`[data-activity-date="${date}"]`)
  const dialog = page.getByRole('dialog', { name: '活动回顾', exact: true })
  try {
    await page.goto('/')
    await expect(activity).toHaveAttribute('aria-busy', 'false')
    await activity.getByRole('button', { name: '上一年' }).click()
    await captured.promise
    await cell(first).click()
    await expect(dialog.locator('.recap-total')).toHaveText('1 次活动')
    await expect(cell(first)).toHaveAccessibleName(/1 次活动$/)
    await dialog.getByRole('button', { name: '上一日' }).click()
    await expect(dialog.getByText('白板 ' + second + ' 0')).toBeVisible()
    await expect(cell(second)).toHaveAccessibleName(/1 次活动$/)
    await dialog.getByRole('button', { name: '上一日' }).click()
    await expect(dialog.locator('.recap-total')).toHaveText('0 次活动')
    await dialog.getByRole('button', { name: '下一日' }).click()
    await expect(dialog.getByText('白板 ' + second + ' 0')).toBeVisible()
    await dialog.getByRole('button', { name: '下一日' }).click()
    await expect(dialog.locator('.recap-total')).toHaveText('2 次活动')
    await expect(cell(first)).toHaveAccessibleName(/2 次活动$/)
    hold.resolve()
    await expect(activity).toHaveAttribute('aria-busy', 'false')
    await expect(cell(first)).toHaveAccessibleName(/2 次活动$/)
    await expect(cell(second)).toHaveAccessibleName(/1 次活动$/)
    await expect(cell(third)).toHaveAccessibleName(/0 次活动$/)
    await expect(cell(unrelated)).toHaveAccessibleName(/3 次活动$/)
  } finally {
    hold.resolve()
  }
})

test('Activity discards pending private day updates and the old annual request on Diary lock', async ({ page, request, baseURL }) => {
  const headers = { Origin: baseURL! }
  const password = 'e2e-diary-access-password-strong-123'
  const policy = '/api/diary/access/policy'
  const before = await request.get('/api/diary/access/status')
  expect(before.ok()).toBe(true)
  const original = await before.json()
  const originalMode = original.mode
  if (original.state === 'UNINITIALIZED') {
    const init = await request.post('/api/diary/access/initialize', { headers })
    expect(init.ok(), await init.text()).toBe(true)
  }
  const day = Temporal.Now.plainDateISO(zone)
  const year = day.year - 1
  const first = year + '-06-15', second = year + '-06-14'
  const hold = Promise.withResolvers<void>()
  const captured = Promise.withResolvers<void>()
  const retired = Promise.withResolvers<void>()
  const activity = page.getByRole('region', { name: '年度活动', exact: true })
  const cell = (date: string) => activity.locator(`[data-activity-date="${date}"]`)
  const dialog = page.getByRole('dialog', { name: '活动回顾', exact: true })
  if (originalMode !== 'protected') {
    const changed = await request.post(policy, { headers, data: { mode: 'protected', password } })
    expect(changed.ok(), await changed.text()).toBe(true)
  }
  try {
    expect((await request.post('/api/diary/access/lock', { headers })).ok()).toBe(true)
    await page.route('**/api/home/activity/year?**', async route => {
      const selected = Number(new URL(route.request().url()).searchParams.get('year'))
      const authorized = !!route.request().headers()[NUVYN_DIARY_ACCESS_CAPABILITY_HEADER.toLowerCase()]
      if (authorized && selected === year) {
        captured.resolve()
        await hold.promise
        await route.fulfill({ json: { today: day.toString(), days: [
          { date: first, ...emptyHomeActivityCounts(), diary: 1 },
          { date: second, ...emptyHomeActivityCounts(), diary: 1 },
        ] } }).catch(() => {})
        retired.resolve()
        return
      }
      await route.fulfill({ json: { today: day.toString(), days: [] } })
    })
    await page.route('**/api/home/activity/day?**', route => {
      const date = new URL(route.request().url()).searchParams.get('date')!
      const authorized = !!route.request().headers()[NUVYN_DIARY_ACCESS_CAPABILITY_HEADER.toLowerCase()]
      const items: HomeActivityItem[] = authorized ? [{ kind: 'diary', id: date, at: 0, preview: '私有日记 ' + date }] : []
      return route.fulfill({ json: { today: day.toString(), date, counts: { ...emptyHomeActivityCounts(), diary: items.length }, items, cursor: null } })
    })
    await page.goto('/')
    await expect(activity.getByRole('button', { name: '解锁日程活动' })).toBeVisible()
    await activity.getByRole('button', { name: '上一年' }).click()
    await expect(activity).toHaveAttribute('aria-busy', 'false')
    await activity.getByRole('button', { name: '解锁日程活动' }).click()
    await page.locator('.diary-access-dialog #diary-access-password').fill(password)
    await page.locator('.diary-access-dialog').getByRole('button', { name: '解锁', exact: true }).click()
    await captured.promise
    await cell(first).click()
    await expect(dialog.getByText('私有日记 ' + first)).toBeVisible()
    await dialog.getByRole('button', { name: '上一日' }).click()
    await expect(dialog.getByText('私有日记 ' + second)).toBeVisible()
    await expect(cell(first)).toHaveAccessibleName(/1 次活动$/)
    await expect(cell(second)).toHaveAccessibleName(/1 次活动$/)
    expect((await request.post('/api/diary/access/lock', { headers })).ok()).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(dialog.locator('.recap-total')).toHaveText('0 次活动')
    await expect(activity).toHaveAttribute('aria-busy', 'false')
    await expect(cell(first)).toHaveAccessibleName(/0 次活动$/)
    await expect(cell(second)).toHaveAccessibleName(/0 次活动$/)
    hold.resolve()
    await retired.promise
    await expect(dialog.getByText(/私有日记/)).toHaveCount(0)
    await expect(cell(first)).toHaveAccessibleName(/0 次活动$/)
    await expect(cell(second)).toHaveAccessibleName(/0 次活动$/)
  } finally {
    hold.resolve()
    await page.unrouteAll({ behavior: 'wait' })
    if (originalMode !== 'protected') {
      const restored = await request.post(policy, { headers, data: { mode: 'standard', password } })
      expect(restored.ok(), await restored.text()).toBe(true)
    }
  }
})
