import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures } from './helpers/ledger-live'

for (const viewport of [{ width: 1440, height: 900 }, { width: 370, height: 760 }]) {
  test(`Ledger import and export opens from Settings at ${viewport.width}px`, async ({ page, request }) => {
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
    await expect(settings).toBeHidden()
    await expect(page).toHaveURL(/\/ledger\/import$/)
    const workspace = page.getByTestId('ledger-import-workspace')
    await expect(workspace).toBeVisible()
    await expect(workspace.getByTestId('ledger-import-export')).toBeEnabled()
    await expect(workspace.getByTestId('ledger-import-file')).toBeEnabled()
  })
}
