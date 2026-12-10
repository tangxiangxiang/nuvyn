import { expect, type Locator } from '@playwright/test'

export async function openAttachmentSettings(settings: Locator): Promise<void> {
  await expect(settings).toBeVisible()
  const category = settings.getByRole('combobox', { name: /^(设置分类|Settings categories)$/ })
  if (await category.isVisible()) {
    await category.selectOption('attachments')
    await expect(category).toHaveValue('attachments')
  } else {
    const entry = settings.getByRole('button', { name: /^(附件管理|Attachments)$/ })
    await entry.click()
    await expect(entry).toHaveAttribute('aria-current', 'true')
  }
  await expect(settings.locator('#attachment-manager-title')).toBeVisible()
}
