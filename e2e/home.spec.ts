import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { NUVYN_DIARY_ACCESS_CAPABILITY_HEADER } from '../shared/technicalNamespace'
import { expect, test } from './fixtures/auth'
import { setDiaryAccessLock } from './helpers/diary-life'
import { createPeriodExpense, ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'
import { selectWorkspace } from './helpers/workspace-navigation'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } })

test('Home projects real activity, opens its source, and removes private rows on lock', async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(75_000)
  const password = 'e2e-diary-access-password-strong-123'
  const date = Temporal.Now.plainDateISO('Asia/Shanghai').subtract({ days: 1 }).toString()
  const earlier = Temporal.PlainDate.from(date).subtract({ days: 15 }).toString()
  const title = '周末散步'
  const note = '这段日记正文不应出现在首页'
  const olderTitle = '读完《程序员修炼之道》'
  await ensureLedgerDashboardFixtures(request)
  const { categoryId, timezone } = await ensurePeriodNavigationFixtures(request)
  const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
  const occurredAt = Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: timezone, plainTime: '12:00' }).epochMilliseconds
  await createPeriodExpense(request, { accountId: account.id, categoryId, amountMinor: 3250, occurredAt, payee: '午餐', key: randomUUID() })

  await page.goto('/diary')
  const initialMode = await request.get('/api/diary/access/status')
  const originallyProtected = (await initialMode.json()).mode === 'protected'
  await setDiaryAccessLock(page, true, password)

  const home = page.getByRole('button', { name: 'Nuvyn 首页', exact: true })
  const unlock = page.getByRole('button', { name: '解锁日程', exact: true })
  const timeline = page.getByRole('region', { name: '最近动态' })
  const day = timeline.locator(`[data-date="${date}"]`)
  const showHome = async () => {
    await home.click()
    await expect(page.getByRole('heading', { level: 1, name: '首页' })).toBeVisible()
  }

  try {
    await showHome()
    await expect(unlock).toBeVisible()
    await expect(day.getByRole('link', { name: /支出/ })).toBeVisible()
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

    await page.reload() // Existing remember-device restores access after reload.
    await expect(day.getByRole('button', { name: new RegExp(title) })).toBeVisible()
    await expect(day.getByRole('button', { name: /日记记录/ })).toBeVisible()
    await expect(timeline.getByRole('button', { name: /整理家庭账单/ })).toBeVisible()
    await expect(timeline.getByText(note)).toHaveCount(0)
    await expect(timeline.getByText(olderTitle)).toHaveCount(0)
    await expect(unlock).toBeHidden()
    await page.screenshot({ path: testInfo.outputPath('home-desktop-light.png'), animations: 'disabled' })

    await timeline.getByRole('button', { name: '查看更早' }).click()
    await expect(timeline.getByText(olderTitle)).toBeVisible()
    await expect(day.getByText(title)).toHaveCount(1)
    await day.getByRole('button', { name: new RegExp(title) }).click()
    await expect(page).toHaveURL(/\/diary(?:\/|$)/)
    await expect(page.locator('.diary-life-calendar')).toBeVisible()
    await expect(page.locator('.diary-event-row').filter({ hasText: title })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.diary-life-dialog')).toBeHidden()
    await showHome()
    await day.getByRole('link', { name: /支出/ }).click()
    await expect(page).toHaveURL(new RegExp(`/ledger/transactions\\?from=${date}&to=${date}`))
    await showHome()
    await selectWorkspace(page, 'note')
    await showHome()

    await page.setViewportSize({ width: 430, height: 850 })
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(day.getByText(title)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('home-mobile-dark.png'), animations: 'disabled' })

    await page.getByTestId('account-button').click()
    await page.getByTestId('account-lock-diary').click()
    await expect(unlock).toBeVisible()
    await expect(timeline.getByText(title)).toHaveCount(0)
    await expect(timeline.getByText('整理家庭账单')).toHaveCount(0)
    await expect(day.getByRole('link', { name: /支出/ })).toBeVisible()
    const locked = await request.get(`/api/diary/life/home-activity?start=${date}&end=${date}`)
    expect(locked.status()).toBe(423)
    expect(await locked.json()).toEqual({ code: 'diary-locked' })
    await page.screenshot({ path: testInfo.outputPath('home-mobile-locked.png'), animations: 'disabled' })
  } finally {
    if (!originallyProtected) {
      const restored = await request.post('/api/diary/access/policy', {
        headers: { Origin: baseURL! }, data: { mode: 'standard', password },
      })
      expect(restored.status(), await restored.text()).toBe(200)
    }
  }
})
