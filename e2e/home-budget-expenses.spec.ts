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
    expect(Object.fromEntries(href.searchParams)).toEqual({ from: cycle.start, to: cycle.end, type: 'expense' })
    const headerOffset = (await expenses.getByRole('heading').boundingBox())!.y - (await expenses.boundingBox())!.y
    await scroller.focus()
    await scroller.press('End')
    await expect(expenses.getByText('验收支出 1', { exact: true })).toHaveCount(1)
    await expect.poll(async () => (await expenses.boundingBox())!.height).toBeCloseTo(box.height)
    expect((await expenses.getByRole('heading').boundingBox())!.y - (await expenses.boundingBox())!.y).toBeCloseTo(headerOffset)
    await scroller.evaluate(el => { el.scrollTop = 0 })
    await page.setViewportSize({ width: 1024, height: 820 })
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024)
    await expenses.getByRole('link', { name: /验收支出 29/ }).click()
    await expect(page).toHaveURL(/\/ledger\/transactions\?.*transactionId=/)
    await expect(page.getByTestId('ledger-transaction-detail-sheet')).toBeVisible()
    await expect(page.getByTestId('ledger-transaction-detail-sheet')).toContainText('验收支出 29')
    if (output) {
      const darkLoaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ledger/budgets/current/expenses')
      await page.goto('/')
      expect((await darkLoaded).ok()).toBe(true)
      await expect(expenses.getByText('验收支出 29', { exact: true })).toBeVisible()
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
