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

test('Legacy settings exposes the reason but not an executable reset action', async ({ page }) => {
  const settings = await openReset(page, false)
  await expect(settings.getByRole('button', { name: /^(重置实例|Reset instance)$/ })).toBeDisabled()
  await expect(settings.getByText(/当前部署不支持安全的在线重置|This deployment does not support safe online reset/)).toBeVisible()
})

for (const mobile of [false, true]) {
  test.describe(mobile ? 'phone settings' : 'desktop settings', () => {
    if (mobile) test.use({ hasTouch: true, isMobile: true, viewport: { width: 430, height: 860 }, colorScheme: 'dark' })
    test(`reset confirmation requires the saved file and exact typed approval (${mobile ? '430px dark' : 'desktop'})`, async ({ page }) => {
      // UI-only protocol fixture. The production Docker smoke exercises the
      // real authenticated download, reset, restart, and protected Setup.
      // Exercise the browser download fallback without opening an OS file picker.
      await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }))
      const bytes = Buffer.alloc(192, 1)
      let attempts = 0
      await page.route('**/api/migration/reset', async route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: { available: true } })
        if (route.request().method() === 'POST') return route.fulfill({ status: 200, body: bytes, headers: {
          'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
          'X-Nuvyn-Reset-Id': '12345678-1234-4123-8123-123456789012',
        } })
        if (route.request().method() === 'PUT') {
          attempts++
          expect(route.request().headers()['x-nuvyn-reset-confirmation']).toBe('RESET')
          return route.fulfill({ status: 409, json: { code: 'reset-backup-mismatch' } })
        }
        return route.fulfill({ status: 204 })
      })
      const settings = await openReset(page, mobile)
      await settings.getByRole('button', { name: /^(重置实例|Reset instance)$/ }).click()
      const dialog = page.getByRole('dialog', { name: /^(实例重置|Instance Reset)$/ })
      await expect(dialog).toBeVisible()
      const password = dialog.locator('input[type=password]')
      await password.nth(0).fill('synthetic-owner-password')
      await password.nth(1).fill('synthetic-backup-password')
      await password.nth(2).fill('synthetic-backup-password')
      await dialog.getByRole('checkbox').first().click()
      const download = page.waitForEvent('download')
      await dialog.getByRole('button', { name: /^(下载备份|Download backup)$/ }).click()
      expect((await download).suggestedFilename()).toBe('nuvyn-before-reset.nuvyn')
      await dialog.locator('input[type=file]').setInputFiles({ name: 'before-reset.nuvyn', mimeType: 'application/octet-stream', buffer: bytes })
      await password.first().fill('synthetic-owner-password')
      for (const checkbox of await dialog.getByRole('checkbox').all()) {
        await checkbox.click()
        await expect(checkbox).toHaveAttribute('aria-checked', 'true')
      }
      const execute = dialog.getByRole('button', { name: /^(重置实例|Reset instance)$/ })
      const typed = dialog.getByRole('textbox', { name: /输入 RESET 确认|Type RESET to confirm/ })
      await typed.fill('reset')
      await expect(execute).toBeDisabled()
      expect(attempts).toBe(0)
      await typed.fill('RESET')
      await expect(execute).toBeEnabled()
      await execute.click()
      await expect(dialog.getByRole('alert')).toHaveText(/所选文件与本次备份不匹配|The selected file does not match this backup/)
      expect(attempts).toBe(1)
      const box = await dialog.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1)
    })
  })
}
