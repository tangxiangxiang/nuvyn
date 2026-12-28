import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures, getAccounts, selectOptionContaining } from './helpers/ledger-live'
import { formatLedgerMoney } from '../src/features/ledger/money'
import type { LedgerBudget } from '../shared/ledgerBudget'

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
      await page.getByRole('button', { name: '周期支出明细' }).click()
      await page.getByRole('link', { name: /购买手机/ }).first().click()
      await expect(page).toHaveURL(/type=budget-excluded/)
      await expect(page.getByTestId('ledger-transaction-detail-sheet')).toContainText('已排除预算')
      await page.goto('/ledger/budget')
      const modal = page.getByRole('dialog', { name: '预算设置' })
      await expect(modal).toContainText('实际总支出')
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
