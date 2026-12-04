import { randomUUID } from 'node:crypto'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen } from './helpers/workspace-navigation'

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
      await expect(page).toHaveURL(before)
      await page.getByRole('button', { name: /所选项目操作|Selection actions/ }).tap()
      await page.getByText(/移动所选项目|Move selected items/, { exact: true }).tap()
      const dialog = page.getByTestId('note-batch-dialog')
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: /取消|Cancel/ }).tap()
      await page.screenshot({ path: testInfo.outputPath('note-tablet-selection.png'), animations: 'disabled' })
      await page.getByRole('button', { name: /已选择 1 项|1 selected/ }).tap()
      await expect(row).toHaveAttribute('aria-selected', 'false')
    } finally { await request.delete(`/api/posts/${name}`) }
  })
})
