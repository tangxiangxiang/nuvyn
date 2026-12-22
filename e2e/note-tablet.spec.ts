import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import nodePath from 'node:path'
import type { Page, APIRequestContext } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, expectNoteRoute } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen, toggleNotePanel } from './helpers/workspace-navigation'
import { CURRENT_BOARD_SCENE_VERSION } from '../shared/boardProtocol'

test.use({ hasTouch: true })

const tab = (page: Page, path: string) => page.locator(`[role="tab"][data-tab-id="${path}"]`)

async function ensureLeftDrawerOpen(page: Page) {
  await ensureVaultLeftDrawerOpen(page)
}

async function toggleLeftPanel(page: Page) {
  await toggleNotePanel(page, 'left')
}

async function toggleRightPanel(page: Page) {
  await toggleNotePanel(page, 'right')
}

async function expectPanelOpen(page: Page, side: 'left' | 'right', open: boolean) {
  const panel = side === 'left' ? page.locator('.file-tree') : page.locator('.right-rail')
  if (open) await expect(panel).toBeVisible()
  else await expect(panel).toBeHidden()
}

async function selectFileTreeDocument(page: Page, path: string) {
  await ensureLeftDrawerOpen(page)
  const row = page.locator(`[data-tree-key="file:${path}"] > .row-line`)
  if (!await row.isVisible()) await page.locator('[data-tree-key="folder:inbox"] > .row-line').tap()
  await row.tap()
}

async function seed(request: APIRequestContext) {
  const id = randomUUID().slice(0, 8)
  const paths = [`inbox/tablet-a-${id}`, `inbox/tablet-b-${id}`]
  const created: string[] = []
  const raw = [
    '# Tablet reading', '', `[[${paths[1]}#destination|Next note]]`, '',
    `| ${Array.from({ length: 24 }, (_, i) => `Column ${i}`).join(' | ')} |`,
    `| ${Array(24).fill('---').join(' | ')} |`,
    `| ${Array(24).fill('Wide cell content').join(' | ')} |`, '',
    '```text', 'wide '.repeat(150), '```', '',
    '![Image](/logo-48.png)', '',
    '::: details Touch details', '', 'Details content', '', ':::', '',
    '::: code-group', '```ts [One]', 'const one = 1', '```',
    '```js [Two]', 'const two = 2', '```', ':::', '',
    '## Middle', '', 'Paragraph\n\n'.repeat(40), '## Destination', '', 'Target content',
  ].join('\n')
  await createDoc(request, paths[0]!, raw, created)
  await createDoc(request, paths[1]!, '# Second note\n\n## Destination\n\nLinked target', created)
  return { paths, async cleanup() { for (const path of created) await request.delete(`/api/posts/${path}`) } }
}

async function read(page: Page, path: string) {
  await page.goto(`/note/${path}`)
  const width = page.viewportSize()!.width
  if (width < 1200) {
    await expect(page.locator('.editor-tabs-shell')).toHaveCount(0)
    await expect(page.locator('.editor-area')).toHaveClass(/is-no-tab-strip/)
  } else {
    await expect(tab(page, path)).toHaveAttribute('aria-selected', 'true')
  }
  if (!await page.locator('.reading-pane').isVisible()) await page.getByTestId('view-toggle').click()
  await expect(page.locator('.reading-pane h1')).toBeVisible()
}

async function noPageOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

for (const [width, height] of [[320, 740], [390, 844], [430, 932], [600, 900], [601, 900], [768, 1024], [820, 1180], [899, 900], [900, 900], [1024, 768], [1180, 820], [1199, 900], [1200, 900], [1440, 900]]) {
  test(`Note viewport boundary ${width}x${height}`, async ({ page, request }) => {
    await page.setViewportSize({ width: width!, height: height! })
    const f = await seed(request)
    try {
      await read(page, f.paths[0]!)
      const note = page.getByTestId('mobile-workspace-selector')
      if (width! < 1200) {
        await expect(note).toBeVisible()
        await expect(note).toHaveText('笔记')
        await expect(page.locator('.scope-chip, .workspace-board-link')).toHaveCount(0)
        await expect(page.locator('.vault')).toHaveClass(/note-tablet-mode/)
        await expect(page.locator('.navbar')).toHaveClass(/note-tablet-nav/)
        if (width! > 600) {
          await expect(note).toHaveCSS('height', '28px')
          await expect(page.locator('.navbar .brand-wordmark')).toBeVisible()
        } else {
          await expect(page.locator('.navbar .brand-wordmark')).toBeHidden()
        }
        // Narrow screens may scroll workspace links, but may not create
        // document-level overflow or displace account/actions.
        await expect(page.locator('.navbar .account-menu-root')).toBeInViewport()
        await noPageOverflow(page)
        await expect(page.locator('.editor-tabs-shell')).toHaveCount(0)
        const editorArea = await page.locator('.editor-area').boundingBox()
        const content = await page.locator('.reading-content').boundingBox()
        expect(content?.y).toBe(editorArea?.y)
        await expectPanelOpen(page, 'left', false)
        await expectPanelOpen(page, 'right', false)
        const before = await page.locator('.editor-area').boundingBox()
        await toggleLeftPanel(page)
        await expect(page.locator('.file-tree')).toBeVisible()
        await expect(page.getByTestId('open-workspace-documents')).toHaveCount(0)
        expect((await page.locator('.editor-area').boundingBox())?.width).toBe(before?.width)
        await toggleRightPanel(page)
        await expectPanelOpen(page, 'left', false)
        await expect(page.locator('.right-rail')).toBeVisible()
        expect((await page.locator('.editor-area').boundingBox())?.width).toBe(before?.width)
        await page.getByTestId('note-tablet-backdrop').click({ position: { x: 10, y: 100 } })
        await expectPanelOpen(page, 'right', false)
        await expect(page.getByTestId('compact-note-actions')).toBeFocused()
        await noPageOverflow(page)
        expect(await page.locator('.vault').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight + 1)).toBe(true)
      } else {
        await expect(page.locator('.vault')).not.toHaveClass(/note-tablet-mode/)
      }
    } finally { await f.cleanup() }
  })
}

for (const viewport of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }]) {
  test(`tablet navigation, TOC, touch content and desktop isolation at ${viewport.width}`, async ({ page, request }, testInfo) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    const f = await seed(request)
    try {
      await read(page, f.paths[0]!)
      const stored = await page.evaluate(() => localStorage.getItem('nuvyn.vault.layout'))
      const desktopColumns = await page.locator('.vault').evaluate((el) => getComputedStyle(el).gridTemplateColumns)
      await page.setViewportSize(viewport)
      await expect(page.locator('.vault')).toHaveClass(/note-tablet-mode/)
      await page.screenshot({ path: testInfo.outputPath('reading.png') })
      await toggleLeftPanel(page)
      await page.screenshot({ path: testInfo.outputPath('left-navigation.png') })
      await page.locator('.activity-bar button').nth(1).tap()
      await expect(page.locator('.tag-panel')).toBeVisible()
      await page.locator('.activity-bar button').nth(2).tap()
      await expect(page.locator('.history-panel')).toBeVisible()
      await page.locator('.activity-bar button').first().tap()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('compact-note-actions')).toBeFocused()
      await toggleRightPanel(page)
      await page.screenshot({ path: testInfo.outputPath('right-outline.png') })
      await page.locator('.toc-panel-link').filter({ hasText: 'Destination' }).tap()
      await expectPanelOpen(page, 'right', false)
      await expect(page.locator('.reading-pane #destination')).toBeInViewport()
      await toggleRightPanel(page)
      await expect(page.locator('.toc-panel-link[aria-current="location"]')).toContainText('Destination')
      await page.keyboard.press('Escape')
      await expectPanelOpen(page, 'right', false)
      await page.locator('.reading-pane').evaluate((el) => { el.scrollTop = 0 })
      await page.locator('summary').filter({ hasText: 'Touch details' }).tap()
      await expect(page.locator('details')).toHaveAttribute('open', '')
      await page.getByRole('tab', { name: 'Two', exact: true }).tap()
      await expect(page.locator('.nuvyn-code-group-panel.is-active')).toContainText('const two')
      await noPageOverflow(page)
      expect(await page.locator('.table-scroll').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
      await page.locator('.reading-pane').evaluate((el) => { el.scrollTop = 0 })
      await page.getByRole('link', { name: 'Next note', exact: true }).tap()
      await expect(page.locator('.reading-pane #destination')).toBeInViewport()
      await selectFileTreeDocument(page, f.paths[0]!)
      await expectPanelOpen(page, 'left', false)
      await expect(page.locator('.reading-pane h1')).toHaveText('Tablet reading')
      await selectFileTreeDocument(page, f.paths[1]!)
      await expect(page.locator('.reading-pane h1')).toHaveText('Second note')
      await ensureLeftDrawerOpen(page)
      await expect(page.getByTestId('open-workspace-documents')).toHaveCount(0)
      await page.locator('.file-tree .search-input').fill(f.paths[0]!.split('/').at(-1)!)
      const row = page.locator(`[data-tree-key="file:${f.paths[0]}"]`)
      if (!await row.isVisible()) await page.locator('[data-tree-key="folder:inbox"] > .row-line').tap()
      await row.locator('.row-line').tap()
      await expect(page.locator('.reading-pane h1')).toHaveText('Tablet reading')
      await expectPanelOpen(page, 'left', false)
      await page.getByTestId('view-toggle').tap()
      await expect(page.locator('.monaco-host')).toBeVisible()
      const editor = await page.locator('.monaco-host').boundingBox()
      expect(editor!.width).toBeGreaterThan(400)
      expect(editor!.height).toBeGreaterThan(200)
      await page.locator('.monaco-host').evaluate((el) => {
        const editor = (el as any).__vueParentComponent.setupState.editor
        ;(window as any).__tabletModel = editor.getModel()
      })
      await toggleLeftPanel(page)
      await expect(page.locator('.file-tree .search-input')).toHaveValue(f.paths[0]!.split('/').at(-1)!)
      await toggleRightPanel(page)
      await page.keyboard.press('Escape')
      expect(await page.locator('.monaco-host').evaluate((el) => (el as any).__vueParentComponent.setupState.editor.getModel() === (window as any).__tabletModel)).toBe(true)
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(page.locator('.vault')).not.toHaveClass(/note-tablet-mode/)
      expect(await page.locator('.vault').evaluate((el) => getComputedStyle(el).gridTemplateColumns)).toBe(desktopColumns)
      expect(await page.evaluate(() => localStorage.getItem('nuvyn.vault.layout'))).toBe(stored)
    } finally { await f.cleanup() }
  })
}

test('tablet hides the open-documents list while retaining desktop tabs and search', async ({ page, request }) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const paths: string[] = []
  const id = randomUUID().slice(0, 8)
  try {
    for (let i = 0; i < 9; i++) await createDoc(request, `inbox/tablet-tabs-${id}-${i}`, `# Tablet ${i}`, paths)
    await read(page, paths[0]!)
    for (const path of paths.slice(1)) {
      const row = page.locator(`[data-tree-key="file:${path}"]`)
      if (!await row.isVisible()) await page.locator('[data-tree-key="folder:inbox"] > .row-line').tap()
      await row.locator('.row-line').tap()
      await expect(tab(page, path)).toHaveAttribute('data-tab-mode', 'preview')
      await expectNoteRoute(page, path)
      await expect(page.locator('.reading-pane h1')).toHaveText('Tablet ' + paths.indexOf(path))
      // The menu closes on external scroll. Let focus and the active tab's
      // scrollIntoView finish before opening it with the keyboard.
      await tab(page, path).focus()
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      await page.keyboard.press('Shift+F10')
      await page.getByRole('menuitem', { name: /固定标签|Pin Tab/ }).click()
      await expect(tab(page, path)).toHaveAttribute('data-tab-mode', 'pinned')
    }
    await expect(page.locator('.editor-tabs-shell [data-tab-id]')).toHaveCount(9)
    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(page.locator('.vault')).toHaveClass(/note-tablet-mode/)
    await expect(page.locator('.editor-tabs-shell')).toHaveCount(0)
    await ensureLeftDrawerOpen(page)
    await expect(page.getByTestId('open-workspace-documents')).toHaveCount(0)
    await selectFileTreeDocument(page, paths[0]!)
    await expectPanelOpen(page, 'left', false)
    await expect(page.locator('.reading-pane h1')).toHaveText('Tablet 0')
    await selectFileTreeDocument(page, paths[1]!)
    await expect(page.locator('.reading-pane h1')).toHaveText('Tablet 1')
    await ensureLeftDrawerOpen(page)
    await page.locator('.nav-search').tap()
    await expect(page.locator('.palette')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.palette')).toHaveCount(0)
    await expectPanelOpen(page, 'left', true)
    await toggleLeftPanel(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.locator('.editor-tabs-shell')).toHaveCount(1)
    await expect(page.locator('.editor-tabs-shell [data-tab-id]')).toHaveCount(9)
    await noPageOverflow(page)
  } finally { for (const path of paths) await request.delete(`/api/posts/${path}`) }
})

test('tablet rich reader retains diagrams, authored Flex, includes, snippets, Board and folding', async ({ page, request }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 768, height: 1024 })
  const vault = nodePath.resolve(process.env.NUVYN_DRAFT_E2E_VAULT!)
  expect(vault.startsWith(`${nodePath.resolve(os.tmpdir())}${nodePath.sep}`)).toBe(true)
  const id = randomUUID().slice(0, 8)
  const codePath = nodePath.join(vault, 'inbox', `tablet-code-${id}.ts`)
  const paths: string[] = []
  let boardId = ''
  try {
    await fs.writeFile(codePath, 'export const tabletSnippet = 42\n')
    const included = `inbox/tablet-include-${id}`
    await createDoc(request, included, '### Included heading\n\nIncluded body\n\n#### Fourth level\n\n- [x] Finished task', paths)
    const createdBoard = await request.post('/api/board', { data: { title: 'Tablet Board' } })
    expect(createdBoard.status()).toBe(201)
    boardId = (await createdBoard.json()).metadata.id
    const board = await (await request.get(`/api/board/${boardId}`)).json()
    const savedBoard = await request.put(`/api/board/${boardId}/scene`, {
      data: {
        expectedRevision: board.sceneRecord.revision, engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        scene: {
          engineData: { elements: [{
            id: 'tablet-box', type: 'rectangle', x: 0, y: 0, width: 400, height: 200,
            angle: 0, strokeColor: '#1e1e1e', backgroundColor: '#a5d8ff', fillStyle: 'solid',
            strokeWidth: 1, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [],
            frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1,
            isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
          }], fileMap: {} },
          persistentAppState: {}, assetRefs: [],
        },
      },
    })
    expect(savedBoard.status()).toBe(200)
    const main = `inbox/tablet-rich-${id}`
    await createDoc(request, main, [
      '# Rich tablet', '', '## Widgets', '',
      '::: flex direction=row mobile=preserve', '',
      '![First](/logo-48.png)', '', '![Second](/logo-48.png)', '', ':::', '',
      '```mermaid', 'graph LR', 'A[Reader] --> B[Navigation]', '```', '',
      '```markmap', '# Reader map', '## Navigation', '```', '',
      `<!--@include: ./tablet-include-${id}.md-->`, '',
      `<<< ./tablet-code-${id}.ts [Tablet snippet]`, '',
      `![Tablet Board](board:${boardId})`,
    ].join('\n'), paths)
    await read(page, main)
    await expect(page.locator('.mermaid-widget')).toHaveAttribute('data-mermaid-state', 'ready', { timeout: 30_000 })
    await expect(page.locator('.markmap-widget-host .markmap-node').first()).toBeAttached({ timeout: 30_000 })
    await expect(page.locator('.article')).toContainText('Included body')
    await expect(page.locator('.article')).toContainText('export const tabletSnippet = 42')
    const flex = page.locator('.nuvyn-flex-mobile-preserve').first()
    await expect(flex).toHaveCSS('flex-direction', 'row')
    await expect(flex.locator('img')).toHaveCount(2)
    await expect(page.locator('.board-embed')).toHaveAttribute('data-board-state', 'ready', { timeout: 30_000 })
    await expect(page.locator('.article input[type="checkbox"]')).toBeDisabled()
    const diagram = page.locator('.mermaid-widget')
    await diagram.evaluate((el) => { (window as any).__tabletDiagram = el })
    await page.locator('#widgets > .nuvyn-fold-toggle').tap()
    await expect(diagram).toBeHidden()
    await page.locator('#widgets > .nuvyn-fold-toggle').tap()
    await expect(diagram).toBeVisible()
    expect(await diagram.evaluate((el) => el === (window as any).__tabletDiagram)).toBe(true)
    await toggleRightPanel(page)
    await page.locator('.toc-panel-link').filter({ hasText: 'Fourth level' }).tap()
    await expect(page.locator('#fourth-level')).toBeInViewport()
    await noPageOverflow(page)
    await page.setViewportSize({ width: 1024, height: 768 })
    await noPageOverflow(page)
  } finally {
    for (const path of paths) await request.delete(`/api/posts/${path}`)
    if (boardId) await request.delete(`/api/board/${boardId}`)
    await fs.rm(codePath, { force: true })
  }
})
