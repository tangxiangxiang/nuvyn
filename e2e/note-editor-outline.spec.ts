import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, openDoc } from './helpers/edit-program'
import { selectCompactNoteAction } from './helpers/workspace-navigation'

const rail = (page: Page) => page.locator('.toc-panel')
const links = (page: Page) => rail(page).locator('.toc-panel-link')
const host = (page: Page) => page.locator('.monaco-host')
const cursorLine = (page: Page) => host(page).evaluate(el =>
  (el as any).__vueParentComponent.setupState.editor.getPosition().lineNumber as number)

for (const theme of ['light', 'dark'] as const) {
  test.describe(`Note editor outline · ${theme}`, () => {
    test.use({ locale: 'en-US', viewport: { width: 1440, height: 850 }, colorScheme: theme })

    test('jumps to live Markdown headings and preserves the Reader outline', async ({ page, request }, testInfo) => {
      const suffix = randomUUID().slice(0, 8)
      const first = 'inbox/outline-' + suffix
      const other = 'inbox/outline-other-' + suffix
      const raw = ['# Main', '## **First**', '### Repeat', 'Text', '### Repeat',
        '#### Four', '##### Five', '###### Six', '# Extra title', '', '```md', '## Inside a fence', '```'].join('\n')
      await createDoc(request, first, raw, [])
      await createDoc(request, other, '## Other note', [])
      await page.addInitScript(({ theme, width }) => {
        localStorage.setItem('nuvyn.theme', theme)
        localStorage.setItem('nuvyn.vault.layout', JSON.stringify({ activePanel: 'files', rightRailWidth: width }))
      }, { theme, width: theme === 'dark' ? 280 : 498 })
      const writes: string[] = []
      await page.route('**/api/posts/**', async route => {
        if (route.request().method() === 'PUT') writes.push(route.request().url())
        await route.continue()
      })
      try {
        await page.goto('/vault/' + first)
        await expect(host(page)).toBeVisible()
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(links(page)).toHaveText(['First', 'Repeat', 'Repeat', 'Four'])
        const repeats = rail(page).getByRole('link', { name: 'Repeat', exact: true })
        await repeats.nth(1).click()
        await expect.poll(() => cursorLine(page)).toBe(5)
        await expect(repeats.nth(1)).toHaveAttribute('aria-current', 'location')
        await repeats.nth(0).click()
        await expect.poll(() => cursorLine(page)).toBe(3)
        await page.keyboard.press('ArrowDown')
        await expect(repeats.nth(0)).toHaveAttribute('aria-current', 'location')
        await page.keyboard.press('ArrowDown')
        await expect(repeats.nth(1)).toHaveAttribute('aria-current', 'location')
        expect(writes).toEqual([])
        await rail(page).screenshot({ path: testInfo.outputPath('editor-outline.png') })

        await page.keyboard.press('Control+Home')
        await page.keyboard.insertText('# New title\n\n')
        await expect.poll(() => cursorLine(page)).toBe(3)
        await expect(links(page)).toHaveText(['First', 'Repeat', 'Repeat', 'Four'])
        await expect(rail(page).getByRole('link', { name: 'New title' })).toHaveCount(0)
        await page.keyboard.press('Control+Home')
        await page.keyboard.press('Shift+ArrowDown')
        await page.keyboard.press('Shift+ArrowDown')
        await page.keyboard.press('Backspace')
        await expect(links(page).first()).toHaveText('First')
        await page.keyboard.press('Control+End')
        await page.keyboard.insertText('\n\n## Live draft')
        await expect(links(page).last()).toHaveText('Live draft')
        await page.keyboard.press('Control+z')
        await expect(rail(page).getByRole('link', { name: 'Live draft' })).toHaveCount(0)
        await page.keyboard.press('Control+y')
        await expect(links(page).last()).toHaveText('Live draft')
        await links(page).last().click()
        await page.keyboard.press('Shift+End')
        await page.keyboard.insertText('## Revised draft')
        await expect(links(page).last()).toHaveText('Revised draft')

        await openDoc(page, other)
        await expect(links(page)).toHaveText(['Other note'])
        await page.locator(`[data-tab-id="${first}"]`).click()
        await expect(links(page).last()).toHaveText('Revised draft')
        const firstHeading = rail(page).getByRole('link', { name: 'First', exact: true })
        await firstHeading.click()
        await page.keyboard.press('Control+e')
        await expect(page.locator('.reading-pane .article')).toBeVisible()
        await expect(links(page)).toHaveText(['First', 'Repeat', 'Repeat', 'Four', 'Revised draft'])
        await firstHeading.click()
        await expect(firstHeading).toHaveAttribute('aria-current', 'location')
        await page.locator('.vault').press('Control+e')
        await expect(links(page)).toHaveText(['First', 'Repeat', 'Repeat', 'Four', 'Revised draft'])
      } finally {
        await request.delete('/api/posts/' + first)
        await request.delete('/api/posts/' + other)
      }
    })
  })
}

test('preserves outline scroll across reader/editor changes on a long note', async ({ page, request }) => {
  const path = 'inbox/outline-scroll-' + randomUUID().slice(0, 8)
  await page.setViewportSize({ width: 1440, height: 700 })
  await createDoc(request, path, Array.from({ length: 70 }, (_, i) => `## Section ${i + 1}\n\nBody.`).join('\n\n'), [])
  try {
    await page.goto('/vault/' + path)
    await expect(host(page)).toBeVisible()
    await expect(links(page)).toHaveCount(70)
    await rail(page).evaluate(el => { el.scrollTop = 520 })
    const offset = await rail(page).evaluate(el => el.scrollTop)
    expect(offset).toBeGreaterThan(0)
    const toggle = page.getByTestId('view-toggle')
    await toggle.click()
    await expect(page.locator('.reading-pane .article')).toBeVisible()
    await expect(links(page)).toHaveCount(70)
    await expect.poll(() => rail(page).evaluate(el => el.scrollTop)).toBe(offset)
    await toggle.click()
    await expect(host(page)).toBeVisible()
    await expect(links(page)).toHaveCount(70)
    await expect.poll(() => rail(page).evaluate(el => el.scrollTop)).toBe(offset)
  } finally {
    await request.delete('/api/posts/' + path)
  }
})

test.describe('touch editor outline', () => {
  test.use({ hasTouch: true, viewport: { width: 820, height: 1050 } })

  test('jumps from the tablet drawer without focusing the keyboard input', async ({ page, request }) => {
    const path = 'inbox/outline-tablet-' + randomUUID().slice(0, 8)
    await createDoc(request, path, '# Main\n\nBody.\n\n## Target', [])
    try {
      await page.goto('/vault/' + path)
      const toggle = page.getByTestId('view-toggle')
      await expect(toggle).toBeVisible()
      if (/edit|编辑/i.test(await toggle.getAttribute('aria-label') ?? '')) await toggle.tap()
      await expect(host(page)).toBeVisible()
      await selectCompactNoteAction(page, 'right-panel')
      await expect(links(page)).toHaveText(['Target'])
      await links(page).last().tap()
      await expect(rail(page)).toBeHidden()
      await expect.poll(() => cursorLine(page)).toBe(5)
      expect(await host(page).evaluate(el => (el as any).__vueParentComponent.setupState.editor.hasTextFocus())).toBe(false)
    } finally {
      await request.delete('/api/posts/' + path)
    }
  })
})

test('hidden headings track a visible parent only within the same H1 section', async ({ page, request }) => {
  const path = 'inbox/outline-boundaries-' + randomUUID().slice(0, 8)
  const filler = Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n')
  const raw = ['# Title', '###### Before any visible heading', filler, '## Parent', filler, '##### Child',
    filler, '###### Grandchild', filler, '# Another title', '###### Without a visible parent', filler,
    '### New section', filler].join('\n\n')
  const active = () => rail(page).locator('.toc-panel-link[aria-current="location"]')
  await createDoc(request, path, raw, [])
  try {
    await page.goto('/vault/' + path)
    await expect(host(page)).toBeVisible()
    await expect(links(page)).toHaveText(['Parent', 'New section'])
    const moveCursor = async (label: string) => {
      const index = raw.split('\n').findIndex(line => line.replace(/^#+ /, '') === label)
      expect(index).toBeGreaterThanOrEqual(0)
      await host(page).evaluate((el, line) => {
        const editor = (el as any).__vueParentComponent.setupState.editor
        editor.setPosition({ lineNumber: line, column: 1 })
        editor.revealLineInCenter(line)
      }, index + 1)
    }
    await moveCursor('Before any visible heading')
    await expect(active()).toHaveCount(0)
    await moveCursor('Child')
    await expect(active()).toHaveText('Parent')
    await moveCursor('Grandchild')
    await expect(active()).toHaveText('Parent')
    await moveCursor('Without a visible parent')
    await expect(active()).toHaveCount(0)

    await page.getByTestId('view-toggle').click()
    await expect(page.locator('.reading-pane .article')).toBeVisible()
    await expect(links(page)).toHaveText(['Parent', 'New section'])
    const scrollToHeading = async (id: string) => {
      const target = page.locator(`.reading-pane .article #${id}`)
      await expect(target).toBeVisible()
      await target.evaluate(heading => {
        const pane = heading.closest('.reading-pane')!
        pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - 8
      })
    }
    await scrollToHeading('grandchild')
    await expect(active()).toHaveText('Parent')
    await scrollToHeading('without-a-visible-parent')
    await expect(active()).toHaveCount(0)
    await scrollToHeading('new-section')
    await expect(active()).toHaveText('New section')
  } finally {
    await request.delete('/api/posts/' + path)
  }
})
