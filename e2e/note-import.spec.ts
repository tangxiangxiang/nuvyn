import { randomUUID } from 'node:crypto'
import { readFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'
import { chooseDocumentExport } from './helpers/document-export'
import { ensureVaultLeftDrawerOpen } from './helpers/workspace-navigation'

const importMenu = /^(Import documents|导入文档)$/u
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

test('imports a real Xiaolai Board preview as an offline Reader image and exports it again', async ({ page, request }, info) => {
  const { buildMarkdownBundle } = await import('../src/lib/markdownBundle')
  const { readNoteBundle } = await import('../server/noteBundleManifest')
  const { sanitizeStaticNoteSvg } = await import('../shared/noteSvg')
  const name = 'board-bundle-' + randomUUID().slice(0, 8)
  const destination = 'archive/' + name
  const boardId = randomUUID()
  const signal = new AbortController().signal
  let imagePath: string | undefined
  await gotoVaultReady(page)
  // The installed distribution contains the exact WOFF2 bytes requested by
  // the real exporter. Serve only those files so the test never uses a CDN.
  const fontRoute = /^https:\/\/esm\.sh\/@excalidraw\/excalidraw@[^/]+\/dist\/prod\/fonts\/Xiaolai\/Xiaolai-Regular-[0-9a-f]+\.woff2$/u
  await page.route(fontRoute, async route => {
    const font = path.posix.basename(new URL(route.request().url()).pathname)
    await route.fulfill({
      path: path.resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts/Xiaolai', font),
      contentType: 'font/woff2',
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  const original = await page.evaluate(async (modulePath) => {
    const { exportChineseBoardFixture } = await import(/* @vite-ignore */ modulePath)
    return await exportChineseBoardFixture()
  }, '/e2e/fixtures/board-bundle-export.ts')
  await page.unroute(fontRoute)
  expect(original).toContain('线程死锁')
  expect(original).toMatch(/@font-face[\s\S]*data:font\/woff2[;,]/u)
  expect(original).toContain('Xiaolai')
  expect((original.match(/<path\b/gu) ?? []).length).toBeGreaterThan(2)
  const output = await buildMarkdownBundle({
    path: 'inbox/' + name, title: '离线白板', filename: name + '.md',
    raw: '# 离线白板\n\n![图示](board:' + boardId + ')\n',
  }, {
    notePaths: [], read: async () => { throw Error('Unexpected Markdown resource') },
    board: async id => {
      expect(id).toBe(boardId)
      return { bytes: Buffer.from(original), revision: 1, verify: async () => true }
    },
  }, signal)
  const dialog = await openImport(page, 'archive')
  try {
    await dialog.locator('input[type=file]').setInputFiles({ name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(output.zip) })
    await expect(dialog.getByText(/Documents: 1 · Resources: 1|1 篇文档 · 1 个资源/u)).toBeVisible()
    const apply = page.waitForResponse(response => response.url().endsWith('/api/note-import/bundle-apply'))
    await dialog.getByRole('button', { name: importButton }).click()
    expect((await apply).ok()).toBe(true)
    await expect(dialog).toBeHidden()
    const importedRow = treeRow(page, 'file', destination)
    if (!await importedRow.isVisible()) {
      await treeRow(page, 'folder', 'archive').locator(':scope > .row-line .chevron').click()
    }
    const detail = await (await request.get('/api/posts/' + destination)).json() as { raw: string }
    imagePath = detail.raw.match(/@\/(attachments\/images\/[a-f0-9-]+\.svg)/u)?.[1]
    expect(imagePath).toBeTruthy()
    expect((await request.get('/api/board/' + boardId)).status()).toBe(404)

    // Permit the app's own origin (it serves the saved SVG) but no external
    // font/CDN requests. Both reference and actual Reader use SVG-as-image.
    const external: string[] = []
    const localOrigin = new URL(page.url()).origin
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === localOrigin) return route.continue()
      external.push(route.request().url())
      return route.abort()
    })
    await importedRow.locator(':scope > .row-line').click()
    await expect(page.locator('[data-tab-id="' + destination + '"]')).toBeVisible()
    if (!await page.locator('.reading-pane .article').isVisible()) await page.getByTestId('view-toggle').click()
    const image = page.locator('.reading-pane .article img[alt="图示"]')
    await expect(image).toBeVisible()
    const normalized = sanitizeStaticNoteSvg(new TextEncoder().encode(original))
    expect(normalized).toBeTruthy()
    const actual = await image.evaluate(async (element: HTMLImageElement, svg) => {
      await element.decode()
      const originalImage = new Image()
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
      try {
        originalImage.src = url
        await originalImage.decode()
        function pixels(image: HTMLImageElement) {
          const canvas = document.createElement('canvas')
          canvas.width = image.naturalWidth
          canvas.height = image.naturalHeight
          const context = canvas.getContext('2d', { willReadFrequently: true })!
          context.drawImage(image, 0, 0)
          return context.getImageData(0, 0, canvas.width, canvas.height).data
        }
        const expected = pixels(originalImage)
        const found = pixels(element)
        let red = 0
        for (let i = 0; i < found.length; i += 4) {
          if (found[i]! > 150 && found[i + 1]! < 100 && found[i + 2]! < 100) red++
        }
        return { equal: found.length === expected.length && found.every((value, i) => value === expected[i]), red }
      } finally { URL.revokeObjectURL(url) }
    }, new TextDecoder().decode(normalized!))
    expect(actual.equal).toBe(true)
    expect(actual.red).toBeGreaterThan(20)
    expect(external).toEqual([])
    await image.screenshot({ path: info.outputPath('imported-xiaolai-board.png') })

    const download = page.waitForEvent('download')
    await importedRow.locator(':scope > .row-line').click({ button: 'right' })
    await chooseDocumentExport(page, 'bundle')
    const again = await readNoteBundle(await readFile((await (await download).path())!), signal)
    expect([...again.resources.values()].find(resource => resource.path.endsWith('.svg'))?.kinds).toEqual(new Set(['image']))
  } finally {
    await request.delete('/api/posts/' + destination)
    if (imagePath) {
      await unlink(path.join(process.env.NUVYN_DRAFT_E2E_VAULT!, imagePath)).catch(() => {})
    }
  }
})

test('imports numeric SVGs unchanged in meaning and reports invalid Bundle resources safely', async ({ page, request }) => {
  const { createHash } = await import('node:crypto')
  const { unzipSync, zipSync } = await import('fflate')
  const { buildMarkdownBundle } = await import('../src/lib/markdownBundle')
  const { sanitizeStaticNoteSvg } = await import('../shared/noteSvg')
  const name = 'svg-numeric-' + randomUUID().slice(0, 8)
  const destination = 'archive/' + name
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red" fill-opacity=".07"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" style="fill:blue;fill-opacity:.19;stroke-opacity:.55" opacity=".22"/></svg>',
  ]
  const raw = '# Numeric SVG fixture\n\nBody is preserved.\n\n![First](@/attachments/diagram-01.svg)\n\n![Second](@/attachments/diagram-02.svg)\n'
  const { zip, manifest } = await buildMarkdownBundle({ path: 'inbox/' + name, raw, title: 'Numeric SVG fixture', filename: name + '.md' }, {
    notePaths: [],
    read: async ({ path }) => ({ content: Buffer.from(svg[path.endsWith('01.svg') ? 0 : 1]!), verify: async () => true }),
    board: async () => { throw Error('Unexpected Board') },
  }, new AbortController().signal)
  const asset = 'vault/attachments/diagram-01.svg'
  const invalid = Buffer.from(svg[0]!.replace('fill-opacity=".07"', 'fill-opacity="1.1"'))
  const files = { ...unzipSync(zip), [asset]: invalid }
  const invalidSvgZip = zipSync({ ...files, 'manifest.json': Buffer.from(JSON.stringify({
    ...manifest,
    resources: manifest.resources.map(entry => entry.bundlePath !== asset ? entry : {
      ...entry, bytes: invalid.byteLength, sha256: createHash('sha256').update(invalid).digest('hex'),
    }),
  })) })
  const importedImages: string[] = []
  try {
    await gotoVaultReady(page)
    const dialog = await openImport(page, 'archive')
    const picker = dialog.locator('input[type=file]')
    const submit = dialog.getByRole('button', { name: importButton })
    const choose = (bytes: Uint8Array) => picker.setInputFiles({ name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) })
    const remove = () => dialog.getByRole('button', { name: /^(Remove|移除) /u }).click()
    const alert = dialog.getByRole('alert')

    await choose(invalidSvgZip)
    await expect(alert).toContainText(/An SVG image is invalid|包内 SVG 图片无效/u)
    await expect(alert).toContainText(asset)
    await expect(alert).toContainText('fill-opacity')
    await expect(submit).toBeDisabled()
    const retry = page.waitForResponse(response => response.url().endsWith('/api/note-import/bundle-preview'))
    await alert.getByRole('button', { name: /Check again|重新检查/u }).click()
    expect((await retry).status()).toBe(422)
    await expect(alert).toContainText('fill-opacity')
    await remove()

    await choose(zipSync(files))
    await expect(alert).toContainText(/SHA-256/u)
    await expect(alert).not.toContainText('fill-opacity')
    await expect(submit).toBeDisabled()
    expect((await request.get('/api/posts/' + destination)).status()).toBe(404)
    await remove()

    await page.route('**/api/note-import/bundle-preview', route => route.fulfill({ status: 500, json: {
      code: 'unexpected', error: '/app/private/trace.js',
      details: { kind: 'svg', resource: '/app/private/trace.js', attribute: 'fill-opacity' },
    } }), { times: 1 })
    await choose(zip)
    await expect(alert).toContainText(/could not be imported safely|无法安全导入此 Bundle/u)
    await expect(alert).not.toContainText('/app/private')
    await expect(submit).toBeDisabled()
    await alert.getByRole('button', { name: /Check again|重新检查/u }).click()
    await expect(submit).toBeEnabled()

    const apply = page.waitForResponse(response => response.url().endsWith('/api/note-import/bundle-apply'))
    await submit.click()
    expect((await apply).ok()).toBe(true)
    await expect(dialog).toBeHidden()
    const detail = await (await request.get('/api/posts/' + destination)).json() as { raw: string }
    importedImages.push(...Array.from(detail.raw.matchAll(/@\/(attachments\/images\/[a-f0-9-]+\.svg)/gu), match => match[1]!))
    expect(importedImages).toHaveLength(2)
    expect(new Set(importedImages).size).toBe(2)
    expect(detail.raw).toBe(raw.replace('attachments/diagram-01.svg', importedImages[0]!).replace('attachments/diagram-02.svg', importedImages[1]!))
    for (const [index, pathName] of importedImages.entries()) {
      const saved = await readFile(path.join(process.env.NUVYN_DRAFT_E2E_VAULT!, pathName))
      expect(saved).toEqual(Buffer.from(sanitizeStaticNoteSvg(Buffer.from(svg[index]!))))
    }
    await openDoc(page, destination)
    if (!await page.locator('.reading-pane .article').isVisible()) await page.getByTestId('view-toggle').click()
    for (const alt of ['First', 'Second']) {
      const image = page.locator(`.reading-pane .article img[alt="${alt}"]`)
      await expect(image).toBeVisible()
      expect(await image.evaluate(async (el: HTMLImageElement) => {
        await el.decode()
        return [el.naturalWidth, el.naturalHeight]
      })).toEqual([16, 16])
    }
  } finally {
    await request.delete('/api/posts/' + destination)
    for (const image of importedImages) await unlink(path.join(process.env.NUVYN_DRAFT_E2E_VAULT!, image)).catch(() => {})
  }
})
