import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'
import { chooseDocumentExport } from './helpers/document-export'
import { CURRENT_BOARD_SCENE_VERSION } from '../shared/boardProtocol'
import type { IntegrityScanEvent } from '../shared/knowledgeIntegrity'

async function menu(page: Page, path: string) {
  const row = page.locator(`[data-tree-key="file:${path}"]`)
  if (!await row.isVisible()) {
    await page.locator(`[data-tree-key="folder:${path.split('/')[0]}"] > .row-line .chevron`).click()
  }
  await expect(row).toBeVisible()
  await row.locator(':scope > .row-line').click({ button: 'right' })
  return row
}

async function scan(request: APIRequestContext, paths: string[]) {
  const response = await request.post('/api/note/knowledge-integrity')
  expect(response.ok()).toBe(true)
  const summary = (await response.text()).trim().split('\n').map(line => JSON.parse(line) as IntegrityScanEvent).at(-1)
  expect(summary?.type).toBe('report')
  if (!summary || summary.type !== 'report') throw new Error('Missing integrity report')
  return summary.report.issues.filter(issue => paths.includes(issue.source.path) && issue.severity === 'error')
}

test('scans, moves a real Note, then exports a verified dependency ZIP without saving the live buffer', async ({ page, request }, info) => {
  const slug = 'bundle-' + randomUUID().slice(0, 8)
  const root = 'inbox/' + slug
  const moved = 'archive/' + slug
  const part = root + '-part'
  const deep = root + '-deep'
  const navigation = root + '-unbundled'
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')
  const uploaded = await request.post('/api/note/images', { headers: { Origin: process.env.NUVYN_PUBLIC_ORIGIN! },
    multipart: { image: { name: slug + '.png', mimeType: 'image/png', buffer: png } },
  })
  expect(uploaded.status()).toBe(201)
  const image = await uploaded.json() as { path: string }
  const board = await request.post('/api/board', { data: { title: 'Bundle Board' } })
  expect(board.status()).toBe(201)
  const boardId = (await board.json()).metadata.id as string
  const boardPath = '/api/board/' + boardId
  const created: string[] = []
  const snippetName = slug + '.java'
  const snippet = '\uFEFF// retained bytes\r\nclass Test {}\r\n// end\r\n'
  const codePath = join(process.env.NUVYN_DRAFT_E2E_VAULT!, 'inbox', snippetName)
  try {
    const scene = await request.put(boardPath + '/scene', { data: {
      engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0,
      scene: { persistentAppState: {}, assetRefs: [], engineData: { fileMap: {}, elements: [{
        id: 'bundle-box', type: 'rectangle', x: 0, y: 0, width: 200, height: 100, angle: 0,
        strokeColor: '#1e1e1e', backgroundColor: '#a5d8ff', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid',
        roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1,
        isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
      }] } },
    } })
    expect(scene.status()).toBe(200)
    const boardBefore = await (await request.get(boardPath + '/preview')).json()
    await mkdir(join(process.env.NUVYN_DRAFT_E2E_VAULT!, 'inbox'), { recursive: true })
    await writeFile(codePath, snippet)
    await createDoc(request, navigation, '# Not a dependency', created)
    await createDoc(request, deep, '![Deep](@/' + image.path + ')\n', created)
    await createDoc(request, part, '<!--@include: ./' + slug + '-deep.md-->\n', created)
    await createDoc(request, root, [
      '# Bundle fixture', '', '[Open][picture] ![Image][picture]', '',
      '[picture]: @/' + image.path + ' "Diagram title"', '',
      '[[./' + slug + '-unbundled]]', '',
      '<!--@include: ./' + slug + '-part.md-->', '',
      '<<< ./' + snippetName + '{2-2}', '', '![Board](board:' + boardId + ')',
      '', '![Remote](https://bundle-fixture.example/never-fetched.png)', '',
    ].join('\n'), created)
    expect(await scan(request, [root, part, deep])).toEqual([])
    const relocate = await request.patch('/api/posts/' + root, { data: { targetPath: moved, updateReferences: true } })
    expect(relocate.ok(), await relocate.text()).toBe(true)
    created.push(moved)
    expect(await scan(request, [moved, part, deep])).toEqual([])
    const saved = await (await request.get('/api/posts/' + moved)).json() as { raw: string }
    expect(saved.raw).toContain('../inbox/' + slug + '-part.md')
    const dependencyBefore = await (await request.get('/api/posts/' + part)).json()
    let external = 0
    await page.route('https://bundle-fixture.example/**', async route => { external += 1; await route.abort() })
    await page.route('**/api/posts/' + moved, route => route.request().method() === 'PUT' ? route.abort() : route.continue())
    await gotoVaultReady(page)
    await openDoc(page, moved)
    await page.locator('.editor-pane .monaco-editor .view-lines').click({ position: { x: 40, y: 12 } })
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('UNSAVED_BUNDLE_中文')
    const dirty = page.locator(`[data-tab-id="${moved}"] .tab-dirty-indicator`)
    await expect(dirty).toBeVisible()
    const sourceUrl = page.url()
    const row = await menu(page, moved)
    await page.locator('.tree-context-menu').getByRole('button', { name: /^(Export document|导出文档)$/u }).click()
    const dialog = page.locator('.document-export-dialog')
    await expect(dialog.getByRole('radio', { name: 'Markdown (.md)', exact: true })).toBeChecked()
    const bundle = dialog.getByText('Markdown Bundle (.zip)', { exact: true })
    await bundle.click()
    await expect(dialog.getByRole('radio', { name: 'Markdown Bundle (.zip)', exact: true })).toBeChecked()
    await dialog.screenshot({ path: process.env.NUVYN_BUNDLE_SCREENSHOT ?? info.outputPath('bundle-format.png'), animations: 'disabled' })
    const next = page.waitForEvent('download')
    await dialog.getByRole('button', { name: /^(Export|导出)$/u, exact: true }).click()
    const download = await Promise.race([next, page.getByText(/导出失败|无法.*(导出|重写)|Document export failed|cannot be|could not/i).last().waitFor().then(() => { throw new Error('Expected completed Bundle ZIP') })])
    expect(download.suggestedFilename()).toBe(slug + '.zip')
    const bytes = await readFile((await download.path())!)
    const zip = unzipSync(bytes)
    const manifest = JSON.parse(Buffer.from(zip['manifest.json']!).toString('utf8'))
    expect(manifest).toMatchObject({ entry: 'vault/' + moved + '.md', rootSnapshot: 'editor',
      unbundledNavigation: [expect.objectContaining({ target: expect.stringContaining(slug + '-unbundled') })],
      warnings: [
        'External images are not bundled and may need network access.',
        'Include and Snippet directives require a compatible Markdown reader.',
        'Some Note links point to missing or unpackaged targets.',
      ],
    })
    expect(Buffer.from(zip['README.md']!).toString('utf8')).toContain(`Start with: [${slug}.md](${manifest.entry}).`)
    expect(Object.keys(zip).sort()).toEqual([
      'README.md', 'boards/' + boardId + '.svg', 'manifest.json', 'vault/' + moved + '.md', 'vault/' + image.path,
      'vault/' + deep + '.md', 'vault/' + part + '.md', 'vault/inbox/' + snippetName,
    ].sort())
    const text = Buffer.from(zip[manifest.entry]!).toString('utf8')
    expect(text).toContain('UNSAVED_BUNDLE_中文')
    expect(text).toContain('[picture]: ../' + image.path + ' "Diagram title"')
    expect(text).toContain('![Board](../../boards/' + boardId + '.svg)')
    expect(Buffer.from(zip['vault/' + image.path]!)).toEqual(png)
    expect(Buffer.from(zip['vault/inbox/' + snippetName]!).toString('utf8')).toBe(snippet)
    expect(Buffer.from(zip['boards/' + boardId + '.svg']!).toString('utf8')).toContain('<svg')
    for (const asset of manifest.resources) {
      const packaged = zip[asset.bundlePath]!
      expect(packaged.length).toBe(asset.bytes)
      expect(createHash('sha256').update(packaged).digest('hex')).toBe(asset.sha256)
    }
    expect(external).toBe(0)
    expect((await (await request.get('/api/posts/' + moved)).json()).raw).toBe(saved.raw)
    expect(await (await request.get('/api/posts/' + part)).json()).toEqual(dependencyBefore)
    expect(await (await request.get(boardPath + '/preview')).json()).toEqual(boardBefore)
    expect(await readFile(codePath, 'utf8')).toBe(snippet)
    await expect(dirty).toBeVisible()
    await expect(row).toBeFocused()
    expect(page.url()).toBe(sourceUrl)
  } finally {
    await unlink(codePath).catch(() => {})
    await request.delete(boardPath)
    await cleanupCreatedPaths(request, created)
  }
})

test('exports the required Include without binding an ambiguous WikiLink to its only packaged candidate', async ({ page, request }) => {
  const slug = 'bundle-ambiguous-' + randomUUID().slice(0, 8)
  const path = 'inbox/' + slug
  const included = 'archive/' + slug + '-shared'
  const other = 'literature/' + slug + '-shared'
  const target = slug + '-shared'
  const raw = `[[${target}#overview|Reference]]\n\n<!--@include: @/${included}.md-->\n`
  const created: string[] = []
  try {
    await createDoc(request, included, '## Overview\n', created)
    await createDoc(request, other, '## Other\n', created)
    await createDoc(request, path, raw, created)
    await gotoVaultReady(page)
    await menu(page, path)
    const next = page.waitForEvent('download')
    await chooseDocumentExport(page, 'bundle')
    const zip = unzipSync(await readFile((await (await next).path())!))
    expect(Buffer.from(zip['vault/' + path + '.md']!).toString('utf8')).toBe(
      `[[@/nuvyn-unbundled/${target}#overview|Reference]]\n\n<!--@include: ../${included}.md-->\n`,
    )
    expect(Buffer.from(zip['vault/' + included + '.md']!).toString('utf8')).toBe('## Overview\n')
    expect(Object.keys(zip).sort()).toEqual(['README.md', 'manifest.json', 'vault/' + included + '.md', 'vault/' + path + '.md'])
    const manifest = JSON.parse(Buffer.from(zip['manifest.json']!).toString('utf8'))
    expect(manifest.unbundledNavigation).toEqual([{ sourcePath: path + '.md', line: 1, target }])
    expect(manifest.warnings).toContain('Some ambiguous Note links were left unresolved to avoid linking to the wrong Note.')
    expect((await (await request.get('/api/posts/' + path)).json()).raw).toBe(raw)
  } finally {
    await cleanupCreatedPaths(request, created)
  }
})

test('refuses a resource changed during export, leaves the chooser open and succeeds on retry', async ({ page, request }) => {
  const slug = 'bundle-retry-' + randomUUID().slice(0, 8)
  const path = 'inbox/' + slug
  const snippetName = slug + '.ts'
  const codePath = join(process.env.NUVYN_DRAFT_E2E_VAULT!, 'inbox', snippetName)
  await createDoc(request, path, '<<< ./' + snippetName, [])
  await writeFile(codePath, 'const before = true;\n')
  const downloaded: string[] = []
  let verified = 0
  page.on('download', download => downloaded.push(download.suggestedFilename()))
  await page.route('**/api/markdown-resources?*', async route => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('path') === 'inbox/' + snippetName && params.has('verify') && verified++ === 0) {
      await writeFile(codePath, 'const after = true;\n')
    }
    await route.continue()
  })
  try {
    await gotoVaultReady(page)
    await menu(page, path)
    await chooseDocumentExport(page, 'bundle')
    const dialog = page.locator('.document-export-dialog')
    await expect(page.getByText(/导出期间资源发生变化|A resource changed during export/)).toBeVisible()
    await expect(dialog).toBeVisible()
    expect(downloaded).toEqual([])
    const next = page.waitForEvent('download')
    await dialog.getByRole('button', { name: /^(Export|导出)$/u, exact: true }).click()
    const zip = unzipSync(await readFile((await (await next).path())!))
    expect(Buffer.from(zip['vault/inbox/' + snippetName]!).toString('utf8')).toBe('const after = true;\n')
    expect(verified).toBe(2)
  } finally {
    await request.delete('/api/posts/' + path)
    await unlink(codePath).catch(() => {})
  }
})

test('keeps the format chooser usable on tablets and cancels an in-flight Bundle without a download', async ({ page, request }) => {
  const slug = 'bundle-cancel-' + randomUUID().slice(0, 8)
  const path = 'inbox/' + slug
  await createDoc(request, path, '<<< ./' + slug + '.ts', [])
  let attempted = false
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  let downloads = 0
  page.on('download', () => { downloads += 1 })
  await page.route('**/api/markdown-resources?*', async route => {
    if (new URL(route.request().url()).searchParams.get('path') !== 'inbox/' + slug + '.ts') return route.continue()
    attempted = true
    await wait
    await route.abort().catch(() => {})
  })
  try {
    await gotoVaultReady(page)
    const row = await menu(page, path)
    await chooseDocumentExport(page, 'bundle')
    const dialog = page.locator('.document-export-dialog')
    await expect.poll(() => attempted).toBe(true)
    await dialog.getByRole('button', { name: /^(Cancel|取消)$/u }).click()
    release()
    await expect(dialog).toHaveCount(0)
    await expect(row).toBeFocused()
    expect(downloads).toBe(0)

    await menu(page, path)
    await page.locator('.tree-context-menu').getByRole('button', { name: /^(Export document|导出文档)$/u }).click()
    for (const [width, height, mode, brand] of [
      [820, 1180, 'light', 'ink'], [1180, 820, 'dark', 'violet'],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.evaluate(async ({ mode, brand }) => {
        const { useTheme } = await import('/src/composables/useTheme.ts')
        useTheme().set(mode)
        useTheme().setBrandTheme(brand)
      }, { mode, brand })
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode)
      await expect(dialog.getByRole('radio')).toHaveCount(4)
      const bounds = await dialog.boundingBox()
      expect(bounds!.width).toBeLessThanOrEqual(441)
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.y).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  } finally {
    release()
    await request.delete('/api/posts/' + path)
  }
})

test('does not download a browser-buildable Bundle that exceeds importer GIF limits, but allows retry', async ({ page, request }) => {
  const path = 'inbox/bundle-budget-' + randomUUID().slice(0, 8)
  const smallGif = Buffer.from('R0lGODlhAwACAPAAAAAA/wAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAwACAAACAoRfACH5BAAAAAAALAAAAAADAAIAgP8AAAAAAAIChF8AOw==', 'base64')
  const first = smallGif.indexOf(0x2c), second = smallGif.indexOf(0x2c, first + 1)
  const animation = Buffer.concat([smallGif.subarray(0, first), ...Array(257).fill(smallGif.subarray(second, -1)), smallGif.subarray(-1)])
  const overBudget = '![Animation](data:image/gif;base64,' + animation.toString('base64') + ')\n'
  const valid = '# Now exportable\n\n![Animation](data:image/gif;base64,' + smallGif.toString('base64') + ')\n'
  await createDoc(request, path, overBudget, [])
  const checks: number[] = []
  page.on('response', response => { if (response.url().endsWith('/api/note-bundle-export/validate')) checks.push(response.status()) })
  let downloads = 0
  page.on('download', () => downloads++)
  try {
    await gotoVaultReady(page)
    await menu(page, path)
    await chooseDocumentExport(page, 'bundle')
    const dialog = page.locator('.document-export-dialog')
    await expect.poll(() => checks).toEqual([413])
    await expect(page.getByText(/导出内容超出资源上限|The export exceeds the resource limits/u)).toBeVisible()
    await expect(dialog).toBeVisible()
    expect(downloads).toBe(0)
    const saving = await request.put('/api/posts/' + path, { data: { raw: valid, baseRaw: overBudget } })
    expect(saving.ok(), await saving.text()).toBe(true)

    let unblock!: () => void
    const delay = new Promise<void>(resolve => { unblock = resolve })
    let validationStarted = false
    await page.route('**/api/note-bundle-export/validate', async route => {
      validationStarted = true
      await delay
      await route.continue().catch(() => {})
    }, { times: 1 })
    try {
      await dialog.getByRole('button', { name: /^(Export|导出)$/u, exact: true }).click()
      await expect.poll(() => validationStarted).toBe(true)
      await dialog.getByRole('button', { name: /^(Cancel|取消)$/u }).click()
      await expect(dialog).toHaveCount(0)
      expect(downloads).toBe(0)
    } finally { unblock() }

    await menu(page, path)
    const next = page.waitForEvent('download')
    await chooseDocumentExport(page, 'bundle')
    const archive = unzipSync(await readFile((await (await next).path())!))
    expect(Buffer.from(archive['vault/' + path + '.md']!).toString('utf8')).toBe(valid)
    expect(checks).toContain(204)
  } finally { await request.delete('/api/posts/' + path) }
})
