import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures } from './helpers/ledger-live'

for (const viewport of [{ width: 1440, height: 900 }, { width: 370, height: 760 }]) {
  test(`Ledger import and export opens from Settings at ${viewport.width}px`, async ({ page, request }, testInfo) => {
    await ensureLedgerDashboardFixtures(request)
    await page.setViewportSize(viewport)
    await page.goto('/ledger')
    await page.getByTestId('account-button').click()
    const menu = page.getByTestId('account-menu')
    await expect(menu.getByRole('menuitem', { name: /导入导出|Import \/ Export/ })).toHaveCount(0)
    await page.getByTestId('account-settings').click()
    const settings = page.locator('.settings-modal')
    await expect(settings).toBeVisible()
    const category = settings.locator('.settings-category-select')
    if (await category.isVisible()) await category.selectOption('ledger')
    else await settings.getByRole('button', { name: '账本', exact: true }).click()
    await settings.getByRole('button', { name: /^(导入导出|Import \/ Export)$/ }).click()
    await expect(settings).toBeVisible()
    await expect(page).toHaveURL(/\/ledger$/)
    const workspace = settings.getByTestId('ledger-import-workspace')
    await expect(workspace).toBeVisible()
    await expect(workspace.getByTestId('ledger-import-export')).toBeEnabled()
    await expect(workspace.getByTestId('ledger-import-file')).toBeEnabled()
    await expect(settings.getByRole('button', { name: /^(导入导出|Import \/ Export)$/ })).toHaveAttribute('aria-current', 'page')
    await settings.screenshot({ path: testInfo.outputPath('settings-exchange.png'), animations: 'disabled' })
    // The development fixture has no enrolled storage identity. Real export
    // and verified Apply are covered by the paired production-instance suite.
    const exportResponse = page.waitForResponse(response => response.url().endsWith('/api/ledger/exchange-export'))
    await workspace.getByTestId('ledger-import-export').click()
    const response = await exportResponse
    expect(response.status()).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'ledger-validation-failed' })
    await expect(workspace.getByTestId('ledger-import-error')).toBeVisible()
    await settings.getByRole('button', { name: /^(预算|Budget)$/ }).click()
    await expect(workspace).toHaveCount(0)
    await expect(settings.locator('.budget-manager')).toBeVisible()
    await expect(settings).toBeVisible()
    await expect(page).toHaveURL(/\/ledger$/)
    if (viewport.width === 1440) {
      await page.goto('/ledger/import')
      await expect(page).toHaveURL(/\/ledger$/)
      await expect(settings).toBeVisible()
      await expect(workspace).toBeVisible()
      await expect(page.getByTestId('ledger-import-workspace')).toHaveCount(1)
    }
  })
}
