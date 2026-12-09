import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen, selectCompactNoteAction, selectWorkspace } from './helpers/workspace-navigation'

const layoutButton = (page: Page) => page.getByTestId('note-layout')
const leftPanel = (page: Page) => page.locator('.file-tree')
const rightPanel = (page: Page) => page.locator('.right-rail')
const option = (page: Page, side: 'left' | 'right') => page.locator(`[data-note-layout-side="${side}"]`)

for (const theme of ['light', 'dark'] as const) {
  test.describe(`desktop Note Layout · ${theme}`, () => {
    test.use({ locale: 'en-US', viewport: { width: 1280, height: 850 }, colorScheme: theme })

    test('keeps six buttons and restores each actual layout without resizing the sidebars', async ({ page, request }, testInfo) => {
      const path = 'inbox/layout-sample'
      await createDoc(request, path, '# Layout sample\n\nA short Note for visual review.', [])
      await page.addInitScript(theme => localStorage.setItem('nuvyn.theme', theme), theme)
      try {
        await gotoVaultReady(page)
        await openDoc(page, path)
        const header = page.locator('header.navbar')
        const trigger = layoutButton(page)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(header.locator('.nav-actions button')).toHaveCount(6)
        await expect(header.locator('.nav-actions button').nth(4)).toHaveAttribute('data-testid', 'note-layout')
        const before = [await leftPanel(page).boundingBox(), await rightPanel(page).boundingBox()].map(box => box?.width)
        expect(before.every(width => width && width > 0)).toBe(true)
        const change = async (side: 'left' | 'right', checked: boolean) => {
          await trigger.click({ button: 'right' })
          await expect(option(page, side)).toHaveAttribute('aria-checked', String(checked))
          await option(page, side).click()
          await expect(trigger).toBeFocused()
        }
        const check = async (state: string, left: boolean, right: boolean, capture = false) => {
          await expect(trigger).toHaveAttribute('data-layout', state)
          await expect(trigger.locator('[data-side="left"]')).toHaveCount(Number(left))
          await expect(trigger.locator('[data-side="right"]')).toHaveCount(Number(right))
          await expect(trigger.locator('svg')).toHaveCSS('width', '18px')
          await expect(trigger).toHaveCSS('width', '28px')
          await expect(leftPanel(page)).toHaveCount(Number(left))
          if (right) await expect(rightPanel(page)).toBeVisible()
          else await expect(rightPanel(page)).toBeHidden()
          if (capture) await header.screenshot({ path: testInfo.outputPath(`${theme}-${state}.png`), animations: 'disabled' })
        }
        await check('full', true, true, true)
        await trigger.click()
        await check('focus', false, false, true)
        await trigger.click()
        await check('full', true, true)
        await change('right', true)
        await check('left', true, false, true)
        await trigger.dblclick()
        await check('left', true, false)
        await trigger.click()
        await check('focus', false, false)
        await trigger.click()
        await check('left', true, false)
        await change('left', true)
        await change('right', false)
        await check('right', false, true, true)
        await trigger.click()
        await check('focus', false, false)
        await trigger.click()
        await check('right', false, true)

        await trigger.press('Shift+F10')
        const menu = page.locator('.note-layout-menu')
        await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(2)
        await expect(option(page, 'left')).toHaveAttribute('aria-checked', 'false')
        await expect(option(page, 'right')).toHaveAttribute('aria-checked', 'true')
        await page.screenshot({ path: testInfo.outputPath(`${theme}-layout-menu.png`), animations: 'disabled' })
        await page.keyboard.press('Escape')
        await expect(menu).toBeHidden()
        await expect(trigger).toBeFocused()
        await trigger.press('ArrowDown')
        await expect(option(page, 'left')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(option(page, 'right')).toBeFocused()
        await page.keyboard.press('ArrowUp')
        await page.keyboard.press('Enter')
        await check('full', true, true)
        expect([await leftPanel(page).boundingBox(), await rightPanel(page).boundingBox()].map(box => box?.width)).toEqual(before)

        // The existing sidebar shortcut applies against the very same state.
        await change('left', true)
        await page.locator('.vault').focus()
        await page.keyboard.press('Control+b')
        await check('full', true, true)
        await change('right', true)
        await trigger.click()
        await check('focus', false, false)
        await page.locator('.vault').focus()
        await page.keyboard.press('Control+k')
        await page.keyboard.press('z')
        await expect(page.locator('.vault')).toHaveClass(/is-zen-mode/)
        await page.keyboard.press('Escape')
        await check('focus', false, false)
        await trigger.click()
        await check('left', true, false)
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('nuvyn.vault.layout') ?? '{}')))
          .toMatchObject({ leftSidebarCollapsed: false, rightRailCollapsed: true })
      } finally {
        await request.delete('/api/posts/' + path)
      }
    })
  })
}

test('empty Note restores the allowed default after Workspace changes; Ledger and Board gain no Layout button', async ({ page }) => {
  await gotoVaultReady(page)
  const trigger = layoutButton(page)
  await expect(page.locator('.note-reader-speech-menu')).toHaveCount(0)
  await expect(trigger).toHaveAttribute('data-layout', 'full')
  await trigger.click({ button: 'right' })
  await option(page, 'right').click()
  await trigger.click()
  await expect(trigger).toHaveAttribute('data-layout', 'focus')
  await selectWorkspace(page, 'board')
  await expect(trigger).toHaveCount(0)
  await selectWorkspace(page, 'ledger')
  await expect(trigger).toHaveCount(0)
  await selectWorkspace(page, 'note')
  await expect(trigger).toHaveAttribute('data-layout', 'focus')
  await trigger.click()
  await expect(trigger).toHaveAttribute('data-layout', 'full')
})

test.describe('touch viewport', () => {
  test.use({ locale: 'en-US', viewport: { width: 820, height: 850 }, hasTouch: true })
  test('keeps compact sidebars mutually exclusive and keeps full reading available', async ({ page, request }) => {
    const path = 'inbox/layout-tablet-note'
    await createDoc(request, path, '# Tablet note\n\nRead me.', [])
    try {
      await gotoVaultReady(page)
      await ensureVaultLeftDrawerOpen(page)
      if (!await page.locator(`[data-tree-key="file:${path}"]`).isVisible()) {
        await page.locator('[data-tree-key="folder:inbox"] > .row-line').tap()
      }
      await page.locator(`[data-tree-key="file:${path}"] > .row-line`).tap()
      await expect(layoutButton(page)).toHaveCount(0)
      const compact = page.getByTestId('compact-note-actions')
      await compact.tap()
      await expect(page.locator('.n-dropdown-option').filter({ hasText: /Read note aloud|朗读全文/ })).toBeVisible()
      await page.keyboard.press('Escape')
      await ensureVaultLeftDrawerOpen(page)
      await expect(leftPanel(page)).toBeVisible()
      await page.keyboard.press('Escape')
      await selectCompactNoteAction(page, 'right-panel')
      await expect(page.locator('.right-rail')).toBeVisible()
      await expect(leftPanel(page)).toHaveCount(0)
    } finally {
      await request.delete('/api/posts/' + path)
    }
  })
})
