import { randomUUID } from 'node:crypto'
import type { Locator } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen } from './helpers/workspace-navigation'

async function inspectTreeRow(line: Locator) {
  return line.evaluate(el => {
    const row = el.getBoundingClientRect()
    const icon = el.querySelector('.row-icon')!.getBoundingClientRect()
    const label = el.querySelector('.row-label')!.getBoundingClientRect()
    return {
      background: getComputedStyle(el, '::before').backgroundColor,
      height: row.height,
      icon: { left: icon.left - row.left, top: icon.top - row.top, width: icon.width, height: icon.height },
      label: { left: label.left - row.left, width: label.width },
    }
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`batch checkmarks keep Note row highlights and alignment independent in ${theme} mode`, async ({ page, request }) => {
    const folder = `inbox/selection-${randomUUID().slice(0, 8)}`
    const first = `${folder}/current-note`
    const second = `${folder}/long-note`
    const longTitle = 'A long document title that must stay on one line '.repeat(3).trim()
    const created = await request.post('/api/folders', { data: { path: folder } })
    expect(created.status()).toBe(201)
    try {
      await createDoc(request, first, '# Current note', [])
      const otherDoc = await request.post('/api/posts', { data: { path: second, title: longTitle } })
      expect(otherDoc.status()).toBe(201)
      await page.addInitScript(mode => localStorage.setItem('nuvyn.theme', mode), theme)
      await gotoVaultReady(page)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const row = (key: string) => page.locator(`[data-tree-key="${key}"]`)
      const folderRow = row(`folder:${folder}`)
      const folderLine = folderRow.locator(':scope > .row-line')
      const current = row(`file:${first}`).locator(':scope > .row-line')
      const other = row(`file:${second}`).locator(':scope > .row-line')
      if (!await folderRow.isVisible()) await row('folder:inbox').locator(':scope > .row-line').click()
      const collapsedGeometry = await inspectTreeRow(folderLine)
      await folderLine.click()
      await current.click()
      await expect(row(`file:${first}`)).toHaveClass(/\bactive\b/)
      await page.mouse.move(0, 0)
      const opened = await inspectTreeRow(current)
      const ordinary = await inspectTreeRow(other)
      expect(opened.background).not.toBe(ordinary.background)
      await expect(other.locator('.row-title')).toHaveCSS('text-overflow', 'ellipsis')
      expect(await other.locator('.row-title').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
      await expect(page.locator('.file-tree .row-selection-icon')).toHaveCount(0)
      await other.hover()
      const hovered = await inspectTreeRow(other)
      expect(hovered.background).not.toBe(ordinary.background)

      await other.click({ modifiers: ['Shift'] })
      await folderLine.click({ modifiers: ['ControlOrMeta'] })
      await page.mouse.move(0, 0)
      await expect(current.locator('.row-selection-icon')).toBeVisible()
      await expect(other.locator('.row-selection-icon')).toBeVisible()
      await expect(folderLine.locator('.row-selection-icon')).toBeVisible()
      await expect(folderRow).toHaveAttribute('aria-expanded', 'true')
      expect(await inspectTreeRow(current)).toEqual(opened)
      expect(await inspectTreeRow(other)).toEqual(ordinary)
      expect(await inspectTreeRow(folderLine)).toEqual(collapsedGeometry)
      await other.hover()
      expect(await inspectTreeRow(other)).toEqual(hovered)

      await other.click({ modifiers: ['ControlOrMeta'] })
      await expect(other.locator('.row-selection-icon')).toHaveCount(0)
      await page.locator('.file-tree .selection-count').click()
      await expect(page.locator('.file-tree .row-selection-icon')).toHaveCount(0)
      await expect(row(`file:${first}`)).toHaveClass(/\bactive\b/)
      expect(await inspectTreeRow(current)).toEqual(opened)
    } finally {
      await request.delete(`/api/folders/${folder}?recursive=true`)
    }
  })
}

test('moves a Note folder through the keyboard picker and keeps the open tab', async ({ page, request }, testInfo) => {
  const name = `prepared-${randomUUID().slice(0, 8)}`
  const source = `inbox/${name}`
  const target = `archive/${name}`
  const note = `${source}/demo`
  const targetNote = `${target}/demo`
  const create = await request.post('/api/folders', { data: { path: source } })
  expect(create.status(), await create.text()).toBe(201)
  await createDoc(request, note, '# Prepared note', [])
  try {
    await gotoVaultReady(page)
    const row = (kind: string, path: string) => page.locator(`[data-tree-key="${kind}:${path}"]`)
    const sourceRow = row('folder', source)
    if (!await sourceRow.isVisible()) await row('folder', 'inbox').locator(':scope > .row-line').click()
    const oldNote = row('file', note)
    if (!await oldNote.isVisible()) await sourceRow.locator(':scope > .row-line').click()
    await oldNote.locator(':scope > .row-line').dblclick()
    await expect(page.locator(`[data-tab-id="${note}"]`)).toBeVisible()
    await sourceRow.focus()
    await page.keyboard.press('Alt+m')
    const dialog = page.getByTestId('note-batch-dialog')
    await expect(dialog).toBeVisible()
    expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(520)
    await expect(dialog.getByText(/^(知识库根目录|Vault root)$/)).toHaveCount(0)
    for (const root of ['inbox', 'literature', 'archive']) {
      await expect(dialog.getByText(root, { exact: true })).toBeVisible()
    }
    await dialog.getByText('archive', { exact: true }).click()
    await dialog.getByRole('button', { name: /检查影响|Check impact/ }).click()
    await expect(dialog.getByRole('button', { name: /^(确认执行|Confirm)$/ })).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath('note-folder-move.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: /^(确认执行|Confirm)$/ }).click()
    await expect(dialog).toBeHidden()
    await expect(row('folder', target)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/vault/${targetNote}$`))
    await expect(page.locator(`[data-tab-id="${targetNote}"]`)).toHaveCount(1)
    await expect(page.locator(`[data-tab-id="${note}"]`)).toHaveCount(0)
  } finally {
    for (const item of [source, target]) await request.delete(`/api/folders/${item}?recursive=true`)
  }
})

test('moves a mixed Note selection into Archive and deletes it without opening its files', async ({ page, request }, testInfo) => {
  const id = randomUUID().slice(0, 8)
  const folder = `inbox/mixed-${id}`
  const one = `${folder}/child`
  const two = `inbox/standalone-${id}`
  const archivedFolder = `archive/mixed-${id}`
  const archivedFile = `archive/standalone-${id}`
  const created = await request.post('/api/folders', { data: { path: folder } })
  expect(created.status()).toBe(201)
  await createDoc(request, one, '# Grouped', [])
  await createDoc(request, two, '# Standalone', [])
  try {
    await gotoVaultReady(page)
    const row = (kind: string, item: string) => page.locator(`[data-tree-key="${kind}:${item}"]`)
    const line = (kind: string, item: string) => row(kind, item).locator(':scope > .row-line')
    if (!await row('folder', folder).isVisible()) await line('folder', 'inbox').click()
    await line('folder', folder).click({ modifiers: ['ControlOrMeta'] })
    await line('file', two).click({ modifiers: ['ControlOrMeta'] })
    await expect(row('folder', folder)).toHaveAttribute('aria-selected', 'true')
    await expect(row('file', two)).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator(`[data-tab-id="${two}"]`)).toHaveCount(0)
    await line('folder', folder).click({ button: 'right' })
    await page.getByRole('button', { name: /移动所选项目|Move selected items/ }).click()
    const dialog = page.getByTestId('note-batch-dialog')
    await dialog.getByText('archive', { exact: true }).click()
    await dialog.getByRole('button', { name: /检查影响|Check impact/ }).click()
    await expect(dialog.getByText(folder + ' → ' + archivedFolder, { exact: true })).toBeVisible()
    await expect(dialog.getByText(two + ' → ' + archivedFile, { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('note-batch-move-to-archive.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: /确认执行|Confirm/ }).click()
    await expect(dialog).toBeHidden()
    if (!await row('folder', archivedFolder).isVisible()) await line('folder', 'archive').click()
    await line('folder', archivedFolder).click({ modifiers: ['ControlOrMeta'] })
    await line('file', archivedFile).click({ modifiers: ['ControlOrMeta'] })
    await page.keyboard.press('Delete')
    await dialog.getByRole('button', { name: /检查影响|Check impact/ }).click()
    await dialog.getByRole('button', { name: /确认执行|Confirm/ }).click()
    await expect(dialog).toBeHidden()
    await expect(row('folder', archivedFolder)).toHaveCount(0)
    await expect(row('file', archivedFile)).toHaveCount(0)
  } finally {
    for (const file of [two, archivedFile]) await request.delete(`/api/posts/${file}`)
    for (const item of [folder, archivedFolder]) await request.delete(`/api/folders/${item}?recursive=true`)
  }
})


test.describe('touch Note multi-selection', () => {
  test.use({ hasTouch: true, viewport: { width: 820, height: 1180 } })
  test('toggles and clears selection without navigating', async ({ page, request }, testInfo) => {
    const name = `inbox/touch-batch-${randomUUID().slice(0, 8)}`
    await createDoc(request, name, '# Touch selection', [])
    try {
      await gotoVaultReady(page)
      await ensureVaultLeftDrawerOpen(page)
      const row = page.locator(`[data-tree-key="file:${name}"]`)
      if (!await row.isVisible()) await page.locator('[data-tree-key="folder:inbox"] > .row-line').tap()
      const before = page.url()
      await page.getByRole('button', { name: /选择多个|Select multiple/ }).tap()
      await row.locator(':scope > .row-line').tap()
      await expect(row).toHaveAttribute('aria-selected', 'true')
      await expect(row.locator('.row-selection-icon')).toBeVisible()
      await expect(page).toHaveURL(before)
      await page.getByRole('button', { name: /所选项目操作|Selection actions/ }).tap()
      await page.getByText(/移动所选项目|Move selected items/, { exact: true }).tap()
      const dialog = page.getByTestId('note-batch-dialog')
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: /取消|Cancel/ }).tap()
      await page.screenshot({ path: testInfo.outputPath('note-tablet-selection.png'), animations: 'disabled' })
      await page.getByRole('button', { name: /已选择 1 项|1 selected/ }).tap()
      await expect(row).toHaveAttribute('aria-selected', 'false')
      await expect(row.locator('.row-selection-icon')).toHaveCount(0)
    } finally { await request.delete(`/api/posts/${name}`) }
  })
})
