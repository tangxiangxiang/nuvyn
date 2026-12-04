import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'
import { chooseDocumentExport } from './helpers/document-export'
import { ensureVaultLeftDrawerOpen } from './helpers/workspace-navigation'

const importMenu = /^(Import…|导入…)$/u
const importButton = /^(Import|导入)$/u
const treeRow = (page: Page, kind: 'file' | 'folder', path: string) => page.locator(`[data-tree-key="${kind}:${path}"]`)
const dialogFor = (page: Page) => page.getByTestId('note-import-dialog')

async function openImport(page: Page, folder = 'inbox') {
  const row = treeRow(page, 'folder', folder)
  await row.locator(':scope > .row-line').click({ button: 'right' })
  await page.locator('.tree-context-menu').getByRole('button', { name: importMenu }).click()
  const dialog = dialogFor(page)
  await expect(dialog).toBeVisible()
  return dialog
}

test('imports a real selection, keeps both, preserves the active draft and round-trips helper syntax as Markdown', async ({ page, request }, info) => {
  const id = randomUUID().slice(0, 8)
  const base = 'round-trip-' + id
  const related = 'linked-' + id
  const active = 'inbox/current-' + id
  const files = [active, 'inbox/' + base, 'inbox/' + related, 'inbox/' + related + '-1']
  const original = '\ufeff---\r\ntitle: Round trip 中文 🚀\r\ntags: [Java, 并发]\r\nsummary: Original summary\r\ncustom: kept\r\n---\r\n'
    + `\r\n[other](./${related}.md#section)\r\n\r\n`
    + '```ts\r\nconst value = 3\r\n```\r\n\r\n<!--@include: ./absent.md-->\r\n'
  try {
    await createDoc(request, active, '# Active file\n\nExisting draft', [])
    const external = await createDoc(request, 'inbox/' + related, '# Incumbent\n', [])
    await page.route(`**/api/posts/${active}`, route => route.request().method() === 'PUT' ? route.abort() : route.continue())
    await gotoVaultReady(page)
    await openDoc(page, active)
    await page.locator('.editor-pane .monaco-editor .view-lines').click({ position: { x: 35, y: 12 } })
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('NOT_SAVED_DURING_IMPORT')
    const dirty = page.locator(`[data-tab-id="${active}"] .tab-dirty-indicator`)
    await expect(dirty).toBeVisible()
    const url = page.url()
    const dialog = await openImport(page)
    await expect(dialog.getByRole('button', { name: importButton })).toBeDisabled()
    await dialog.screenshot({ path: info.outputPath('note-import-initial.png') })
    const chooser = page.waitForEvent('filechooser')
    await dialog.getByRole('button', { name: /Choose or drop files|选择或拖入文件/u }).click()
    await (await chooser).setFiles([
      { name: base + '.MD', mimeType: 'text/plain', buffer: Buffer.from(original) },
      { name: related + '.md', mimeType: '', buffer: Buffer.from('# Section\n') },
      { name: 'remove-me.md', mimeType: 'text/markdown', buffer: Buffer.from('remove this file') },
    ])
    await dialog.getByRole('button', { name: /Remove remove-me|移除 remove-me/u }).click()
    await expect(dialog.getByText(related + '-1.md', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('radio', { name: /Keep both|保留两份/u })).toBeChecked()
    await dialog.screenshot({ path: info.outputPath('note-import-conflict.png') })
    const submit = dialog.getByRole('button', { name: importButton })
    const apply = page.waitForResponse(response => response.url().endsWith('/api/note-import/apply'))
    await submit.click()
    expect((await apply).ok()).toBe(true)
    await expect(dialog).toBeHidden()
    await expect(treeRow(page, 'folder', 'inbox')).toBeFocused()
    expect(page.url()).toBe(url)
    await expect(dirty).toBeVisible()
    await expect(page.locator('.monaco-editor .view-lines')).toContainText('NOT_SAVED_DURING_IMPORT')

    if (!await treeRow(page, 'file', 'inbox/' + base).isVisible()) {
      await treeRow(page, 'folder', 'inbox').locator(':scope > .row-line .chevron').click()
    }
    const imported = treeRow(page, 'file', 'inbox/' + base)
    await expect(imported).toContainText('Round trip 中文 🚀')
    const detail = await (await request.get('/api/posts/inbox/' + base)).json()
    expect(detail.metadata).toMatchObject({ title: 'Round trip 中文 🚀', tags: ['Java', '并发'], summary: 'Original summary' })
    const expected = original.replace('./' + related + '.md', './' + related + '-1.md')
    expect(detail.raw).toBe(expected)
    expect((await (await request.get('/api/posts/inbox/' + related)).json()).raw).toBe(external.raw)
    await imported.locator(':scope > .row-line').click({ button: 'right' })
    const download = page.waitForEvent('download')
    await chooseDocumentExport(page, 'markdown')
    expect(await readFile((await (await download).path())!, 'utf8')).toBe(expected)
    expect(page.url()).toBe(url)
  } finally {
    for (const file of files) await request.delete('/api/posts/' + file)
  }
})

test('accepts drops, handles stale and failed plans, and applies Skip without overwriting', async ({ page, request }) => {
  const id = randomUUID().slice(0, 8)
  const base = 'drop-' + id
  const kept = base + '-new'
  const paths = ['archive/' + base, 'archive/' + kept]
  try {
    await gotoVaultReady(page)
    const dialog = await openImport(page, 'archive')
    const transfer = await page.evaluateHandle(([name, extra]) => {
      const data = new DataTransfer()
      data.items.add(new File(['# Existing name'], name + '.md'))
      data.items.add(new File(['# Dropped note'], extra + '.md'))
      return data
    }, [base, kept])
    await dialog.getByTestId('note-import-drop').dispatchEvent('drop', { dataTransfer: transfer })
    await transfer.dispose()
    const submit = dialog.getByRole('button', { name: importButton })
    await expect(submit).toBeEnabled()
    const original = await createDoc(request, paths[0]!, '# Created after preview', [])
    await submit.click()
    await expect(dialog.getByRole('alert')).toContainText(/preview expired|预检已过期/u)
    const skip = dialog.getByRole('radio', { name: /Skip conflicts|跳过冲突文件/u })
    await dialog.getByText(/^(Skip conflicts|跳过冲突文件)$/u).click()
    await expect(skip).toBeChecked()
    await expect(dialog.getByText(/Will be skipped|将跳过/u)).toBeVisible()
    await expect(submit).toBeEnabled()
    await page.route('**/api/note-import/apply', route => route.fulfill({ status: 500, json: { code: 'write-failed' } }), { times: 1 })
    await submit.click()
    await expect(dialog.getByRole('alert')).toContainText(/could not complete|导入未完成/u)
    await submit.click()
    await expect(dialog).toBeHidden()
    expect((await (await request.get('/api/posts/' + paths[0])).json()).raw).toBe(original.raw)
    expect((await (await request.get('/api/posts/' + paths[1])).json()).raw).toBe('# Dropped note')
  } finally {
    for (const path of paths) await request.delete('/api/posts/' + path)
  }
})

test('adds more files and retries a lost response without reimporting a committed batch', async ({ page, request }) => {
  const seed = 'resume-' + randomUUID().slice(0, 8)
  const names = [seed, seed + '-extra']
  const paths = names.map(name => 'inbox/' + name)
  const inputFile = (name: string) => ({ name: name + '.md', mimeType: 'text/plain', buffer: Buffer.from('# ' + name) })
  try {
    await gotoVaultReady(page)
    const dialog = await openImport(page)
    await dialog.locator('input[type=file]').setInputFiles(inputFile(names[0]!))
    const secondChooser = page.waitForEvent('filechooser')
    await dialog.getByRole('button', { name: /Add files|添加文件/u }).click()
    await (await secondChooser).setFiles(inputFile(names[1]!))
    const submit = dialog.getByRole('button', { name: importButton })
    await expect(submit).toBeEnabled()
    await page.route('**/api/note-import/apply', async route => {
      const committed = await route.fetch()
      expect(committed.ok()).toBe(true)
      await route.abort('connectionreset')
    }, { times: 1 })
    await submit.click()
    await expect(dialog.getByRole('alert')).toContainText(/No result was received|未收到结果/u)
    const first = await (await request.get('/api/posts/' + paths[0])).json()
    await submit.click()
    await expect(dialog).toBeHidden()
    const second = await (await request.get('/api/posts/' + paths[0])).json()
    expect(second.metadata.id).toBe(first.metadata.id)
    expect((await request.get('/api/posts/' + paths[1])).ok()).toBe(true)
    for (const path of paths) expect((await request.get('/api/posts/' + path + '-1')).status()).toBe(404)
  } finally {
    for (const path of paths) await request.delete('/api/posts/' + path)
  }
})

test('Escape cancels a pending preflight and restores the folder focus', async ({ page, request }) => {
  const name = 'cancel-import-' + randomUUID().slice(0, 8)
  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const intercepted = new Promise<void>(resolve => { entered = resolve })
  await page.route('**/api/note-import/preview', async route => {
    entered()
    await gate
    await route.abort()
  })
  try {
    await gotoVaultReady(page)
    const dialog = await openImport(page)
    await dialog.locator('input[type=file]').setInputFiles({ name: name + '.md', mimeType: 'text/plain', buffer: Buffer.from('cancel me') })
    await intercepted
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(treeRow(page, 'folder', 'inbox')).toBeFocused()
    expect((await request.get('/api/posts/inbox/' + name)).status()).toBe(404)
  } finally { release() }
})

test.describe('tablet import', () => {
  test.use({ hasTouch: true, viewport: { width: 820, height: 1050 }, colorScheme: 'dark' })

  test('a touch hold opens the folder menu and the dialog fits both orientations', async ({ page, context }, info) => {
    await page.addInitScript(() => {
      localStorage.setItem('nuvyn.appearance.brand', 'violet')
      localStorage.setItem('nuvyn.theme', 'dark')
    })
    await gotoVaultReady(page)
    await ensureVaultLeftDrawerOpen(page)
    const row = treeRow(page, 'folder', 'literature')
    const line = row.locator(':scope > .row-line')
    const client = await context.newCDPSession(page)
    const bounds = (await line.boundingBox())!
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: Math.round(bounds.x + 60), y: Math.round(bounds.y + bounds.height / 2) }],
    })
    const action = page.locator('.tree-context-menu').getByRole('button', { name: importMenu })
    await expect(action).toBeVisible()
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await action.tap()
    const dialog = dialogFor(page)
    await expect(dialog).toBeVisible()
    for (const [width, height] of [[820, 1050], [1050, 820]]) {
      await page.setViewportSize({ width: width!, height: height! })
      const box = (await dialog.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width!)
      expect(box.y + box.height).toBeLessThanOrEqual(height!)
      expect(await dialog.locator('.note-import-scroll').evaluate(element => getComputedStyle(element).scrollbarWidth)).toBe('none')
    }
    await dialog.screenshot({ path: info.outputPath('note-import-tablet-dark.png') })
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })
})

test('imports a real Markdown Bundle through the folder dialog', async ({ page, request }, info) => {
  const { buildMarkdownBundle } = await import('../src/lib/markdownBundle')
  const name = 'bundle-' + randomUUID().slice(0, 8)
  const destination = 'archive/' + name
  const raw = '# Portable Note\n\n从 Bundle 导入。\n'
  const { zip } = await buildMarkdownBundle({
    path: 'inbox/' + name, raw, title: 'Portable Note', filename: name + '.md',
  }, {
    notePaths: [], read: async () => { throw Error('unexpected resource') }, board: async () => { throw Error('unexpected Board') },
  }, new AbortController().signal)
  const bundle = { name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) }
  try {
    await gotoVaultReady(page)
    const dialog = await openImport(page, 'archive')
    const picker = dialog.locator('input[type=file]')
    await picker.setInputFiles([bundle, { name: 'extra.md', mimeType: 'text/markdown', buffer: Buffer.from('# Extra') }])
    await expect(dialog.getByRole('alert')).toContainText(/Select one bundle|每次只能选择一个 Bundle/u)
    await expect(dialog.getByRole('button', { name: importButton })).toBeDisabled()
    await picker.setInputFiles(bundle)
    await expect(dialog.getByText('Portable Note', { exact: true })).toBeVisible()
    await expect(dialog.getByText(/Documents: 1 · Resources: 0|1 篇文档 · 0 个资源/u)).toBeVisible()
    await dialog.screenshot({ path: info.outputPath('note-bundle-import-preview.png') })
    const apply = page.waitForResponse(response => response.url().endsWith('/api/note-import/bundle-apply'))
    await dialog.getByRole('button', { name: importButton }).click()
    expect((await apply).ok()).toBe(true)
    await expect(dialog).toBeHidden()
    await expect(treeRow(page, 'folder', 'archive')).toBeFocused()
    const detail = await (await request.get('/api/posts/' + destination)).json()
    expect(detail.raw).toBe(raw)
  } finally { await request.delete('/api/posts/' + destination) }
})
