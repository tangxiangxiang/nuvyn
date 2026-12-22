import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/auth'
import { createDoc } from './helpers/edit-program'

const modal = (page: Page) => page.locator('.visual-table-dialog')
const popup = (page: Page) => page.locator('.visual-table-cell-popup')
const host = (page: Page) => page.locator('.monaco-host')
const source = (page: Page) => host(page).evaluate(el => (el as any).__vueParentComponent.setupState.editor.getModel().getValue() as string)
async function menu(page: Page, fragment: string) {
  await page.locator('.monaco-editor .view-line').filter({ hasText: fragment }).first().click({ button: 'right', position: { x: 36, y: 8 } })
}
async function open(page: Page) {
  await menu(page, 'Badge sample')
  const action = page.getByRole('menuitem', { name: 'Edit Table Visually' })
  await expect(action).toBeVisible()
  // Monaco enables its menu mouse-up handler 100ms after opening the menu.
  await page.waitForTimeout(120)
  await action.click()
  await expect(modal(page)).toBeVisible()
}

test('edits the active table, previews safe Markdown, and applies a single undoable transaction', async ({ page, request }, testInfo) => {
  const path = 'inbox/visual-table-' + randomUUID().slice(0, 8)
  const raw = [
    '# Intro', '', 'Not a | table', '', '```md', '| Fence example | Value |', '| --- | --- |', '```', '',
    '| Feature | Status | Link |', '| --- | --- | --- |',
    '| Badge sample | :badge[Familiar]{success} | [Docs](./docs.md#intro) |',
    '| Mixed | **bold** and `a\\|b` | ![Image](https://invalid.example/should-not-load.png) |',
    '', 'Keep everything else.',
  ].join('\n')
  const outbound: string[] = []
  await page.route('https://invalid.example/**', route => { outbound.push(route.request().url()); return route.abort() })
  await createDoc(request, path, raw, [])
  await page.goto('/note/' + path)
  await expect(host(page)).toBeVisible()
  try {
    await menu(page, 'Fence example')
    await expect(page.getByText('Edit Table Visually', { exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')

    await open(page)
    const dialog = modal(page)
    await expect(dialog.locator('.nuvyn-badge-success')).toHaveText('Familiar')
    await expect(dialog.locator('code')).toHaveText('a|b')
    await expect(dialog.locator('a')).not.toHaveAttribute('href')
    await expect(dialog.locator('img')).toHaveCount(0)
    expect(outbound).toEqual([])
    await dialog.screenshot({ path: testInfo.outputPath('visual-table.png') })
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(await source(page)).toBe(raw)

    await open(page)
    await dialog.getByRole('button', { name: 'Row 2, column 2' }).dblclick()
    await popup(page).getByRole('textbox', { name: 'Badge text' }).fill('Skilled')
    await popup(page).locator('[aria-label="Badge type"]').click()
    await page.locator('.n-base-select-option').filter({ hasText: 'purple' }).click()
    await expect(dialog.locator('[data-active-cell] .visual-table-live-badge .nuvyn-badge-purple')).toHaveText('Skilled')
    await page.screenshot({ path: testInfo.outputPath('visual-table-badge.png'), animations: 'disabled' })
    await popup(page).getByRole('textbox', { name: 'Badge text' }).press('Enter')
    await dialog.getByRole('button', { name: 'Row 2, column 3' }).dblclick()
    await popup(page).getByRole('textbox', { name: 'Link destination' }).fill('./next.md#intro')
    await page.screenshot({ path: testInfo.outputPath('visual-table-link.png'), animations: 'disabled' })
    await popup(page).getByRole('textbox', { name: 'Link destination' }).press('Enter')
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    const next = raw.replace('Familiar]{success}', 'Skilled]{purple}').replace('./docs.md#intro', './next.md#intro')
    expect(await source(page)).toBe(next)
    // Match Monaco's emulated desktop platform, independent of the Playwright host.
    const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'))
    await page.keyboard.press(mac ? 'Meta+z' : 'Control+z')
    await expect.poll(() => source(page)).toBe(raw)
    await page.keyboard.press(mac ? 'Meta+Shift+z' : 'Control+y')
    await expect.poll(() => source(page)).toBe(next)
    await expect.poll(async () => (await (await request.get('/api/posts/' + path)).json()).raw).toBe(next)

    await open(page)
    await dialog.getByRole('button', { name: 'Row 2, column 2' }).click({ button: 'right' })
    await page.getByText('Row Actions', { exact: true }).hover()
    await expect(page.getByText('Insert Row Below', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('visual-table-operations.png') })
    await page.getByText('Insert Row Below', { exact: true }).click()
    await expect(dialog.locator('tbody tr')).toHaveCount(3)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Discard Table Changes', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(await source(page)).toBe(next)
  } finally {
    await request.delete('/api/posts/' + path)
  }
})

test('keeps the draft available to copy after the source model changes', async ({ page, request }) => {
  const path = 'inbox/visual-table-stale-' + randomUUID().slice(0, 8)
  const raw = '| Feature | Status |\n| --- | --- |\n| Badge sample | :badge[Familiar]{success} |'
  await createDoc(request, path, raw, [])
  try {
    await page.goto('/note/' + path)
    await open(page)
    const dialog = modal(page)
    await dialog.getByRole('button', { name: 'Row 2, column 2' }).dblclick()
    await popup(page).getByRole('textbox', { name: 'Badge text' }).fill('Do not overwrite')
    await popup(page).getByRole('textbox', { name: 'Badge text' }).press('Enter')
    // A separate writer can change Monaco even while its UI is modal.
    await host(page).evaluate(el => {
      const model = (el as any).__vueParentComponent.setupState.editor.getModel()
      model.applyEdits([{ range: model.getFullModelRange(), text: model.getValue().replace('Familiar', 'Current content') }])
    })
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('Cannot safely apply')
    await expect(dialog.getByRole('textbox', { name: 'Source' })).toHaveValue(/Do not overwrite/)
    expect(await source(page)).toBe(raw.replace('Familiar', 'Current content'))
  } finally {
    await request.delete('/api/posts/' + path)
  }
})

test('applies row moves, column moves and alignment without changing adjacent Markdown', async ({ page, request }) => {
  const path = 'inbox/visual-table-structure-' + randomUUID().slice(0, 8)
  const raw = ['# Before', '', '| Feature | Name |', '| --- | --- |', '| Badge sample | Label |', '| Other | Text |', '', '# After'].join('\n')
  await createDoc(request, path, raw, [])
  try {
    await page.goto('/note/' + path)
    await open(page)
    const dialog = modal(page)
    const cell = (row: number, col: number) => dialog.getByRole('button', { name: `Row ${row}, column ${col}` })
    const operation = async (row: number, col: number, label: string) => {
      await cell(row, col).click({ button: 'right' })
      await page.getByText(label.includes('Row') ? 'Row Actions' : 'Column Actions', { exact: true }).hover()
      await page.getByText(label, { exact: true }).click()
    }
    await operation(2, 1, 'Move Row Down')
    await operation(1, 2, 'Move Column Left')
    await operation(3, 2, 'Insert Column Right')
    await operation(3, 3, 'Delete Column')
    await cell(1, 1).click({ button: 'right' })
    await page.getByText('Column Alignment', { exact: true }).hover()
    await page.getByText('Right', { exact: true }).click()
    await expect(dialog.locator('thead th').first()).toHaveCSS('text-align', 'right')
    await expect(dialog.locator('tbody td').first()).toHaveCSS('text-align', 'right')
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(await source(page)).toBe(['# Before', '', '| Name | Feature |', '| ---: | --- |', '| Text | Other |', '| Label | Badge sample |', '', '# After'].join('\n'))
    await page.getByTestId('view-toggle').click()
    const table = page.locator('.reading-pane article table')
    await expect(table.locator('thead th').first()).toHaveCSS('text-align', 'right')
    await expect(table.locator('tbody td').first()).toHaveCSS('text-align', 'right')
    await expect(table.locator('tbody td').nth(1)).toHaveCSS('text-align', 'left')
  } finally {
    await request.delete('/api/posts/' + path)
  }
})

test.describe('visual tables on a narrow touch viewport', () => {
  test.use({ viewport: { width: 820, height: 700 }, hasTouch: true, locale: 'en-US', colorScheme: 'dark' })

  test('can edit a WikiLink without offering hidden notes', async ({ page, request }, testInfo) => {
    const dir = 'inbox/visual-table-' + randomUUID().slice(0, 8)
    const path = dir + '/table'
    const visible = dir + '/chapter-public'
    const hidden = dir + '/chapter-hidden'
    const raw = '| Feature | Link |\n| --- | --- |\n| Badge sample | [[chapter#intro\\|Alias]] |'
    try {
      expect((await request.post('/api/folders', { data: { path: dir } })).ok()).toBe(true)
      await createDoc(request, path, raw, [])
      await createDoc(request, visible, '## Public chapter', [])
      await createDoc(request, hidden, '## Hidden chapter', [])
      expect((await request.put('/api/tree/visibility', { data: { kind: 'file', path: hidden, hidden: true } })).ok()).toBe(true)
      await page.addInitScript(() => localStorage.setItem('nuvyn.theme', 'dark'))
      await page.goto('/note/' + path)
      await expect(host(page)).toBeVisible()
      // Send the same touch context event Monaco dispatches after recognizing
      // a held tap. Physical device gesture recognition is not simulated.
      await expect(host(page).locator('.view-lines')).toContainText('Badge sample')
      await host(page).evaluate(editorHost => {
        const line = [...editorHost.querySelectorAll('.view-line')].find(element => /Badge\s+sample/u.test(element.textContent ?? ''))!
        const target = line.closest('.lines-content')!
        const bounds = line.getBoundingClientRect()
        const event = new Event('-monaco-gesturecontextmenu', { cancelable: true })
        Object.assign(event, {
          pageX: bounds.left + 40 + window.scrollX, pageY: bounds.top + 8 + window.scrollY, initialTarget: line, tapCount: 0,
        })
        target.dispatchEvent(event)
      })
      const action = page.getByRole('menuitem', { name: 'Edit Table Visually' })
      await expect(action).toBeVisible()
      // See Monaco's mouse-up activation guard used in the desktop case.
      await page.waitForTimeout(120)
      await action.click()
      const dialog = modal(page)
      await expect(dialog).toBeVisible()
      const bounds = await dialog.boundingBox()
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(820)
      await dialog.getByRole('button', { name: 'Row 2, column 2' }).tap()
      await dialog.getByRole('button', { name: 'Edit Cell' }).tap()
      await expect(popup(page).getByRole('textbox', { name: 'Link destination' })).toHaveValue('chapter#intro')
      await popup(page).locator('[aria-label="Choose a note"]').click()
      await popup(page).locator('[aria-label="Choose a note"] input').fill('chapter')
      await expect(page.getByText('chapter-public', { exact: true }).last()).toBeVisible()
      await expect(page.locator('.n-base-select-option').filter({ hasText: 'chapter-hidden' })).toHaveCount(0)
      await page.locator('.n-base-select-option').filter({ hasText: 'chapter-public' }).click()
      await expect(popup(page).getByRole('textbox', { name: 'Link destination' })).toHaveValue(visible + '#intro')
      await popup(page).getByRole('textbox', { name: 'Link destination' }).press('Enter')
      await dialog.screenshot({ path: testInfo.outputPath('visual-table-tablet-dark.png') })
      await dialog.getByRole('button', { name: 'Confirm', exact: true }).tap()
      await expect(dialog).toHaveCount(0)
      expect(await source(page)).toBe(raw.replace('chapter#intro', visible + '#intro'))
    } finally {
      await request.delete('/api/folders/' + dir + '?recursive=true')
    }
  })
})

test('edits in place, retains cell geometry, and scopes badge actions to the clicked cell', async ({ page, request }, info) => {
  const path = 'inbox/visual-table-inline-' + randomUUID().slice(0, 8)
  const raw = [
    '# Layout', '', '| Feature | Badge | Mixed |', '| --- | :---: | ---: |',
    '| Badge sample | :badge[Ready]{success} | **Keep** `a\\|b` |', '| Text | Plain | Code |', '', 'Outside.',
  ].join('\n')
  await createDoc(request, path, raw, [])
  try {
    await page.goto('/note/' + path)
    await page.getByTestId('view-toggle').click()
    await page.locator('.reading-pane article .table-scroll').screenshot({ path: info.outputPath('reader-comparison.png'), animations: 'disabled' })
    await page.getByTestId('view-toggle').click()
    await open(page)
    const dialog = modal(page)
    const cell = (row: number, col: number) => dialog.getByRole('button', { name: `Row ${row}, column ${col}` })
    const inline = dialog.getByRole('textbox', { name: 'Cell text' })
    const geometry = () => dialog.evaluate(el => {
      const targets = [el, ...el.querySelectorAll('table, th, td, .visual-table-footer')]
      return targets.map(target => {
        const { x, y, width, height } = target.getBoundingClientRect()
        return [x, y, width, height]
      })
    })
    await cell(1, 1).click()
    await expect(cell(1, 1)).toHaveAttribute('data-selected-cell', 'true')
    await expect(inline).toHaveCount(0)
    const activeCell = dialog.locator('[data-active-cell]')
    await expect(activeCell).toHaveCSS('outline-style', 'none')
    await expect(activeCell).toHaveCSS('box-shadow', 'none')
    const before = await geometry()
    const measurements: Record<string, number[][]> = { before }
    await dialog.locator('.table-scroll').screenshot({ path: info.outputPath('editor-comparison.png'), animations: 'disabled' })
    const stable = async (stage: string) => {
      const after = measurements[stage] = await geometry()
      expect(after).toHaveLength(before.length)
      for (const [r, bounds] of after.entries()) {
        for (const [i, value] of bounds.entries()) expect(Math.abs(value - before[r]![i]!), `${stage} element ${r} coordinate ${i}`).toBeLessThanOrEqual(1)
      }
    }
    await cell(1, 1).dblclick()
    await expect(dialog.locator('th').first().locator('input')).toBeFocused()
    await expect(inline).toHaveValue('Feature')
    await expect(activeCell).toHaveCSS('outline-style', 'solid')
    await stable('header editing')
    await inline.fill('临时')
    await inline.evaluate((input) => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
    await expect(inline).toBeVisible()
    await inline.press('Escape')
    await expect(inline).toHaveCount(0)
    await expect(cell(1, 1)).toHaveText('Feature')
    await expect(cell(1, 1)).toBeFocused()
    await expect(activeCell).toHaveCSS('outline-style', 'solid')
    await stable('header cancelled')

    await cell(2, 1).dblclick()
    await inline.fill('New sample')
    await dialog.screenshot({ path: info.outputPath('inline-cell.png'), animations: 'disabled' })
    await stable('body editing')
    await inline.press('Tab')
    await expect(popup(page).getByRole('textbox', { name: 'Badge text' })).toBeFocused()
    await stable('badge popover open')
    await popup(page).getByRole('textbox', { name: 'Badge text' }).fill('Temporary badge')
    await popup(page).getByRole('textbox', { name: 'Badge text' }).press('Escape')
    await expect(popup(page)).toHaveCount(0)
    await expect(cell(2, 2)).toHaveText('Ready')
    await expect(cell(2, 1)).toHaveText('New sample')
    await stable('badge cancelled')

    await writeFile(info.outputPath('layout-measurements.json'), JSON.stringify(measurements, null, 2))
    await cell(3, 2).dblclick()
    await expect(inline).toHaveCSS('text-align', 'center')
    await inline.press('Shift+Tab')
    await expect(inline).toHaveValue('Text')
    await inline.fill('Local')
    await cell(1, 3).click()
    await expect(cell(3, 1)).toHaveText('Local')
    await expect(cell(1, 3)).toHaveAttribute('data-selected-cell', 'true')
    await expect(activeCell).toHaveCSS('outline-style', 'none')
    await expect(dialog.locator('tbody td').nth(3)).toHaveCSS('outline-style', 'none')

    // The right-click must target Plain, not the previously selected header.
    await cell(3, 2).click({ button: 'right' })
    await expect(page.getByText('Convert to badge', { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath('inline-context-menu.png'), animations: 'disabled' })
    await page.getByText('Convert to badge', { exact: true }).click()
    await expect(popup(page).getByRole('textbox', { name: 'Badge text' })).toHaveValue('Plain')
    await popup(page).getByRole('textbox', { name: 'Badge text' }).press('Enter')
    await expect(cell(3, 2).locator('.nuvyn-badge')).toHaveText('Plain')
    await cell(2, 2).click({ button: 'right' })
    await page.getByText('Remove badge', { exact: true }).click()
    await expect(cell(2, 2)).toHaveText('Ready')
    await expect(cell(2, 2).locator('.nuvyn-badge')).toHaveCount(0)

    await cell(2, 3).dblclick()
    const source = popup(page).getByRole('textbox', { name: 'Cell Markdown' })
    await expect(source).toHaveValue('**Keep** `a\\|b`')
    await source.fill('**Kept** `a\\|b`')
    await expect(popup(page).locator('.visual-table-cell-preview code')).toHaveText('a|b')
    await source.press('Enter')
    expect(await host(page).evaluate(el => (el as any).__vueParentComponent.setupState.editor.getModel().getValue())).toBe(raw)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Discard Table Changes', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(await host(page).evaluate(el => (el as any).__vueParentComponent.setupState.editor.getModel().getValue())).toBe(raw)
  } finally {
    await request.delete('/api/posts/' + path)
  }
})
