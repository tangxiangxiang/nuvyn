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
const exportMenu = /^(Export ZIP|导出 ZIP)$/u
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
    await openMenu(page, 'archive', /^(Import documents|导入文档)$/u)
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
    const localImage = await request.get('/api/markdown-resources?' + new URLSearchParams({
      kind: 'image', path: renamed + '/images/unreferenced.png',
    }))
    expect(localImage.ok(), await localImage.text()).toBe(true)
    expect(await localImage.body()).toEqual(png)
    const retained = await request.get('/api/note-folder-export/inventory?' + new URLSearchParams({ folder: renamed }))
    expect(retained.ok(), await retained.text()).toBe(true)
    expect((await retained.json()).inventory.documents).toHaveLength(2)
  } finally {
    for (const folder of [source, target, renamed]) {
      await request.delete('/api/folders/' + folder + '?recursive=true')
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

test('retains Folder Bundle files and references across the real Note lifecycle', async ({ page, request }) => {
  const { buildFolderBundle } = await import('../src/lib/markdownBundle')
  const name = 'folder-lifecycle-' + randomUUID().slice(0, 8)
  const root = 'inbox/' + name
  const renamed = root + '-renamed'
  const moved = 'literature/' + name + '-renamed'
  const archived = 'archive/' + name + '-renamed'
  const vault = process.env.NUVYN_DRAFT_E2E_VAULT!
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')
  const code = 'class UnusedExample {}\r\n'
  const asset = 'images/used.png'
  const docs = [
    { path: root + '/start.md', raw: '# Project\n\n![Used](@/' + root + '/' + asset + ')\n' },
    { path: root + '/unlinked.md', raw: '# Unlinked Note\n' },
  ]
  const output = await buildFolderBundle({
    sourceFolder: root, documents: docs, notePaths: docs.map(doc => doc.path.slice(0, -3)),
    directories: [root, root + '/images', root + '/examples', root + '/empty'],
    resources: [
      { kind: 'image', path: root + '/' + asset }, { kind: 'image', path: root + '/images/unused.png' },
      { kind: 'snippet', path: root + '/examples/UnusedExample.java' },
    ], excludedFiles: [],
  }, {
    notePaths: docs.map(doc => doc.path.slice(0, -3)),
    read: async ({ kind }) => ({ content: kind === 'image' ? png : code, verify: async () => true }),
    board: async () => { throw Error('No Board') },
  }, new AbortController().signal)
  function packageBody(token?: string) {
    return { manifest: JSON.stringify({ folder: 'inbox', strategy: 'keep-both', names: ['project.zip'], token }),
      file: { name: 'project.zip', mimeType: 'application/zip', buffer: Buffer.from(output.zip) } }
  }
  async function batch(action: 'move' | 'archive' | 'delete', folder: string, destination?: string) {
    const task = { action, entries: [{ path: folder, kind: 'folder' }], ...(destination ? { destination } : {}) }
    const preview = await request.post('/api/note-batch/preview', { data: task })
    expect(preview.ok(), await preview.text()).toBe(true)
    const review = await preview.json()
    expect(review.blockedReferences).toEqual([])
    const result = await request.post('/api/note-batch/apply', { data: { request: task, revision: review.revision, updateReferences: true } })
    expect(result.ok(), await result.text()).toBe(true)
  }
  let identity = ''
  async function check(folder: string) {
    expect(await readFile(path.join(vault, folder, 'examples/UnusedExample.java'), 'utf8')).toBe(code)
    expect(await readFile(path.join(vault, folder, 'images/unused.png'))).toEqual(png)
    expect(await readdir(path.join(vault, folder, 'empty'))).toEqual([])
    const detail = await (await request.get('/api/posts/' + folder + '/start')).json()
    expect(detail.raw).toContain('@/' + folder + '/' + asset)
    if (identity) expect(detail.metadata.id).toBe(identity)
    else identity = detail.metadata.id
    expect(identity).toBeTruthy()
  }
  const headers = { Origin: process.env.NUVYN_PUBLIC_ORIGIN! }
  try {
    const preview = await request.post('/api/note-import/bundle-preview', { headers, multipart: packageBody() })
    expect(preview.ok(), await preview.text()).toBe(true)
    const applied = await request.post('/api/note-import/bundle-apply', { headers, multipart: packageBody((await preview.json()).token) })
    expect(applied.ok(), await applied.text()).toBe(true)
    await check(root)

    const rename = await request.patch('/api/folders/' + root, { data: { newPath: renamed, updateReferences: true } })
    expect(rename.ok(), await rename.text()).toBe(true)
    await check(renamed)

    const inspectMove = await request.post('/api/folders/move-preview', { data: { source: renamed, destination: moved } })
    expect(inspectMove.ok(), await inspectMove.text()).toBe(true)
    const move = await request.patch('/api/folders/' + renamed, {
      data: { newPath: moved, operation: 'move', updateReferences: true, revision: (await inspectMove.json()).revision },
    })
    expect(move.ok(), await move.text()).toBe(true)
    await check(moved)

    await batch('move', moved, 'inbox')
    await check(renamed)
    await batch('archive', renamed)
    await check(archived)

    const scan = await request.post('/api/note/knowledge-integrity')
    expect(scan.ok()).toBe(true)
    const summary = (await scan.text()).trim().split('\n').map(line => JSON.parse(line)).at(-1)
    expect(summary?.type).toBe('report')
    expect(summary.report.issues.filter((issue: { source: { path: string }; severity: string }) =>
      issue.source.path.startsWith(archived + '/') && issue.severity === 'error')).toEqual([])

    await gotoVaultReady(page)
    await openMenu(page, archived, exportMenu)
    const button = page.locator('.folder-export-dialog').getByRole('button', { name: exportButton })
    await expect(button).toBeEnabled()
    const next = page.waitForEvent('download')
    await button.click()
    const zip = unzipSync(await readFile((await (await next).path())!))
    expect(Buffer.from(zip['vault/' + archived + '/images/unused.png']!)).toEqual(png)
    expect(Buffer.from(zip['vault/' + archived + '/examples/UnusedExample.java']!).toString('utf8')).toBe(code)
    expect(zip['vault/' + archived + '/empty/']).toBeDefined()
    expect(zip['vault/' + archived + '/unlinked.md']).toBeDefined()

    await batch('delete', archived)
    await expect(readdir(path.join(vault, archived))).rejects.toMatchObject({ code: 'ENOENT' })
    const integrity = await request.post('/api/data-integrity/inspect')
    expect(integrity.ok(), await integrity.text()).toBe(true)
    expect((await integrity.json()).issues.filter((issue: { code: string; resource: string }) =>
      issue.code.startsWith('note-bundle-entry-') && issue.resource.includes(name))).toEqual([])
  } finally {
    for (const folder of [root, renamed, moved, archived]) {
      await request.delete('/api/folders/' + folder + '?recursive=true')
    }
  }
})
