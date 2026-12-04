import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { unzipSync } from 'fflate'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen } from './helpers/workspace-navigation'

const row = (page: Page, folder: string) => page.locator(`[data-tree-key="folder:${folder}"]`)
async function reveal(page: Page, folder: string) {
  const ancestors = folder.split('/')
  for (let n = 1; n < ancestors.length; n++) {
    const parent = row(page, ancestors.slice(0, n).join('/'))
    if (await parent.getAttribute('aria-expanded') === 'false') await parent.locator(':scope > .row-line .chevron').click()
  }
  await expect(row(page, folder)).toBeVisible()
}
async function openMenu(page: Page, folder: string, action: RegExp) {
  await reveal(page, folder)
  await row(page, folder).locator(':scope > .row-line').click({ button: 'right' })
  await page.locator('.tree-context-menu').getByRole('button', { name: action }).click()
}
const exportMenu = /^(Export…|导出…)$/u
const exportButton = /^(Export|导出)$/u

test('exports saved project content and imports it into a new folder without touching the active draft', async ({ page, request }, info) => {
  const project = 'folder-bundle-' + randomUUID().slice(0, 8)
  const source = 'inbox/' + project
  const target = 'archive/' + project
  const renamed = target + '-renamed'
  const note = source + '/start'
  const vault = process.env.NUVYN_DRAFT_E2E_VAULT!
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')
  try {
    await mkdir(path.join(vault, source, 'empty/nested'), { recursive: true })
    await mkdir(path.join(vault, source, 'images'), { recursive: true })
    await writeFile(path.join(vault, source, 'images/unreferenced.png'), png)
    await writeFile(path.join(vault, source, 'legacy.zip'), 'excluded fixture')
    await createDoc(request, note, '# Saved Project\n\n[[./guide#details|Guide]]\n', [])
    await createDoc(request, source + '/guide', '## Details\n\n独立项目。\n', [])
    await page.route('**/api/posts/' + note, route => route.request().method() === 'PUT' ? route.abort() : route.continue())
    await gotoVaultReady(page)
    await reveal(page, source)
    if (await row(page, source).getAttribute('aria-expanded') === 'false') await row(page, source).locator(':scope > .row-line .chevron').click()
    await openDoc(page, note)
    await page.locator('.editor-pane .monaco-editor .view-lines').click({ position: { x: 35, y: 12 } })
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('UNSAVED_FOLDER_EXPORT_TEST')
    const dirty = page.locator(`[data-tab-id="${note}"] .tab-dirty-indicator`)
    await expect(dirty).toBeVisible()
    const url = page.url()
    await openMenu(page, source, exportMenu)
    const exporter = page.locator('.folder-export-dialog')
    await expect(exporter.getByText('Folder Bundle (.zip)', { exact: true })).toBeVisible()
    await expect(exporter).toContainText(/Unsaved documents: 1|1 篇文档有未保存修改/u)
    const downloadButton = exporter.getByRole('button', { name: exportButton })
    await expect(downloadButton).toBeEnabled()
    await exporter.screenshot({ path: process.env.NUVYN_FOLDER_EXPORT_SCREENSHOT ?? info.outputPath('folder-export.png') })
    const willDownload = page.waitForEvent('download')
    await downloadButton.click()
    const download = await willDownload
    const bundle = await readFile((await download.path())!)
    const contents = unzipSync(bundle)
    expect(JSON.parse(Buffer.from(contents['manifest.json']!).toString('utf8'))).toMatchObject({
      format: 'nuvyn-folder-bundle', formatVersion: 1,
      documents: expect.arrayContaining([expect.objectContaining({ path: 'vault/' + note + '.md' })]),
      directories: expect.arrayContaining(['vault/' + source + '/empty/nested']),
    })
    expect(Buffer.from(contents['vault/' + note + '.md']!).toString('utf8')).not.toContain('UNSAVED_FOLDER_EXPORT_TEST')
    await expect(exporter).toBeHidden()
    await expect(dirty).toBeVisible()
    await openMenu(page, 'archive', /^(Import…|导入…)$/u)
    const importer = page.getByTestId('note-import-dialog')
    await importer.locator('input[type=file]').setInputFiles({ name: project + '.zip', mimeType: 'application/zip', buffer: bundle })
    await expect(importer.getByText(/^(Import folder|导入文件夹)$/u)).toBeVisible()
    await expect(importer.getByText(target, { exact: true })).toBeVisible()
    await importer.screenshot({ path: process.env.NUVYN_FOLDER_IMPORT_SCREENSHOT ?? info.outputPath('folder-import.png') })
    const apply = page.waitForResponse(response => response.url().endsWith('/api/note-import/bundle-apply'))
    await importer.getByRole('button', { name: /^(Import|导入)$/u, exact: true }).click()
    const response = await apply
    expect(response.ok(), await response.text()).toBe(true)
    await expect(importer).toBeHidden()
    await expect(row(page, target)).toBeVisible()
    expect(await readdir(path.join(vault, target, 'empty/nested'))).toEqual([])
    expect(await readFile(path.join(vault, target, 'images/unreferenced.png'))).toEqual(png)
    expect(page.url()).toBe(url)
    await expect(dirty).toBeVisible()
    const changed = await request.patch('/api/folders/' + target, { data: { newPath: renamed, updateReferences: true } })
    expect(changed.ok(), await changed.text()).toBe(true)
    expect(await readdir(path.join(vault, renamed, 'empty/nested'))).toEqual([])
    expect(await readFile(path.join(vault, renamed, 'images/unreferenced.png'))).toEqual(png)
    const retained = await request.get('/api/note-folder-export/inventory?' + new URLSearchParams({ folder: renamed }))
    expect(retained.ok(), await retained.text()).toBe(true)
    expect((await retained.json()).inventory.documents).toHaveLength(2)
  } finally {
    for (const folder of [source, target, renamed]) {
      for (const file of ['start', 'guide']) await request.delete('/api/posts/' + folder + '/' + file)
      await rm(path.join(vault, folder), { force: true, recursive: true })
    }
  }
})

test.describe('tablet Folder Bundle', () => {
  test.use({ hasTouch: true, viewport: { width: 820, height: 1050 } })
  test('opens from a touch hold and refuses to download a stale empty-folder preview', async ({ page, context }, info) => {
    const folder = 'inbox/folder-stale-' + randomUUID().slice(0, 8)
    const project = path.join(process.env.NUVYN_DRAFT_E2E_VAULT!, folder)
    await mkdir(project, { recursive: true })
    try {
      await page.addInitScript(() => {
        localStorage.setItem('nuvyn.appearance.brand', 'violet')
        localStorage.setItem('nuvyn.theme', 'dark')
      })
      await gotoVaultReady(page)
      await ensureVaultLeftDrawerOpen(page)
      await reveal(page, folder)
      const client = await context.newCDPSession(page)
      const bounds = (await row(page, folder).locator(':scope > .row-line').boundingBox())!
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: [{ x: Math.round(bounds.x + 60), y: Math.round(bounds.y + bounds.height / 2) }],
      })
      const action = page.locator('.tree-context-menu').getByRole('button', { name: exportMenu })
      await expect(action).toBeVisible()
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await action.tap()
      const dialog = page.locator('.folder-export-dialog')
      const button = dialog.getByRole('button', { name: exportButton })
      await expect(button).toBeEnabled()
      for (const [width, height] of [[820, 1050], [1050, 820]]) {
        await page.setViewportSize({ width: width!, height: height! })
        const box = (await dialog.boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.y).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width!)
        expect(box.y + box.height).toBeLessThanOrEqual(height!)
      }
      await dialog.screenshot({ path: info.outputPath('folder-export-tablet-violet-dark.png') })
      let downloads = 0
      page.on('download', () => { downloads++ })
      await mkdir(path.join(project, 'added'))
      await button.tap()
      await expect(dialog.getByRole('alert')).toBeVisible()
      expect(downloads).toBe(0)
      await dialog.getByRole('button', { name: /^(Check again|重新检查)$/u }).tap()
      await expect(button).toBeEnabled()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      expect(downloads).toBe(0)
    } finally { await rm(project, { recursive: true, force: true }) }
  })
})
