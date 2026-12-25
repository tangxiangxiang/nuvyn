import { randomUUID } from 'node:crypto'
import { expect, test } from './fixtures/auth'
import { selectWorkspace } from './helpers/workspace-navigation'
import { ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'
import { setDiaryAccessLock } from './helpers/diary-life'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Home updates the local date at midnight, resumes after sleep, and keeps historical years', async ({ page }) => {
  const before = new Date('2026-12-31T23:58:30+08:00')
  let serverToday = '2026-12-31'
  await page.clock.install({ time: before })
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: { today: serverToday, days: [] } }))
  await page.route('**/api/home/recent', route => route.fulfill({ json: { items: [
    { kind: 'note', id: 'recent-note', title: '午夜验收', openedAt: before.getTime() - 60_000 },
  ] } }))
  await page.goto('/')
  const recent = page.getByRole('region', { name: '最近访问', exact: true })
  const activity = page.getByRole('region', { name: '年度活动', exact: true })
  await expect(recent.locator('time')).toContainText('今天')
  await expect(activity.locator('[aria-current="date"]')).toHaveAttribute('data-activity-date', '2026-12-31')
  await expect(activity.locator('.activity-years > span')).toHaveText('2026')
  serverToday = '2027-01-01'
  await page.clock.fastForward(100_000)
  await expect(recent.locator('time')).not.toContainText('今天')
  await expect(activity.locator('.activity-years > span')).toHaveText('2027')
  await expect(activity.locator('[aria-current="date"]')).toHaveAttribute('data-activity-date', '2027-01-01')

  await activity.getByRole('button', { name: '上一年' }).click()
  await expect(activity.locator('.activity-years > span')).toHaveText('2026')
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  serverToday = '2028-01-01'
  await page.clock.setSystemTime(new Date('2028-01-01T08:00:00+08:00'))
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await expect(activity.locator('.activity-years > span')).toHaveText('2026')
  await expect(activity.locator('[aria-current="date"]')).toHaveCount(0)
  await activity.getByRole('button', { name: '下一年' }).click()
  await activity.getByRole('button', { name: '下一年' }).click()
  await expect(activity.locator('[aria-current="date"]')).toHaveAttribute('data-activity-date', '2028-01-01')
  await selectWorkspace(page, 'ledger')
  await expect(page.locator('.home-page')).toHaveCount(0)
  const afterUnmount: string[] = []
  page.on('request', outgoing => {
    if (/\/api\/(?:home\/|diary\/life\/home-upcoming|ledger\/budgets\/current\/overview)/.test(outgoing.url())) afterUnmount.push(outgoing.url())
  })
  await page.clock.fastForward(120_000)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('.home-page')).toHaveCount(0)
  expect(afterUnmount).toEqual([])
})

test('Home Projects distinguishes first failure and list failure and retries without losing pinned data', async ({ page }, testInfo) => {
  const project = { id: '00000000-0000-4000-8000-000000000001', name: '稳定性验收', description: '', pinned: true, status: 'active', counts: { note: 1, ledger: 0, board: 0, attachments: 0 } }
  let fail = true
  let failList = true
  await page.route(/\/api\/projects\/home(?:\?|$)/, route => {
    const all = new URL(route.request().url()).searchParams.has('scope')
    return all ? failList ? route.fulfill({ status: 503 }) : route.fulfill({ json: { projects: [project] } })
      : fail ? route.fulfill({ status: 503 }) : route.fulfill({ json: { projects: [project] } })
  })
  await page.goto('/')
  const home = page.locator('.home-projects')
  await expect(home.getByRole('alert')).toBeVisible()
  await expect(home.getByText('暂无置顶项目')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('projects-first-failure.png') })
  fail = false
  await home.getByRole('button', { name: '重试' }).click()
  await expect(home.getByRole('link', { name: project.name })).toBeVisible()
  await expect(home.getByRole('alert')).toHaveCount(0)
  await home.getByRole('link', { name: '全部项目' }).click()
  const list = page.getByRole('dialog', { name: '全部项目' })
  await expect(list.getByRole('alert')).toBeVisible()
  await expect(home.locator('.project-capsule')).toHaveCount(1)
  await expect(home.locator('.home-project-state[role="alert"]')).toHaveCount(0)
  failList = false
  await list.getByRole('button', { name: '重试' }).click()
  await expect(list.getByRole('link', { name: project.name })).toBeVisible()
  await list.getByRole('button', { name: '关闭全部项目' }).click()
  await expect(list).toBeHidden()
  failList = true
  await home.getByRole('link', { name: '全部项目' }).click()
  await expect(list.getByRole('alert')).toContainText('显示上次数据')
  await expect(list.getByRole('link', { name: project.name })).toBeVisible()
})

test('Home retains ordinary stale budget data but clears both panels after a saved budget fails to refresh', async ({ page, request }, testInfo) => {
  await ensureLedgerDashboardFixtures(request)
  const path = '/api/ledger/budgets'
  const initial = await (await request.get(path)).json()
  const setup = await request.put(path, { data: { kind: 'default', amountMinor: 300000 } })
  expect(setup.ok()).toBe(true)
  const { categoryId } = await ensurePeriodNavigationFixtures(request)
  const account = (await getAccounts(request)).find(row => row.archivedAt === null)!
  const expense = await request.post('/api/ledger/transactions', { data: {
    type: 'expense', accountId: account.id, categoryId, amountMinor: 1250,
    payee: '快照失效验收', note: '', occurredAt: Date.now(),
  }, headers: { 'Idempotency-Key': randomUUID() } })
  expect(expense.status(), await expense.text()).toBe(201)
  const record = await expense.json()
  let mode: 'normal' | 'fail' | 'hold' = 'normal'
  let release = () => {}
  let captured = false
  let completeOld = () => {}
  const oldDone = new Promise<void>(resolve => { completeOld = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/ledger/budgets/current/overview', async route => {
    if (mode === 'fail') return route.fulfill({ status: 503, json: { code: 'ledger-internal-error' } })
    if (mode === 'hold') {
      const old = await route.fetch()
      captured = true
      await held
      await route.fulfill({ response: old }).catch(() => {})
      completeOld()
      return
    }
    await route.continue()
  })
  try {
    await page.goto('/')
    const budget = page.getByRole('region', { name: '预算', exact: true })
    const expenses = page.getByRole('region', { name: '支出构成', exact: true })
    const amount = budget.locator('.home-budget-details dl > div').first()
    await expect(amount).toContainText('3,000')
    const category = expenses.locator(`[data-category-id="${categoryId}"]`)
    await expect(category).toBeVisible()
    mode = 'fail'
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(expenses.getByRole('alert')).toContainText('显示上次数据')
    await expect(amount).toContainText('3,000')
    await expect(category).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('ordinary-refresh-stale.png') })
    mode = 'normal'
    await expenses.getByRole('button', { name: '重试' }).click()
    await expect(expenses.getByRole('alert')).toHaveCount(0)

    await budget.getByRole('button', { name: '预算设置' }).click()
    const settings = page.getByRole('dialog', { name: '预算设置' })
    const input = settings.getByRole('textbox', { name: '默认周期预算' })
    await expect(input).toHaveValue('3000.00')
    await input.fill('4100')
    mode = 'hold'
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => captured).toBe(true)
    mode = 'fail'
    const saved = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'PUT' && response.ok())
    await settings.locator('form').filter({ has: page.getByRole('textbox', { name: '默认周期预算' }) }).getByRole('button', { name: '保存', exact: true }).click()
    await saved
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
    await expect(expenses.getByRole('alert')).toBeVisible()
    await expect(budget.locator('.home-budget-details')).toHaveCount(0)
    await expect(expenses.locator('.composition-scroll')).toHaveCount(0)
    await expect(expenses.getByRole('button', { name: '周期支出明细' })).toHaveCount(0)
    release()
    await oldDone
    await expect(budget.locator('.home-budget-details')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('saved-budget-refresh-failure.png') })
    mode = 'normal'
    await expenses.getByRole('button', { name: '重试' }).click()
    await expect(amount).toContainText('4,100')
    await expect(category).toBeVisible()
    await expect(expenses.getByRole('alert')).toHaveCount(0)
  } finally {
    release()
    await request.delete('/api/ledger/transactions/' + record.id, { data: { expectedVersion: record.version } })
    await request.put(path, { data: { kind: 'default', amountMinor: initial.currentDefaultMinor } })
  }
})

test('Home Projects marks a failed mutation refresh and drops delayed private counts at lock', async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(75_000)
  const password = 'e2e-diary-access-password-strong-123'
  const originalMode = (await (await request.get('/api/diary/access/status')).json()).mode
  const created = await request.post('/api/projects', { data: { name: '旧项目名称', pinned: true } })
  expect(created.status()).toBe(201)
  const { project: { id } } = await created.json()
  let fail = false
  let hold = false
  let captured = false
  let release = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  try {
    await page.goto('/diary')
    await setDiaryAccessLock(page, true, password)
    await page.route(/\/api\/projects\/home(?:\?|$)/, route => fail ? route.fulfill({ status: 503 }) : route.continue())
    await page.route(/\/api\/projects\/home\/diary(?:\?|$)/, async route => {
      if (hold) { captured = true; await gate }
      await route.fulfill({ json: { counts: [{ projectId: id, count: 9 }] } }).catch(() => {})
    })
    await page.goto('/')
    const home = page.locator('.home-projects')
    await page.getByRole('button', { name: '解锁日程', exact: true }).click()
    const unlock = page.locator('.diary-access-dialog')
    await unlock.locator('#diary-access-password').fill(password)
    await unlock.getByRole('button', { name: '解锁', exact: true }).click()
    await expect(home.locator('[title="日程: 9"]')).toHaveCount(1)
    await home.getByRole('link', { name: '旧项目名称' }).click()
    const detail = page.getByRole('dialog', { name: '项目详情' })
    await detail.getByRole('button', { name: '编辑项目' }).click()
    await page.getByRole('textbox', { name: '名称', exact: true }).fill('新项目名称')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(detail.getByRole('heading', { name: '新项目名称' })).toBeVisible()
    fail = true
    await detail.getByRole('button', { name: '关闭项目' }).click()
    await expect(home.getByRole('alert')).toContainText('显示上次数据')
    await expect(home.getByRole('link', { name: '旧项目名称' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('projects-stale.png') })
    fail = false
    hold = true
    await home.getByRole('button', { name: '重试' }).click()
    await expect(home.getByRole('link', { name: '新项目名称' })).toBeVisible()
    await expect.poll(() => captured).toBe(true)
    await page.getByTestId('account-button').click()
    await page.getByTestId('account-lock-diary').click()
    await expect(page.getByRole('button', { name: '解锁日程', exact: true })).toBeVisible()
    release()
    await page.unrouteAll({ behavior: 'wait' })
    await expect(home.locator('[title="日程: 9"]')).toHaveCount(0)
    await expect(home.getByRole('link', { name: '新项目名称' })).toBeVisible()
  } finally {
    release()
    await request.delete('/api/projects/' + id)
    if (originalMode === 'standard') {
      const result = await request.post('/api/diary/access/policy', { headers: { Origin: baseURL! }, data: { mode: 'standard', password } })
      expect(result.ok(), await result.text()).toBe(true)
    }
  }
})

test.describe('Ledger reaches January before Diary', () => {
  test.use({ timezoneId: 'UTC' })
  test('the active calendar follows the Ledger day without a browser date change', async ({ page }) => {
    const midnight = Date.parse('2026-12-31T16:00:00Z')
    await page.clock.install({ time: new Date(midnight - 60_000) })
    let after = false
    await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: {
      today: after ? '2027-01-01' : '2026-12-31',
      ledgerDayEnd: after ? midnight + 86_400_000 : midnight,
      days: [{ date: after ? '2027-01-01' : '2026-12-31', ledger: 1, note: 0, board: 0, diary: 0, event: 0, task: 0 }],
    } }))
    await page.goto('/')
    const calendar = page.getByRole('region', { name: '年度活动', exact: true })
    await expect(calendar.locator('[aria-current="date"]')).toHaveAttribute('data-activity-date', '2026-12-31')
    await expect(calendar.locator('[aria-current="date"]')).toHaveAttribute('data-level', '1')
    after = true
    await page.clock.fastForward(120_000)
    await expect(calendar.locator('.activity-years > span')).toHaveText('2027')
    // The browser's local date is still December 31. January 1 is selectable for Ledger.
    const first = calendar.locator('[data-activity-date="2027-01-01"]')
    await expect(first).toHaveAttribute('data-level', '1')
    await expect(first).toBeEnabled()
    await expect(calendar.locator('[aria-current="date"]')).toHaveCount(0)
    await expect(calendar.locator('[data-activity-date="2027-01-02"]')).toBeDisabled()
    await calendar.getByRole('button', { name: '上一年' }).click()
    await expect(calendar.locator('[aria-current="date"]')).toHaveAttribute('data-activity-date', '2026-12-31')
    await page.clock.fastForward(8 * 60 * 60 * 1000)
    await expect(calendar.locator('[aria-current="date"]')).toHaveCount(0)
    await expect(calendar.locator('.activity-years > span')).toHaveText('2026')
  })
})
