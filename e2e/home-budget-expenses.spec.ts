import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { expect, test } from './fixtures/auth'
import { createPeriodExpense, ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } })

test('Home keeps the budget and paginated expenses aligned and opens the original record', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const { categoryId, timezone } = await ensurePeriodNavigationFixtures(request)
  const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
  const current = await request.get('/api/ledger/budgets')
  expect(current.ok(), await current.text()).toBe(true)
  const { cycle, currentDefaultMinor } = await current.json()
  const base = Temporal.PlainDate.from(cycle.start).toZonedDateTime({ timeZone: timezone, plainTime: '00:00' }).epochMilliseconds
  const rows = 29
  for (let i = 1; i <= rows; i++) {
    await createPeriodExpense(request, {
      accountId: account.id, categoryId, amountMinor: i * 100 + 1100,
      occurredAt: base + i * 1000, payee: `验收支出 ${i}`, key: randomUUID(),
    })
  }

  const save = async (amountMinor: number | null) => {
    const response = await request.put('/api/ledger/budgets', { data: { kind: 'default', amountMinor } })
    expect(response.ok(), await response.text()).toBe(true)
  }
  const output = process.env.NUVYN_HOME_EXPENSES_SCREENSHOTS
  try {
    await save(null)
    const pageLoaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ledger/budgets/current/expenses')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    expect((await pageLoaded).ok()).toBe(true)
    const budget = page.getByRole('region', { name: '预算', exact: true })
    const expenses = page.getByRole('region', { name: '周期支出', exact: true })
    const scroller = expenses.locator('.expenses-scroll')
    await expect(budget.getByText('本周期未设置预算')).toBeVisible()
    await expect(expenses.getByText('验收支出 29', { exact: true })).toBeVisible()
    await save(280000)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(budget.getByText('日均可支出', { exact: false })).toContainText(/· \d+天/)
    await expect(budget.getByText(/本周期剩余/)).toHaveCount(0)
    const box = (await expenses.boundingBox())!
    const budgetBox = (await budget.boundingBox())!
    expect(box.width).toBeCloseTo(budgetBox.width)
    expect(box.height).toBeCloseTo(budgetBox.height)
    expect(box.y).toBeCloseTo(budgetBox.y)
    const recentBox = (await page.getByRole('region', { name: '最近访问', exact: true }).boundingBox())!
    expect(box.x).toBeCloseTo(recentBox.x)
    expect(box.width).toBeCloseTo(recentBox.width)
    await expect(scroller.getByRole('listitem')).toHaveCount(25)
    await expect(expenses.getByText('验收支出 1', { exact: true })).toHaveCount(0)
    const link = expenses.getByRole('link', { name: '查看本周期支出' })
    const href = new URL((await link.getAttribute('href'))!, page.url())
    expect(Object.fromEntries(href.searchParams)).toEqual({ from: cycle.start, to: cycle.end, type: 'budget-expense' })
    const headerOffset = (await expenses.getByRole('heading').boundingBox())!.y - (await expenses.boundingBox())!.y
    let pageStarted!: () => void
    let releasePage!: () => void
    const paging = new Promise<void>(resolve => { pageStarted = resolve })
    const release = new Promise<void>(resolve => { releasePage = resolve })
    await page.route('**/api/ledger/budgets/current/expenses?cursor=*', async route => {
      pageStarted()
      await release
      await route.continue()
    }, { times: 1 })
    const offsetOf = (title: string) => scroller.evaluate((el, label) => {
      const row = [...el.querySelectorAll('[data-expense-id]')].find(node => node.querySelector('.expense-description > span')?.textContent === label)
      return row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top : null
    }, title)
    await scroller.focus()
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
    await paging
    try {
      const stale = page.waitForResponse(response => response.url().includes('/expenses?cursor=') && response.status() === 409)
      const refreshed = page.waitForResponse(response => response.url().includes('/expenses?refreshSize=') && response.ok())
      const anchorOffset = await offsetOf('验收支出 6')
      await createPeriodExpense(request, {
        accountId: account.id, categoryId, amountMinor: 100, occurredAt: base + 40_000,
        payee: '验收支出 新增', key: randomUUID(),
      })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      releasePage()
      await stale
      await refreshed
      await expect(expenses.getByText('验收支出 1', { exact: true })).toHaveCount(1)
      await expect.poll(() => offsetOf('验收支出 6')).toBeCloseTo(anchorOffset!, 0)
    } finally {
      releasePage()
    }
    const topOfTarget = await offsetOf('验收支出 20')
    await scroller.evaluate((el, relativeTop) => { el.scrollTop += relativeTop + 4 }, topOfTarget!)
    const keepOffset = await offsetOf('验收支出 20')
    await save(310000)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(budget.getByText('¥3,100', { exact: true })).toBeVisible()
    expect(await offsetOf('验收支出 20')).toBeCloseTo(keepOffset!, 0)
    const transaction = async (search: string) => {
      const response = await request.get(`/api/ledger/transactions?search=${encodeURIComponent(search)}`)
      expect(response.ok()).toBe(true)
      return (await response.json()).transactions.find((item: { payee: string }) => item.payee === search)
    }
    const changed = await transaction('验收支出 20')
    const edit = await request.patch(`/api/ledger/transactions/${changed.id}`, {
      data: { expectedVersion: changed.version, amountMinor: 5200 },
    })
    expect(edit.ok(), await edit.text()).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(expenses.getByRole('link', { name: /验收支出 20/ })).toContainText('¥52')
    expect(await offsetOf('验收支出 20')).toBeCloseTo(keepOffset!, 0)
    const removed = await transaction('验收支出 20')
    const neighbour = await offsetOf('验收支出 19')
    const dropped = await request.delete(`/api/ledger/transactions/${removed.id}`, { data: { expectedVersion: removed.version } })
    expect(dropped.ok(), await dropped.text()).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(expenses.getByText('验收支出 20', { exact: true })).toHaveCount(0)
    expect(await offsetOf('验收支出 19')).toBeCloseTo(neighbour!, 0)
    await expect.poll(async () => (await expenses.boundingBox())!.height).toBeCloseTo(box.height)
    expect((await expenses.getByRole('heading').boundingBox())!.y - (await expenses.boundingBox())!.y).toBeCloseTo(headerOffset)
    await scroller.evaluate(el => { el.scrollTop = 0 })
    await page.setViewportSize({ width: 1024, height: 820 })
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024)
    await expenses.getByRole('link', { name: /验收支出 29/ }).click()
    await expect(page).toHaveURL(/\/ledger\/transactions\?.*type=budget-expense/)
    await expect(page.getByTestId('ledger-transaction-detail-sheet')).toBeVisible()
    await expect(page.getByTestId('ledger-transaction-detail-sheet')).toContainText('验收支出 29')
    await expect.poll(() => new URL(page.url()).searchParams.has('transactionId')).toBe(false)
    await page.getByRole('button', { name: '关闭交易详情' }).click()
    await expect(page.getByTestId('ledger-transaction-detail-sheet')).not.toBeVisible()
    await page.reload()
    await expect(page.getByRole('tab', { name: '计入预算' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('ledger-transaction-detail-sheet')).not.toBeVisible()
    if (output) {
      const darkLoaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ledger/budgets/current/expenses')
      await page.goto('/')
      expect((await darkLoaded).ok()).toBe(true)
      await expect(expenses.getByText('验收支出 新增', { exact: true })).toBeVisible()
      await page.screenshot({ path: `${output}/home-expenses-dark.png`, fullPage: true })
    }
  } finally {
    await save(currentDefaultMinor)
    const response = await request.get(`/api/ledger/transactions?limit=100&search=${encodeURIComponent('验收支出')}`)
    if (response.ok()) {
      const { transactions } = await response.json()
      for (const row of transactions) {
        await request.delete(`/api/ledger/transactions/${row.id}`, { data: { expectedVersion: row.version } })
      }
    }
  }
})

test('Home drains queued refreshes, resets on rollover, and drops responses after sign-out', async ({ page, request, baseURL }) => {
  await ensureLedgerDashboardFixtures(request)
  // Revoke only this test's browser session, not the worker-wide fixture.
  await page.context().clearCookies()
  const credentials = { username: 'e2e-owner', password: 'e2e-owner-password-strong-123' }
  const login = await page.request.post('/api/auth/login', { data: credentials, headers: { Origin: baseURL! } })
  expect(login.ok(), await login.text()).toBe(true)

  const budgetResponse = await request.get('/api/ledger/budgets')
  expect(budgetResponse.ok()).toBe(true)
  const budget = await budgetResponse.json()
  let cycle = budget.cycle
  let snapshot = 'first-cycle'
  const heldPage = Promise.withResolvers<void>()
  const pageStarted = Promise.withResolvers<void>()
  let holdRefresh: ReturnType<typeof Promise.withResolvers<void>> | undefined
  let refreshStarted: ReturnType<typeof Promise.withResolvers<void>> | undefined
  const endpoint = '**/api/ledger/budgets/current/expenses**'
  await page.route(endpoint, async route => {
    const cursor = new URL(route.request().url()).searchParams.has('cursor')
    const [currentCycle, key] = [cycle, snapshot]
    const rows = (offset: number, count: number) => Array.from({ length: count }, (_, index) => ({
      id: `${key}-${offset + index}`, title: `${key} 明细 ${offset + index}`,
      date: currentCycle.start, category: '测试分类', expenseMinor: 300,
    }))
    if (cursor) {
      pageStarted.resolve()
      await heldPage.promise
    } else if (holdRefresh) {
      refreshStarted?.resolve()
      await holdRefresh.promise
    }
    await route.fulfill({ json: {
      budget: { ...budget, cycle: currentCycle, budgetMinor: 20000, remainingMinor: 12000, daysRemaining: 10, dailyAllowanceMinor: 1200 },
      snapshot: key, rows: cursor ? rows(25, 3) : rows(0, 25),
      nextCursor: cursor ? null : 'next',
    } }).catch(() => undefined)
  })

  const panel = page.getByRole('region', { name: '周期支出', exact: true })
  const scroll = panel.locator('.expenses-scroll')
  const triggerRefresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const waitForRefresh = () => page.waitForResponse(res => res.url().includes('/expenses?refreshSize=') && res.ok())
  const openHome = async (label: string, fromWorkspace = false) => {
    const loaded = page.waitForResponse(res => new URL(res.url()).pathname === '/api/ledger/budgets/current/expenses' && res.ok())
    if (fromWorkspace) await page.getByRole('button', { name: 'Nuvyn 首页', exact: true }).click()
    else await page.goto('/')
    await loaded
    await expect(panel.getByText(label, { exact: true })).toBeVisible()
  }
  await openHome('first-cycle 明细 0')
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight })
  await pageStarted.promise
  const queued = waitForRefresh()
  const before = await scroll.evaluate(el => el.scrollTop)
  await triggerRefresh()
  heldPage.resolve()
  await queued
  await expect(scroll.getByRole('listitem')).toHaveCount(28)
  expect(await scroll.evaluate(el => el.scrollTop)).toBe(before)

  cycle = { start: Temporal.PlainDate.from(cycle.end).add({ days: 1 }).toString(), end: Temporal.PlainDate.from(cycle.end).add({ months: 1 }).toString() }
  snapshot = 'next-cycle'
  const rollover = waitForRefresh()
  await triggerRefresh()
  await rollover
  await expect(panel.getByText('next-cycle 明细 0', { exact: true })).toBeVisible()
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(0)
  await expect(panel.getByText('first-cycle 明细 0', { exact: true })).toHaveCount(0)

  holdRefresh = Promise.withResolvers<void>()
  refreshStarted = Promise.withResolvers<void>()
  await triggerRefresh()
  await refreshStarted.promise
  await page.getByRole('link', { name: '月度支出预算' }).click()
  await expect(page).toHaveURL(/\/ledger\/budget$/)
  await expect(panel).toHaveCount(0)
  holdRefresh.resolve()
  holdRefresh = undefined
  await openHome('next-cycle 明细 0', true)

  // Keep a successful old response pending across the session change.
  holdRefresh = Promise.withResolvers<void>()
  refreshStarted = Promise.withResolvers<void>()
  await triggerRefresh()
  await refreshStarted.promise
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-logout').click()
  await expect(page).toHaveURL(/\/login(?:\?|$)/)
  await expect(panel).toHaveCount(0)
  holdRefresh.resolve()
  holdRefresh = undefined
  snapshot = 'signed-in-again'
  await page.locator('#login-username').fill(credentials.username)
  await page.locator('#login-password').fill(credentials.password)
  const signedIn = page.waitForResponse(res => res.url().endsWith('/api/auth/login') && res.request().method() === 'POST')
  await page.locator('.auth-submit').click()
  expect((await signedIn).ok()).toBe(true)
  // First login into Note can lazily load the editor before the router commits.
  await page.waitForURL(url => url.pathname !== '/login', { waitUntil: 'commit' })
  await openHome('signed-in-again 明细 0', true)
  await expect(panel.getByText('next-cycle 明细 0', { exact: true })).toHaveCount(0)
})
