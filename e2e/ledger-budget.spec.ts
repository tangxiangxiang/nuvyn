import type { LedgerBudget } from '../shared/ledgerBudget'
import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures } from './helpers/ledger-live'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } })

const budgetApi = '/api/ledger/budgets'
const displayed = (date: string) => date.replaceAll('-', '.')
const range = ({ start, end }: LedgerBudget['cycle']) => `${displayed(start)} — ${displayed(end)}`

test('budget settings preview, schedule and cancel a future start day', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const response = await request.put(budgetApi, { data: { kind: 'default', amountMinor: 300000 } })
  expect(response.ok()).toBe(true)
  const initial = await response.json() as LedgerBudget
  const startDay = initial.startDay === 15 ? 25 : 15

  try {
    await page.goto('/ledger/budget', { waitUntil: 'domcontentloaded' })
    const settings = page.getByRole('region', { name: '月度支出预算' })
    const day = settings.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
    await expect(day.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
    await day.locator('.n-select').click()
    await page.getByText(`每月 ${startDay} 日`, { exact: true }).click()
    await expect(day).toContainText('下个周期（过渡）')
    const scheduled = page.waitForResponse(r => r.url().endsWith(budgetApi) && r.request().method() === 'PUT')
    await day.getByRole('button', { name: '保存', exact: true }).click()
    expect((await scheduled).ok()).toBe(true)
    await expect(day).toContainText(`已安排：切换至每月 ${startDay} 日`)
    await expect(settings.getByRole('navigation', { name: '预算周期' })).toContainText(range(initial.cycle))

    await day.locator('.n-select').click()
    await page.getByText(`每月 ${initial.startDay} 日`, { exact: true }).click()
    await day.getByRole('button', { name: '取消待生效变更' }).click()
    await expect(day).not.toContainText('已安排')
    const latest = await request.get(`${budgetApi}/current`)
    expect(await latest.json()).toMatchObject({ cycle: initial.cycle, pending: null, budgetMinor: 300000 })
  } finally {
    await request.put(budgetApi, { data: { kind: 'start-day', startDay: initial.startDay, effectiveOn: initial.nextStart } })
    await request.put(budgetApi, { data: { kind: 'default', amountMinor: null } })
  }
})

test('Home and Ledger budget show the same official period and amount', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const configured = await request.put(budgetApi, { data: { kind: 'default', amountMinor: 300000 } })
  expect(configured.ok()).toBe(true)
  const budget = await configured.json() as LedgerBudget
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const home = page.getByRole('region', { name: '预算', exact: true })
    await expect(home.getByRole('heading', { name: '预算', exact: true })).toContainText('BUDGET')
    await expect(home).toContainText(range(budget.cycle))
    await expect(home.locator('.home-budget-details dl > div').first()).toContainText(/[¥￥]3,000/)
    await home.getByRole('link', { name: '月度支出预算' }).click()
    await expect(page.getByRole('navigation', { name: '预算周期' })).toContainText(range(budget.cycle))
    await expect(page.getByRole('textbox', { name: '默认月度预算' })).toHaveValue('3000.00')
  } finally {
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
  const nav = page.getByRole('navigation', { name: '预算周期' })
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

test('start-day options remain clickable inside the Settings backdrop', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const current = await (await request.get(budgetApi)).json() as LedgerBudget
  const candidate = [10, 15, 25].find(day => day !== current.startDay && day !== current.pending?.startDay)!
  await page.goto('/ledger/budget', { waitUntil: 'domcontentloaded' })
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const modal = page.locator('.settings-modal')
  await modal.getByRole('button', { name: '账本', exact: true }).click()
  const day = modal.locator('form').filter({ has: page.getByText('预算起始日', { exact: true }) })
  await day.locator('.n-select').click()
  const option = page.locator('.settings-backdrop').getByText(`每月 ${candidate} 日`, { exact: true })
  await option.click()
  await expect(day.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
})
