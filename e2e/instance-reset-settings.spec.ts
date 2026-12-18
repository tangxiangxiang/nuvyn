import { expect, test } from './fixtures/auth'
import type { Page } from '@playwright/test'

async function openReset(page: Page, mobile: boolean) {
  await page.goto(mobile ? '/ledger' : '/vault')
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await expect(settings).toBeVisible()
  if (mobile) {
    const categories = settings.getByRole('combobox', { name: /设置分类|Settings categories/ })
    await expect(categories).toBeVisible()
    await categories.selectOption('maintenance')
  } else {
    await settings.locator('.settings-nav').getByRole('button', { name: /^(数据与维护|Data & maintenance)$/i }).click()
  }
  await settings.getByRole('button', { name: /^(实例重置|Instance Reset)$/ }).click()
  return settings
}

test('Settings explains when the mounted storage cannot reset', async ({ page }) => {
  await page.route('**/api/migration/reset', route => route.fulfill({ json: { available: false, code: 'reset-unsupported-storage' } }))
  const settings = await openReset(page, false)
  await expect(settings.getByRole('button', { name: /^(重置实例|Reset instance)$/ })).toBeDisabled()
  await expect(settings.getByText(/当前部署不支持安全的在线重置|This deployment does not support safe online reset/)).toBeVisible()
})

for (const mobile of [false, true]) {
  test.describe(mobile ? 'phone settings' : 'desktop settings', () => {
    if (mobile) test.use({ hasTouch: true, isMobile: true, viewport: { width: 430, height: 860 }, colorScheme: 'dark' })
    test('requires the current password and exact approval without a backup upload', async ({ page }) => {
      const id = '12345678-1234-4123-8123-123456789012'
      let preparations = 0
      let activations = 0
      await page.route('**/api/migration/reset', async route => {
        const request = route.request()
        if (request.method() === 'GET') return route.fulfill({ json: { available: true, mode: 'in-place' } })
        if (request.method() === 'POST') {
          preparations++
          expect(request.postDataJSON()).toEqual({ ownerPassword: 'synthetic-owner-password', confirmation: 'RESET' })
          return route.fulfill({ status: 201, json: { result: 'reset-prepared', id } })
        }
        expect(request.headers()['x-nuvyn-reset-id']).toBe(id)
        if (request.headers()['x-nuvyn-reset-cancel'] === '1') return route.fulfill({ status: 204 })
        activations++
        return route.fulfill({ status: 409, json: { code: 'reset-storage-unrecognized-entry', blocked: {
          count: 2, paths: [{ store: 'vault', path: 'archive/project/assets/unknown.svg' },
            { store: 'data', path: 'C:\\private\\not-for-display' }],
        } } })
      })
      const settings = await openReset(page, mobile)
      await settings.getByRole('button', { name: /^(重置实例|Reset instance)$/ }).click()
      const dialog = page.getByRole('dialog', { name: /^(实例重置|Instance Reset)$/ })
      await expect(dialog.locator('input[type=file]')).toHaveCount(0)
      await expect(dialog.getByRole('checkbox')).toHaveCount(0)
      await expect(dialog.getByText(/永久删除|permanently deletes/i)).toBeVisible()
      await dialog.locator('input[type=password]').fill('synthetic-owner-password')
      const execute = dialog.getByRole('button', { name: /^(重置实例|Reset instance)$/ })
      const typed = dialog.getByRole('textbox', { name: /输入 RESET 确认|Type RESET to confirm/ })
      await typed.fill('reset')
      await expect(execute).toBeDisabled()
      expect(preparations).toBe(0)
      await typed.fill('RESET')
      await expect(execute).toBeEnabled()
      await execute.click()
      await expect(dialog.getByRole('alert')).toHaveText(/未删除任何数据|No data was deleted/)
      const blocked = dialog.locator('details')
      await blocked.locator('summary').click()
      await expect(blocked.locator('code')).toHaveText(['vault/archive/project/assets/unknown.svg'])
      await expect(blocked).toContainText(/2 blocked entries|2 个阻断条目/u)
      expect(preparations).toBe(1)
      expect(activations).toBe(1)
      const box = await dialog.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1)
    })
  })
}
