import { expect, test } from './fixtures/auth'

for (const config of [
  { locale: 'en-US', mac: false, width: 1280, colorScheme: 'light' },
  { locale: 'zh-CN', mac: true, width: 320, colorScheme: 'dark' },
] as const) {
  test.describe(`${config.locale} · ${config.width}px`, () => {
    test.use({ locale: config.locale, viewport: { width: config.width, height: 820 }, colorScheme: config.colorScheme })

    test('Settings shows localized platform-aware shortcuts without changing existing bindings', async ({ page }) => {
      if (config.mac) {
        await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', {
          configurable: true, value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/149.0 Safari/537.36',
        }))
      }
      const zh = config.locale === 'zh-CN'
      await page.goto('/note')
      await page.getByTestId('account-button').click()
      await page.getByTestId('account-settings').click()
      const settings = page.locator('.settings-modal')
      const section = settings.locator('.settings-shortcuts')
      const categoryList = settings.locator('.settings-category-list')
      const categorySelect = settings.locator('.settings-category-select')
      const label = zh ? '快捷键' : 'Shortcuts'
      const navigate = async (value: string, text: string) => {
        if (config.width === 320) {
          await categorySelect.focus()
          await categorySelect.selectOption(value)
          await expect(categorySelect).toHaveValue(value)
          await expect(categorySelect).toBeFocused()
        } else {
          const button = categoryList.getByRole('button', { name: text, exact: true })
          await button.click()
          await expect(button).toHaveAttribute('aria-current', 'true')
          await expect(button).toBeFocused()
        }
      }

      const entries = config.width === 320
        ? await categorySelect.locator('option').allTextContents()
        : await categoryList.getByRole('button').allTextContents()
      const appearance = zh ? '外观' : 'Appearance'
      const shortcutsIndex = entries.findIndex(text => text.trim() === label)
      expect(shortcutsIndex).toBeGreaterThan(0)
      expect(entries[shortcutsIndex - 1]!.trim()).toBe(appearance)
      expect(entries[shortcutsIndex + 1]!.trim()).toBe('AI')
      await navigate('shortcuts', label)
      await expect(section.getByRole('heading', { name: label })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-theme', config.colorScheme)
      await expect(section.getByRole('heading', { level: 4 })).toHaveText([zh ? '全局' : 'Global', 'Note', 'Diary', 'Ledger', 'Board'])

      const search = section.locator('[data-shortcut-id="search"]')
      const goBack = section.locator('[data-shortcut-id="go-back"]')
      const diary = section.locator('[data-shortcut-id="diary-export"]')
      const tab = section.locator('[data-shortcut-id="next-tab"]')
      await expect(search.getByText(zh ? '打开全局搜索' : 'Open global search')).toBeVisible()
      await expect(search.locator('kbd')).toHaveText([config.mac ? '⌘' : 'Ctrl', 'P'])
      await expect(goBack.getByText(zh ? '返回上一页' : 'Go Back', { exact: true })).toBeVisible()
      await expect(goBack.locator('kbd')).toHaveText(['G', 'B'])
      await expect(goBack).toContainText(zh ? '700 毫秒' : '700 ms')
      await expect(goBack).toContainText(zh ? '然后' : 'then')
      await expect(diary).toContainText(zh ? '悬停' : 'hover')
      await expect(tab).toContainText(zh ? '拦截' : 'intercept')
      await expect(section.locator('[data-shortcut-id="tree-move"]')).toHaveCount(config.mac ? 0 : 1)

      const platform = section.getByRole('button', { name: config.mac ? 'Windows / Linux' : 'macOS', exact: true })
      await platform.click()
      await expect(platform).toHaveAttribute('aria-pressed', 'true')
      await expect(search.locator('kbd')).toHaveText([config.mac ? 'Ctrl' : '⌘', 'P'])
      await expect(section.locator('[data-shortcut-id="tree-move"]')).toHaveCount(config.mac ? 1 : 0)
      expect(await settings.locator('.settings-detail').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)

      await navigate('appearance', appearance)
      await navigate('shortcuts', label)
      await expect(search.locator('kbd')).toHaveText([config.mac ? '⌘' : 'Ctrl', 'P'])
      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
      await page.keyboard.press('ControlOrMeta+p')
      await expect(page.locator('.palette')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('.palette')).toBeHidden()
    })
  })
}
