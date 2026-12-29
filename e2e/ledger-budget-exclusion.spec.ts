import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts, selectOptionContaining } from './helpers/ledger-live'
import { formatLedgerMoney } from '../src/features/ledger/money'
import type { LedgerBudget, LedgerBudgetExpenseOverview } from '../shared/ledgerBudget'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })

for (const [width, height, theme] of [[1440, 900, 'light'], [430, 932, 'dark']] as const) {
  test('expense budget exclusion survives reload and can be undone at ' + width, async ({ page, request }, info) => {
    await ensureLedgerDashboardFixtures(request)
    const account = (await getAccounts(request)).find(row => row.archivedAt === null)!
    const api = '/api/ledger/budgets'
    const original = await (await request.get(api)).json() as LedgerBudget
    const setBudget = async (amountMinor: number | null) => {
      const response = await request.put(api, { data: { kind: 'default', amountMinor } })
      expect(response.ok()).toBe(true)
      return await response.json() as LedgerBudget
    }
    const initial = await setBudget(300000)
    const initialOverview = await (await request.get(api + '/current/overview')).json() as LedgerBudgetExpenseOverview
    const budget = async () => await (await request.get(api)).json() as LedgerBudget
    let id = ''
    try {
      await page.setViewportSize({ width, height })
      await page.addInitScript(() => localStorage.setItem('nuvyn.theme', 'system'))
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/ledger')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.getByTestId('ledger-record-button').click()
      const sheet = page.getByTestId('ledger-transaction-sheet')
      const option = sheet.getByText('排除预算', { exact: true })
      await expect(sheet.getByRole('checkbox')).not.toBeChecked()
      await sheet.locator('#ledger-transaction-amount').fill('4000')
      for (const [label, name] of [['账户', account.name], ['分类', '餐饮']] as const) {
        if (width > 600) await selectOptionContaining(page, label, name)
        else {
          await sheet.getByRole('combobox', { name: label }).click()
          await page.getByRole('dialog', { name: '选择' + label }).locator('.ledger-option-picker-option').filter({ hasText: name }).first().click()
        }
      }
      await sheet.locator('#ledger-transaction-payee').fill('购买手机')
      await option.click()
      await expect(sheet.getByRole('checkbox')).toBeChecked()
      expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath('form.png'), animations: 'disabled' })
      const saved = page.waitForResponse(r => r.url().endsWith('/api/ledger/transactions') && r.request().method() === 'POST')
      await sheet.getByRole('button', { name: '保存', exact: true }).click()
      const record = await (await saved).json()
      id = record.id
      expect(record.excludedFromBudget).toBe(true)
      expect(await budget()).toMatchObject({ spentMinor: initial.spentMinor, remainingMinor: initial.remainingMinor,
        excludedMinor: (initial.excludedMinor ?? 0) + 400000 })
      await page.goto('/')
      await expect(page.locator('.budget-remaining')).toHaveText(formatLedgerMoney(initial.remainingMinor!, initial.currency))
      const excludedOverview = await (await request.get(api + '/current/overview')).json() as LedgerBudgetExpenseOverview
      expect(excludedOverview.categories).toEqual(initialOverview.categories)
      await page.getByRole('button', { name: '周期支出明细' }).click()
      const expenses = page.getByRole('dialog', { name: '周期支出明细' })
      await expect(expenses.getByTestId('budget-expense-detail-total')).toHaveText(formatLedgerMoney(initial.spentMinor, initial.currency))
      await expect(expenses.getByRole('link', { name: /购买手机/ })).toHaveCount(0)
      await page.goto('/ledger/budget')
      const modal = page.getByRole('dialog', { name: '预算设置' })
      await expect(modal).toContainText('实际总支出')
      await expect(modal.locator('.budget-values dt').nth(1)).toHaveText('已支出')
      await expect(modal.locator('.cycle-nav')).toContainText(initial.nextStart!.replaceAll('-', '.'))
      await page.screenshot({ path: info.outputPath('budget.png'), animations: 'disabled' })
      await modal.getByRole('link', { name: /排除支出/ }).click()
      await expect(page).toHaveURL(/type=budget-excluded/)
      await page.reload()
      const row = page.getByTestId('ledger-transaction-row-' + id)
      await expect(row).toContainText('购买手机')
      await row.click()
      const detail = page.getByTestId('ledger-transaction-detail-sheet')
      await expect(detail).toContainText('已排除预算')
      await detail.getByRole('button', { name: '编辑交易' }).click()
      await detail.getByText('排除预算', { exact: true }).click()
      await detail.getByRole('button', { name: '保存', exact: true }).click()
      await expect(detail.getByRole('button', { name: '编辑交易' })).toBeVisible()
      await expect(detail).not.toContainText('已排除预算')
      const after = await budget()
      expect(after.spentMinor).toBe(initial.spentMinor + 400000)
      await page.goto('/')
      await expect(page.locator('.budget-remaining')).toHaveText(formatLedgerMoney(after.remainingMinor!, after.currency))
      await page.getByRole('button', { name: '周期支出明细' }).click()
      const restoredExpenses = page.getByRole('dialog', { name: '周期支出明细' })
      await expect(restoredExpenses.getByTestId('budget-expense-detail-total')).toHaveText(formatLedgerMoney(after.spentMinor, after.currency))
      await expect(restoredExpenses.getByRole('link', { name: /购买手机/ })).toBeVisible()
    } finally {
      if (id) {
        const url = '/api/ledger/transactions/' + id
        const current = await (await request.get(url)).json()
        expect((await request.delete(url, { data: { expectedVersion: current.version } })).ok()).toBe(true)
      }
      await setBudget(original.currentDefaultMinor)
    }
  })
}

for (const [width, height, theme] of [[1440, 900, 'light'], [430, 932, 'dark']] as const) {
  test('repayment interest budget exclusion preserves actual spending at ' + width, async ({ page, request }, info) => {
    await ensureLedgerDashboardFixtures(request)
    const { currency } = await ensurePeriodNavigationFixtures(request)
    const suffix = crypto.randomUUID().slice(0, 6)
    const account = async (name: string, type: 'bank' | 'loan', nature: 'asset' | 'liability') => {
      const response = await request.post('/api/ledger/accounts', {
        data: { name: name + suffix, type, nature, currency, openingDate: '2026-01-01', openingBalanceMinor: 500000, note: '' },
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      })
      expect(response.status(), await response.text()).toBe(201)
      return await response.json() as { id: string; name: string }
    }
    const from = await account('利息排除工资卡-', 'bank', 'asset')
    const to = await account('利息排除贷款-', 'loan', 'liability')
    const api = '/api/ledger/budgets'
    const original = await (await request.get(api)).json() as LedgerBudget
    const setBudget = async (amountMinor: number | null) => {
      const response = await request.put(api, { data: { kind: 'default', amountMinor } })
      expect(response.ok()).toBe(true)
      return await response.json() as LedgerBudget
    }
    const initial = await setBudget(300000)
    let id = ''
    try {
      await page.setViewportSize({ width, height })
      await page.addInitScript(() => localStorage.setItem('nuvyn.theme', 'system'))
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/ledger')
      await page.getByTestId('ledger-record-button').click()
      const sheet = page.getByTestId('ledger-transaction-sheet')
      await sheet.locator('[data-ledger-tab="transfer"]').click()
      await selectOptionContaining(page, '转账类型', '还款')
      await selectOptionContaining(page, '转出账户', from.name)
      await selectOptionContaining(page, '转入账户', to.name)
      const option = sheet.getByRole('checkbox')
      await expect(option).toBeDisabled()
      await sheet.locator('#ledger-transaction-amount').fill('100')
      await sheet.locator('#ledger-transaction-fee-amount').fill('-1')
      await expect(option).toBeDisabled()
      await sheet.locator('#ledger-transaction-fee-amount').fill('20')
      await expect(option).toBeEnabled()
      await expect(option).not.toBeChecked()
      await sheet.getByText('利息排除预算', { exact: true }).click()
      await expect(option).toBeChecked()
      await sheet.locator('#ledger-transaction-payee').fill('利息排除-' + suffix)
      const alignment = await sheet.evaluate(el => {
        const note = el.querySelector('.note-field .n-form-item-label__text')!
        const payee = el.querySelector('input[name=payee]')!.closest('.ledger-form-field')!.querySelector('.n-form-item-label__text')!
        const offset = (child: Element, parent: Element) => {
          const range = document.createRange()
          range.selectNodeContents(child)
          return range.getBoundingClientRect().y - parent.getBoundingClientRect().y
        }
        return offset(note.firstElementChild!, note) - offset(payee, payee)
      })
      expect(Math.abs(alignment)).toBeLessThanOrEqual(0.1)
      await page.screenshot({ path: info.outputPath('repayment-form.png'), animations: 'disabled' })
      const saved = page.waitForResponse(r => r.url().endsWith('/api/ledger/transactions') && r.request().method() === 'POST')
      await sheet.getByRole('button', { name: '保存', exact: true }).click()
      const record = await (await saved).json()
      id = record.id
      expect(record).toMatchObject({ interestExcludedFromBudget: true, amountMinor: 10000 })
      const before = await getAccounts(request)
      expect(await (await request.get(api)).json()).toMatchObject({ spentMinor: initial.spentMinor,
        excludedMinor: (initial.excludedMinor ?? 0) + 2000, actualExpenseMinor: (initial.actualExpenseMinor ?? initial.spentMinor) + 2000 })
      await expect(sheet).toHaveCount(0)
      const query = new URLSearchParams({ type: 'budget-excluded', from: initial.cycle.start,
        to: initial.cycle.end, search: '利息排除-' + suffix })
      await page.goto('/ledger/transactions?' + query)
      const row = page.getByTestId('ledger-transaction-row-' + id)
      await expect(row).toContainText('利息排除-' + suffix)
      await row.click()
      const detail = page.getByTestId('ledger-transaction-detail-sheet')
      await expect(detail).toContainText('利息已排除预算')
      await detail.getByRole('button', { name: '编辑交易' }).click()
      await expect(detail.getByRole('checkbox')).toBeChecked()
      await detail.getByText('利息排除预算', { exact: true }).click()
      await detail.getByRole('button', { name: '保存', exact: true }).click()
      await expect(detail.getByRole('button', { name: '编辑交易' })).toBeVisible()
      await expect(detail).not.toContainText('利息已排除预算')
      expect(await (await request.get(api)).json()).toMatchObject({ spentMinor: initial.spentMinor + 2000 })
      expect(await getAccounts(request)).toEqual(before)
    } finally {
      if (id) {
        const url = '/api/ledger/transactions/' + id
        const current = await (await request.get(url)).json()
        expect((await request.delete(url, { data: { expectedVersion: current.version } })).ok()).toBe(true)
      }
      await setBudget(original.currentDefaultMinor)
    }
  })
}

for (const [width, height, theme] of [
  [1920, 908, 'light'],
  [1024, 800, 'light'],
  [430, 932, 'dark'],
] as const) {
  test('budget history link keeps four standard toolbar filters at ' + width, async ({ page, request }, info) => {
    await ensureLedgerDashboardFixtures(request)
    const account = (await getAccounts(request)).find(row => row.archivedAt === null)!
    const categoriesResponse = await request.get('/api/ledger/categories?kind=expense&includeArchived=true')
    expect(categoriesResponse.ok()).toBe(true)
    const category = (await categoriesResponse.json() as Array<{ id: string; archivedAt: number | null }>).find(row => row.archivedAt === null)!
    const occurredAt = Date.now()
    const created = await request.post('/api/ledger/transactions', {
      data: {
        type: 'expense', accountId: account.id, categoryId: category.id,
        amountMinor: 739900, occurredAt, payee: '预算布局验收', note: '', excludedFromBudget: true,
      },
      headers: { 'Idempotency-Key': `budget-layout-${width}-${occurredAt}` },
    })
    expect(created.status(), await created.text()).toBe(201)
    const record = await created.json() as { id: string; version: number }
    try {
      const budget = await (await request.get('/api/ledger/budgets')).json() as LedgerBudget
      await page.setViewportSize({ width, height })
      await page.addInitScript(() => localStorage.setItem('nuvyn.theme', 'system'))
      await page.emulateMedia({ colorScheme: theme })
      const query = new URLSearchParams({ type: 'budget-excluded', from: budget.cycle.start, to: budget.cycle.end })
      const historyResponse = page.waitForResponse(response => {
        const url = new URL(response.url())
        return response.request().method() === 'GET' && url.pathname === '/api/ledger/transactions'
          && url.searchParams.get('type') === 'budget-excluded' && response.ok()
      })
      await page.goto('/ledger/transactions?' + query)
      await historyResponse
      const switcher = page.getByTestId('ledger-filter-type-switch')
      await expect(switcher.getByRole('tab')).toHaveText(['全部', '收入', '支出', '转账'])
      await expect(switcher.locator('[aria-selected="true"]')).toHaveCount(0)
      await expect(page.locator('.ledger-history-summary')).toBeVisible()
      const row = page.getByTestId('ledger-transaction-row-' + record.id)
      await expect(row).toContainText('预算布局验收')
      const toolbar = await page.locator('.ledger-history-tools').boundingBox()
      const recordBounds = await row.boundingBox()
      expect(recordBounds!.y).toBeGreaterThanOrEqual(toolbar!.y + toolbar!.height - 1)

      const layout = await switcher.evaluate(el => {
        const outer = el.getBoundingClientRect()
        const toolbar = el.closest('.ledger-history-tools')!.getBoundingClientRect()
        const tabs = [...el.querySelectorAll('[role="tab"]')].map(tab => tab.getBoundingClientRect())
        const controls = [...el.closest('.ledger-history-tools')!.children].map(control => control.getBoundingClientRect())
        return {
          columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
          clipped: tabs.some(tab => tab.top < outer.top - 1 || tab.bottom > outer.bottom + 1 ||
            tab.left < outer.left - 1 || tab.right > outer.right + 1 || tab.bottom > toolbar.bottom + 1),
          overlap: controls.some((a, index) => controls.slice(index + 1).some(b =>
            a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1)),
        }
      })
      expect(layout).toEqual({ columns: 4, clipped: false, overlap: false })
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath('budget-history.png'), animations: 'disabled' })
      await switcher.getByRole('tab', { name: '支出', exact: true }).click()
      await expect(switcher.getByRole('tab', { name: '支出', exact: true })).toHaveAttribute('aria-selected', 'true')
    } finally {
      const deleted = await request.delete('/api/ledger/transactions/' + record.id, { data: { expectedVersion: record.version } })
      expect(deleted.ok(), await deleted.text()).toBe(true)
    }
  })
}
