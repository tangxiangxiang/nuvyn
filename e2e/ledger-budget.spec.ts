import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { formatLedgerMoney } from '../src/features/ledger/money'
import type { LedgerBudget, LedgerBudgetExpenseOverview } from '../shared/ledgerBudget'
import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } })

const budgetApi = '/api/ledger/budgets'
const displayed = (date: string) => date.replaceAll('-', '.')
const range = ({ start, end }: LedgerBudget['cycle']) => `${displayed(start)} — ${displayed(end)}`

test('legacy budget link opens settings and applying a start day immediately updates the current period', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const response = await request.put(budgetApi, { data: { kind: 'default', amountMinor: 300000 } })
  expect(response.ok()).toBe(true)
  const initial = await response.json() as LedgerBudget
  const today = Temporal.Now.plainDateISO('Asia/Shanghai')
  const startDay = initial.startDay === today.day ? (today.day === 31 ? 30 : today.day + 1) : today.day
  const anchor = (date: Temporal.PlainDate) => date.with({ day: Math.min(startDay, date.daysInMonth) })
  const start = Temporal.PlainDate.compare(today, anchor(today)) < 0 ? anchor(today.subtract({ months: 1 })) : anchor(today)
  const expected = { start: start.toString(), end: anchor(start.add({ months: 1 })).subtract({ days: 1 }).toString() }
  const output = process.env.NUVYN_HOME_BUDGET_SETTINGS_SCREENSHOTS
  try {
    await page.goto('/ledger/budget?source=bookmark#budget', { waitUntil: 'domcontentloaded' })
    await expect(page).toHaveURL('/ledger?source=bookmark#budget')
    const modal = page.getByRole('dialog', { name: '预算设置', exact: true })
    const settings = modal.getByRole('region', { name: '月度支出预算' })
    const day = settings.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
    await expect(day.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
    await expect(day).toContainText('保存后立即生效。')
    if (output) await page.screenshot({ path: output + '/budget-cycle-before.png', animations: 'disabled' })
    await day.locator('.n-select').click()
    await page.getByText('每月 ' + startDay + ' 日', { exact: true }).click()
    await expect(day).toContainText(range(expected))
    const saved = page.waitForResponse(r => r.url().endsWith(budgetApi) && r.request().method() === 'PUT')
    await day.getByRole('button', { name: '保存', exact: true }).click()
    const update = await saved
    expect(update.ok()).toBe(true)
    expect(await update.json()).toMatchObject({ cycle: expected, startDay, legacyPending: null, budgetMinor: 300000 })
    await expect(settings.getByRole('navigation', { name: '预算周期' })).toContainText(range(expected))
    await expect(day.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
    if (output) await page.screenshot({ path: output + '/budget-cycle-after.png', animations: 'disabled' })
    const overview = await (await request.get(budgetApi + '/current/overview')).json()
    expect(overview.budget.cycle).toEqual(expected)
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect(page).toHaveURL('/ledger?source=bookmark#budget')
  } finally {
    const preview = await (await request.get(budgetApi + '/cycle-preview?startDay=' + initial.startDay)).json()
    const restored = await request.put(budgetApi, { data: { kind: 'start-day', startDay: initial.startDay, effectiveOn: preview.effectiveOn } })
    expect(restored.ok()).toBe(true)
    await request.put(budgetApi, { data: { kind: 'default', amountMinor: null } })
  }
})

test('Home opens existing budget settings, saves and refreshes both panels without navigation', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const configured = await request.put(budgetApi, { data: { kind: 'default', amountMinor: 300000 } })
  expect(configured.ok()).toBe(true)
  const budget = await configured.json() as LedgerBudget
  let projectId: string | undefined
  let expense: { id: string; version: number } | undefined
  try {
    const project = await request.post('/api/projects', { data: { name: 'Nuvyn UI 验收', description: '首页项目快捷入口', pinned: true } })
    expect(project.status()).toBe(201)
    projectId = (await project.json()).project.id
    const { categoryId, timezone } = await ensurePeriodNavigationFixtures(request)
    const account = (await getAccounts(request)).find(row => row.archivedAt === null)!
    const overviewPath = `${budgetApi}/current/overview`
    const initial = await (await request.get(overviewPath)).json() as LedgerBudgetExpenseOverview
    const previousMinor = initial.categories.find(row => row.categoryId === categoryId)?.amountMinor ?? 0
    const expectedExpense = formatLedgerMoney(previousMinor + 2500, initial.budget.currency, 'zh-CN')
    const created = await request.post('/api/ledger/transactions', {
      data: { type: 'expense', accountId: account.id, categoryId, amountMinor: 2500, payee: '首页预算验收', note: '',
        occurredAt: Temporal.PlainDate.from(budget.cycle.start).toZonedDateTime({ timeZone: timezone, plainTime: '00:00' }).epochMilliseconds },
      headers: { 'Idempotency-Key': randomUUID() },
    })
    expect(created.status()).toBe(201)
    expense = await created.json()
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const home = page.getByRole('region', { name: '预算', exact: true })
    await expect(home.getByRole('heading', { name: '预算', exact: true })).toContainText('BUDGET')
    await expect(home).toContainText(range(budget.cycle))
    await expect(home.locator('.home-budget-details dl > div').first()).toContainText(/[¥￥]3,000/)
    const projects = page.getByRole('region', { name: '项目', exact: true })
    await expect(projects.getByRole('link', { name: '全部项目' })).toHaveAttribute('href', '/projects')
    await expect(projects.getByRole('link', { name: 'Nuvyn UI 验收' })).toBeVisible()
    const expenses = page.getByRole('region', { name: '支出构成', exact: true })
    await expect(expenses.locator(`[data-category-id="${categoryId}"] .ledger-breakdown-amount`)).toHaveText(expectedExpense)
    const before = await (await request.get(overviewPath)).json()
    const writes: string[] = []
    page.on('request', r => { if (r.url().endsWith(budgetApi) && r.method() === 'PUT') writes.push(r.url()) })
    const output = process.env.NUVYN_HOME_BUDGET_SETTINGS_SCREENSHOTS
    if (output) await page.screenshot({ path: `${output}/home-action-icons.png`, fullPage: true })
    const settingsButton = home.getByRole('button', { name: '预算设置' })
    await settingsButton.click()
    const modal = page.getByRole('dialog', { name: '预算设置', exact: true })
    await expect(modal).toBeVisible()
    await expect(page).toHaveURL('/')
    await expect(modal.getByRole('navigation', { name: '预算周期' })).toContainText(range(budget.cycle))
    const amount = modal.getByRole('textbox', { name: '默认月度预算' })
    await expect(amount).toHaveValue('3000.00')
    if (output) await page.screenshot({ path: `${output}/home-budget-settings.png` })
    await amount.fill('4100')
    const refreshed = page.waitForResponse(async r => r.url().endsWith(overviewPath) && r.ok()
      && (await r.json()).budget.budgetMinor === 410000)
    await modal.locator('form').filter({ has: page.getByRole('textbox', { name: '默认月度预算' }) }).getByRole('button', { name: '保存', exact: true }).click()
    const after = await (await refreshed).json()
    expect(after.categories).toEqual(before.categories)
    await expect(expenses.locator(`[data-category-id="${categoryId}"] .ledger-breakdown-amount`)).toHaveText(expectedExpense)
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect(home.locator('.home-budget-details dl > div').first()).toContainText(/[¥￥]4,100/)
    expect(writes).toHaveLength(1)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    if (output) await page.screenshot({ path: `${output}/home-action-icons-dark.png`, fullPage: true })
    await settingsButton.click()
    await expect(amount).toHaveValue('4100.00')
    if (output) await page.screenshot({ path: `${output}/home-budget-settings-dark.png` })
    await amount.fill('5200')
    const day = modal.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
    const candidate = budget.startDay === 15 ? 25 : 15
    await day.locator('.n-select').click()
    await page.getByText(`每月 ${candidate} 日`, { exact: true }).click()
    await expect(day.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    expect(writes).toHaveLength(1)
    expect((await (await request.get(budgetApi)).json()).currentDefaultMinor).toBe(410000)
    await expect(home.locator('.home-budget-details dl > div').first()).toContainText(/[¥￥]4,100/)
    await projects.getByRole('link', { name: '全部项目' }).click()
    await expect(page).toHaveURL('/projects')
  } finally {
    if (projectId) await request.delete('/api/projects/' + projectId)
    if (expense) await request.delete('/api/ledger/transactions/' + expense.id, { data: { expectedVersion: expense.version } })
    await request.put(budgetApi, { data: { kind: 'default', amountMinor: null } })
  }
})

test('rapid budget navigation only applies the newest period response', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const initial = await (await request.get(budgetApi)).json() as LedgerBudget
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  let started!: () => void
  const first = new Promise<void>(resolve => { started = resolve })
  await page.route(`**${budgetApi}?cycleStart=${initial.previousStart}`, async route => {
    const response = await route.fetch()
    started()
    await hold
    await route.fulfill({ response }).catch(() => { /* older browser request was aborted */ })
  })

  await page.goto('/ledger/budget', { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL('/ledger')
  const nav = page.getByRole('dialog', { name: '预算设置', exact: true }).getByRole('navigation', { name: '预算周期' })
  await expect(nav).toContainText(range(initial.cycle))
  await nav.getByRole('button', { name: '上一个预算周期' }).click()
  try {
    await first
    await nav.getByRole('button', { name: '下一个预算周期' }).click()
    await expect(nav).toContainText(displayed(initial.nextStart!))
  } finally { release() }
  await expect(nav).toContainText(displayed(initial.nextStart!))
  await expect(nav).not.toContainText(displayed(initial.previousStart!))
})

test('Ledger opens the same budget dialog from Settings and retains its workspace state', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const current = await (await request.get(budgetApi)).json() as LedgerBudget
  const candidate = [10, 15, 25].find(day => day !== current.startDay && day !== current.legacyPending?.startDay)!
  await page.goto('/ledger', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
  const originalUrl = page.url()
  const dashboard = page.getByTestId('ledger-dashboard')
  await dashboard.evaluate(el => el.setAttribute('data-budget-mount-probe', 'original'))
  const originalScroll = await page.evaluate(() => document.scrollingElement!.scrollTop)
  const output = process.env.NUVYN_HOME_BUDGET_SETTINGS_SCREENSHOTS
  try {
    await page.getByTestId('account-button').click()
    await page.getByTestId('account-settings').click()
    const settings = page.locator('.settings-modal')
    await settings.getByRole('button', { name: '账本', exact: true }).click()
    await expect(settings.getByRole('button', { name: '预算', exact: true })).toHaveAttribute('aria-current', 'page')
    await settings.getByRole('button', { name: '预算', exact: true }).click()
    const modal = page.getByRole('dialog', { name: '预算设置', exact: true })
    await expect(modal).toBeVisible()
    await expect(settings).toHaveCount(0)
    await expect(page).toHaveURL(originalUrl)
    const day = modal.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
    await day.locator('.n-select').click()
    await page.getByText(`每月 ${candidate} 日`, { exact: true }).click()
    await expect(day.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    // The draft start day is intentionally not committed.
    const amount = modal.getByRole('textbox', { name: '默认月度预算' })
    await amount.fill('3650')
    const saved = page.waitForResponse(r => r.url().endsWith(budgetApi) && r.request().method() === 'PUT' && r.ok())
    await modal.locator('form').filter({ has: page.getByRole('textbox', { name: '默认月度预算' }) }).getByRole('button', { name: '保存', exact: true }).click()
    expect((await (await saved).json()).currentDefaultMinor).toBe(365000)
    await expect(modal).toContainText(/[¥￥]3,650/)
    if (output) await page.screenshot({ path: `${output}/ledger-budget-settings.png` })
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect(page).toHaveURL(originalUrl)
    await expect(dashboard).toHaveAttribute('data-budget-mount-probe', 'original')
    expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(originalScroll)
    expect(await (await request.get(budgetApi)).json()).toMatchObject({ currentDefaultMinor: 365000, legacyPending: current.legacyPending, startDay: current.startDay })
  } finally {
    await request.put(budgetApi, { data: { kind: 'default', amountMinor: current.currentDefaultMinor } })
  }
})
