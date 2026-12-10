import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/auth'
import { createDoc } from './helpers/edit-program'

const modal = (page: Page) => page.locator('.visual-table-dialog')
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
  await page.goto('/vault/' + path)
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
    await dialog.getByRole('textbox', { name: 'Badge text' }).fill('Skilled')
    await dialog.locator('[aria-label="Badge type"]').click()
    await page.locator('.n-base-select-option').filter({ hasText: 'purple' }).click()
    await expect(dialog.locator('.visual-table-cell-preview .nuvyn-badge-purple')).toHaveText('Skilled')
    await expect(dialog.getByRole('button', { name: 'Row 2, column 2' }).locator('.nuvyn-badge-purple')).toHaveText('Skilled')
    await dialog.screenshot({ path: testInfo.outputPath('visual-table-badge.png') })
    await dialog.getByRole('textbox', { name: 'Badge text' }).press('Enter')
    await dialog.getByRole('button', { name: 'Row 2, column 3' }).dblclick()
    await dialog.getByRole('textbox', { name: 'Link destination' }).fill('./next.md#intro')
    await dialog.screenshot({ path: testInfo.outputPath('visual-table-link.png') })
    await dialog.getByRole('textbox', { name: 'Link destination' }).press('Enter')
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    const next = raw.replace('Familiar]{success}', 'Skilled]{purple}').replace('./docs.md#intro', './next.md#intro')
    expect(await source(page)).toBe(next)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => source(page)).toBe(raw)
    await page.keyboard.press('ControlOrMeta+y')
    await expect.poll(() => source(page)).toBe(next)
    await expect.poll(async () => (await (await request.get('/api/posts/' + path)).json()).raw).toBe(next)

    await open(page)
    await dialog.getByRole('button', { name: 'Row 2, column 2' }).click({ button: 'right' })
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
    await page.goto('/vault/' + path)
    await open(page)
    const dialog = modal(page)
    await dialog.getByRole('button', { name: 'Row 2, column 2' }).dblclick()
    await dialog.getByRole('textbox', { name: 'Badge text' }).fill('Do not overwrite')
    await dialog.getByRole('textbox', { name: 'Badge text' }).press('Enter')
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
    await page.goto('/vault/' + path)
    await open(page)
    const dialog = modal(page)
    const cell = (row: number, col: number) => dialog.getByRole('button', { name: `Row ${row}, column ${col}` })
    const operation = async (row: number, col: number, label: string) => {
      await cell(row, col).click({ button: 'right' })
      await page.getByText(label, { exact: true }).click()
    }
    await operation(2, 1, 'Move Row Down')
    await operation(1, 2, 'Move Column Left')
    await operation(3, 2, 'Insert Column Right')
    await operation(3, 3, 'Delete Column')
    await cell(1, 1).click({ button: 'right' })
    await page.getByText('Column Alignment', { exact: true }).hover()
    await page.getByText('Right', { exact: true }).click()
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(await source(page)).toBe(['# Before', '', '| Name | Feature |', '| ---: | --- |', '| Text | Other |', '| Label | Badge sample |', '', '# After'].join('\n'))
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
      await page.goto('/vault/' + path)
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
      await expect(dialog.getByRole('textbox', { name: 'Link destination' })).toHaveValue('chapter#intro')
      await dialog.locator('[aria-label="Choose a note"]').click()
      await dialog.locator('[aria-label="Choose a note"] input').fill('chapter')
      await expect(page.getByText('chapter-public', { exact: true }).last()).toBeVisible()
      await expect(page.locator('.n-base-select-option').filter({ hasText: 'chapter-hidden' })).toHaveCount(0)
      await page.locator('.n-base-select-option').filter({ hasText: 'chapter-public' }).click()
      await expect(dialog.getByRole('textbox', { name: 'Link destination' })).toHaveValue(visible + '#intro')
      await dialog.getByRole('textbox', { name: 'Link destination' }).press('Enter')
      await dialog.screenshot({ path: testInfo.outputPath('visual-table-tablet-dark.png') })
      await dialog.getByRole('button', { name: 'Confirm', exact: true }).tap()
      await expect(dialog).toHaveCount(0)
      expect(await source(page)).toBe(raw.replace('chapter#intro', visible + '#intro'))
    } finally {
      await request.delete('/api/folders/' + dir + '?recursive=true')
    }
  })
})
