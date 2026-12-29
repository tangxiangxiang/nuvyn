import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { formatLedgerMoney } from '../src/features/ledger/money'
import type { LedgerBudget, LedgerBudgetExpenseOverview } from '../shared/ledgerBudget'
import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } })

const budgetApi = '/api/ledger/budgets'
const displayed = (date: string) => date.replaceAll('-', '.')
const range = ({ start, end }: LedgerBudget['cycle']) => `${displayed(start)} — ${displayed(Temporal.PlainDate.from(end).add({ days: 1 }).toString())}`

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
    const settings = modal.getByRole('region', { name: '周期预算' })
    const day = settings.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
    await expect(day.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
    await expect(day).toContainText('修改后重新划分所有预算周期。')
    if (output) await page.screenshot({ path: output + '/budget-cycle-before.png', animations: 'disabled' })
    await day.locator('.n-select').click()
    await page.getByText('每月 ' + startDay + ' 日', { exact: true }).click()
    await expect(day).toContainText(range(expected))
    await expect(day).toContainText('历史预算统计也会重新计算')
    const saved = page.waitForResponse(r => r.url().endsWith(budgetApi) && r.request().method() === 'PUT')
    await day.getByRole('button', { name: '保存', exact: true }).click()
    const update = await saved
    expect(update.ok()).toBe(true)
    expect(await update.json()).toMatchObject({ cycle: expected, startDay, overrideConflict: null, budgetMinor: 300000 })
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
    const restored = await request.put(budgetApi, { data: { kind: 'start-day', startDay: initial.startDay, previewToken: preview.previewToken } })
    expect(restored.ok()).toBe(true)
    await request.put(budgetApi, { data: { kind: 'default', amountMinor: null } })
  }
})

test('Home reflects the global start day in expense overview, details and historical navigation', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000)
  await ensureLedgerDashboardFixtures(request)
  const initial = await (await request.put(budgetApi, { data: { kind: 'default', amountMinor: 300000 } })).json() as LedgerBudget
  const day = initial.startDay === 20 ? 1 : 20
  const today = Temporal.Now.plainDateISO('Asia/Shanghai')
  const anchor = (date: Temporal.PlainDate) => date.with({ day: Math.min(day, date.daysInMonth) })
  const start = Temporal.PlainDate.compare(today, anchor(today)) < 0 ? anchor(today.subtract({ months: 1 })) : anchor(today)
  const current = { start: start.toString(), end: anchor(start.add({ months: 1 })).subtract({ days: 1 }).toString() }
  const previous = { start: anchor(start.subtract({ months: 1 })).toString(), end: start.subtract({ days: 1 }).toString() }
  const { categoryId } = await ensurePeriodNavigationFixtures(request)
  const account = (await getAccounts(request)).find(row => row.archivedAt === null)!
  const expense = await request.post('/api/ledger/transactions', { data: {
    type: 'expense', accountId: account.id, categoryId, amountMinor: 4750, payee: '新周期边界验收', note: '',
    occurredAt: start.toZonedDateTime({ timeZone: 'Asia/Shanghai', plainTime: '00:00' }).epochMilliseconds,
  }, headers: { 'Idempotency-Key': randomUUID() } })
  expect(expense.status(), await expense.text()).toBe(201)
  const record = await expense.json()
  let releaseOld = () => {}
  try {
    await page.goto('/')
    const home = page.getByRole('region', { name: '预算', exact: true })
    await expect(home).toContainText(range(initial.cycle))
    await page.screenshot({ path: testInfo.outputPath('cycle-home-before.png'), animations: 'disabled' })
    await home.getByRole('button', { name: '预算设置' }).click()
    const modal = page.getByRole('dialog', { name: '预算设置', exact: true })
    const form = modal.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
    await form.locator('.n-select').click()
    await page.getByText('每月 ' + day + ' 日', { exact: true }).click()
    await expect(form).toContainText(range(current))
    await expect(form).toContainText('历史预算统计也会重新计算')
    await page.screenshot({ path: testInfo.outputPath('cycle-preview.png'), animations: 'disabled' })
    let oldCaptured = false
    const holdOld = new Promise<void>(resolve => { releaseOld = resolve })
    await page.route('**' + budgetApi + '/current/overview', async route => {
      if (oldCaptured) { await route.continue(); return }
      const old = await route.fetch()
      oldCaptured = true
      await holdOld
      await route.fulfill({ response: old }).catch(() => {})
    })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => oldCaptured).toBe(true)
    const updated = page.waitForResponse(r => r.url().endsWith(budgetApi) && r.request().method() === 'PUT' && r.ok())
    await form.getByRole('button', { name: '保存', exact: true }).click()
    expect((await (await updated).json()).cycle).toEqual(current)
    const nav = modal.getByRole('navigation', { name: '预算周期' })
    await expect(nav).toContainText(range(current))
    const currentHeight = (await modal.boundingBox())!.height
    await nav.getByRole('button', { name: '上一个预算周期' }).click()
    await expect(nav).toContainText(range(previous))
    await expect.poll(async () => Math.abs((await modal.boundingBox())!.height - currentHeight)).toBeLessThan(1)
    await page.screenshot({ path: testInfo.outputPath('cycle-history.png'), animations: 'disabled' })
    await nav.getByRole('button', { name: '下一个预算周期' }).click()
    await expect(nav).toContainText(range(current))
    await page.screenshot({ path: testInfo.outputPath('cycle-settings-after.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect(home).toContainText(range(current))
    releaseOld()
    await expect(home).toContainText(range(current))
    const overview = await (await request.get(budgetApi + '/current/overview')).json() as LedgerBudgetExpenseOverview
    expect(overview.budget.cycle).toEqual(current)
    expect(overview.categories.reduce((sum, row) => sum + row.amountMinor, 0)).toBe(overview.budget.spentMinor)
    const details = await (await request.get(budgetApi + '/current/expenses?snapshot=' + overview.snapshot)).json()
    expect(details.totalMinor).toBe(overview.budget.spentMinor)
    expect(details.rows.some(row => row.id === record.id)).toBe(true)
    await page.getByRole('region', { name: '支出构成', exact: true }).getByRole('button', { name: '周期支出明细' }).click()
    const detail = page.getByRole('dialog', { name: '周期支出明细', exact: true })
    await expect(detail.getByTestId('budget-expense-detail-cycle')).toContainText(displayed(current.start))
    await expect(detail.getByTestId('budget-expense-detail-cycle')).toContainText(displayed(current.end))
    await expect(detail.getByText('新周期边界验收', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('cycle-detail.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(detail).toBeHidden()
    await page.screenshot({ path: testInfo.outputPath('cycle-home-after.png'), animations: 'disabled' })
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await home.getByRole('button', { name: '预算设置' }).click()
    await expect(nav).toContainText(range(current))
    await page.screenshot({ path: testInfo.outputPath('cycle-settings-dark.png'), animations: 'disabled' })
  } finally {
    releaseOld()
    await request.delete('/api/ledger/transactions/' + record.id, { data: { expectedVersion: record.version } })
    const preview = await (await request.get(budgetApi + '/cycle-preview?startDay=' + initial.startDay)).json()
    expect((await request.put(budgetApi, { data: { kind: 'start-day', startDay: initial.startDay, previewToken: preview.previewToken } })).ok()).toBe(true)
    await request.put(budgetApi, { data: { kind: 'default', amountMinor: null } })
  }
})

test('colliding independent budgets block reanchoring and remain selectable', async ({ page, request }, testInfo) => {
  test.setTimeout(60_000)
  await ensureLedgerDashboardFixtures(request)
  const initial = await (await request.get(budgetApi)).json() as LedgerBudget
  const changeDay = async (day: number) => {
    const preview = await (await request.get(budgetApi + '/cycle-preview?startDay=' + day)).json()
    return request.put(budgetApi, { data: { kind: 'start-day', startDay: day, previewToken: preview.previewToken } })
  }
  const feb = { cycleStart: '2027-02-28', cycleEnd: '2027-03-29' }
  const mar = { cycleStart: '2027-03-30', cycleEnd: '2027-04-29' }
  expect((await changeDay(30)).ok()).toBe(true)
  try {
    expect((await request.put(budgetApi, { data: { kind: 'cycle', ...feb, amountMinor: 0 } })).ok()).toBe(true)
    expect((await request.put(budgetApi, { data: { kind: 'cycle', ...mar, amountMinor: 120000 } })).ok()).toBe(true)
    await page.goto('/ledger/budget')
    const modal = page.getByRole('dialog', { name: '预算设置', exact: true })
    const form = modal.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
    await form.locator('.n-select').click()
    await page.getByText('每月 31 日', { exact: true }).click()
    await expect(form.getByRole('alert')).toContainText('落入同一个周期')
    await expect(form.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
    await expect(form.getByRole('button', { name: '2027.02.28 — 2027.03.30' })).toBeVisible()
    await expect(form.getByRole('button', { name: '2027.03.30 — 2027.04.30' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('cycle-conflict-preview.png'), animations: 'disabled' })
    await form.getByRole('button', { name: '2027.03.30 — 2027.04.30' }).click()
    await expect(modal.getByRole('textbox', { name: '所选周期预算' })).toHaveValue('1200.00')
    expect((await (await request.get(budgetApi + '?cycleStart=' + feb.cycleStart)).json()).budgetMinor).toBe(0)
    expect((await (await request.get(budgetApi + '?cycleStart=' + mar.cycleStart)).json()).budgetMinor).toBe(120000)
    await modal.getByRole('button', { name: '恢复默认', exact: true }).click()
    await expect(form.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
  } finally {
    await request.put(budgetApi, { data: { kind: 'inherit', ...feb } })
    await request.put(budgetApi, { data: { kind: 'inherit', ...mar } })
    expect((await changeDay(initial.startDay)).ok()).toBe(true)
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
    await expect(home.getByRole('heading', { name: '预算', exact: true })).toHaveText('预算')
    await expect(home).toContainText(range(budget.cycle))
    await expect(home.locator('.home-budget-details dl > div').first()).toContainText(/[¥￥]3,000/)
    const projects = page.getByRole('region', { name: '项目', exact: true })
    await expect(projects.getByRole('link', { name: '全部项目' })).toBeVisible()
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
    const amount = modal.getByRole('textbox', { name: '默认周期预算' })
    await expect(amount).toHaveValue('3000.00')
    if (output) await page.screenshot({ path: `${output}/home-budget-settings.png` })
    await amount.fill('4100')
    const refreshed = page.waitForResponse(async r => r.url().endsWith(overviewPath) && r.ok()
      && (await r.json()).budget.budgetMinor === 410000)
    await modal.locator('form').filter({ has: page.getByRole('textbox', { name: '默认周期预算' }) }).getByRole('button', { name: '保存', exact: true }).click()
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
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('dialog', { name: '全部项目' })).toBeVisible()
  } finally {
    if (projectId) await request.delete('/api/projects/' + projectId)
    if (expense) await request.delete('/api/ledger/transactions/' + expense.id, { data: { expectedVersion: expense.version } })
    await request.put(budgetApi, { data: { kind: 'default', amountMinor: null } })
  }
})

test('rapid budget navigation only applies the newest period response', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const initial = await (await request.get(budgetApi)).json() as LedgerBudget
  const nextResponse = await request.get(budgetApi + '?cycleStart=' + initial.nextStart)
  expect(nextResponse.ok()).toBe(true)
  const next = await nextResponse.json() as LedgerBudget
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
    await expect(nav).toContainText(range(next.cycle))
  } finally { release() }
  await expect(nav).toContainText(range(next.cycle))
  await expect(nav).not.toContainText(displayed(initial.previousStart!))
})

test('Ledger renders budget management inside Settings and retains its workspace state', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const current = await (await request.get(budgetApi)).json() as LedgerBudget
  const candidate = [10, 15, 25].find(day => day !== current.startDay)!
  const overview = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ledger/overview' && response.ok())
  await page.goto('/ledger', { waitUntil: 'domcontentloaded' })
  await overview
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
    const modal = settings
    await expect(modal.locator('.budget-manager')).toBeVisible()
    await expect(page.getByRole('dialog', { name: '预算设置', exact: true })).toHaveCount(0)
    await expect(page).toHaveURL(originalUrl)
    const day = modal.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
    await day.locator('.n-select').click()
    await page.getByText(`每月 ${candidate} 日`, { exact: true }).click()
    await expect(day.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    // The draft start day is intentionally not committed.
    const amount = modal.getByRole('textbox', { name: '默认周期预算' })
    await amount.fill('3650')
    const saved = page.waitForResponse(r => r.url().endsWith(budgetApi) && r.request().method() === 'PUT' && r.ok())
    await modal.locator('form').filter({ has: page.getByRole('textbox', { name: '默认周期预算' }) }).getByRole('button', { name: '保存', exact: true }).click()
    expect((await (await saved).json()).currentDefaultMinor).toBe(365000)
    await expect(modal).toContainText(/[¥￥]3,650/)
    if (output) await page.screenshot({ path: `${output}/ledger-budget-settings.png` })
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect(page).toHaveURL(originalUrl)
    await expect(dashboard).toHaveAttribute('data-budget-mount-probe', 'original')
    expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(originalScroll)
    expect(await (await request.get(budgetApi)).json()).toMatchObject({ currentDefaultMinor: 365000, startDay: current.startDay })
  } finally {
    await request.put(budgetApi, { data: { kind: 'default', amountMinor: current.currentDefaultMinor } })
  }
})
