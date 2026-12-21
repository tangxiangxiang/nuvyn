import { randomUUID } from 'node:crypto'
import type { Page, APIRequestContext } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady, expectNoteRoute } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen } from './helpers/workspace-navigation'

const tab = (page: Page, path: string) => page.locator(`[data-tab-id="${path}"]`)
const noteTabs = (page: Page) => page.locator('.tabs [data-tab-mode]')
const host = (page: Page) => page.locator('.monaco-host')

async function row(page: Page, path: string) {
  if (await page.locator('.vault.note-tablet-mode').count()) await ensureVaultLeftDrawerOpen(page)
  const folder = page.locator('[data-tree-key="folder:inbox"]')
  if (!(await page.locator(`[data-tree-key="file:${path}"]`).isVisible())) await folder.locator(':scope > .row-line').click()
  return page.locator(`[data-tree-key="file:${path}"] > .row-line`)
}

async function fixture(request: APIRequestContext) {
  const id = randomUUID().slice(0, 8)
  const paths = Object.fromEntries(['a', 'b', 'c', 'd'].map((name) => [name, `inbox/preview-${name}-${id}`])) as Record<'a' | 'b' | 'c' | 'd', string>
  const bodyQuery = `cobaltneedle${id}`
  const bodies = {
    a: `# Alpha\n\n[[${paths.b}#preview-section|Wiki target]]\n\n[Relative target](./preview-b-${id}.md#preview-section)`,
    b: `# Beta\n\n${'Paragraph\n\n'.repeat(25)}## Preview section\n\nTARGET CONTENT`,
    c: '# Gamma\n\nOriginal C',
    d: `# Delta\n\n${'A sentence with ordinary note content. '.repeat(40)}\n\nThe indexed body contains ${bodyQuery} after the introductory paragraphs.`,
  }
  for (const name of ['a', 'b', 'c', 'd'] as const) await createDoc(request, paths[name], bodies[name], [])
  return { paths, bodies, bodyQuery, async cleanup() { for (const path of Object.values(paths)) await request.delete(`/api/posts/${path}`) } }
}

async function append(page: Page, text: string) {
  await host(page).evaluate((el) => {
    const editor = (el as any).__vueParentComponent.setupState.editor
    const model = editor.getModel()
    const lineNumber = model.getLineCount()
    editor.setPosition({ lineNumber, column: model.getLineMaxColumn(lineNumber) })
    editor.focus()
  })
  await page.keyboard.insertText(text)
}

test('single-click previews, real double-click pinning, first-edit pinning and URL refresh preserve work', async ({ page, request }) => {
  const f = await fixture(request)
  const { a, b, c, d } = f.paths
  try {
    await gotoVaultReady(page)
    await (await row(page, a)).click()
    await expect(tab(page, a)).toHaveAttribute('data-tab-mode', 'preview')
    await expect(tab(page, a).locator('.tab-title')).toHaveCSS('font-style', 'italic')
    await (await row(page, b)).click()
    await expect(tab(page, b)).toHaveAttribute('data-tab-mode', 'preview')
    await expect(tab(page, a)).toHaveCount(0)
    await expect(noteTabs(page)).toHaveCount(1)
    await (await row(page, b)).dblclick()
    await expect(tab(page, b)).toHaveAttribute('data-tab-mode', 'pinned')
    await (await row(page, c)).click()
    await expect(tab(page, c)).toHaveAttribute('data-tab-mode', 'preview')
    await expect(host(page)).toBeVisible()
    await host(page).evaluate((el) => {
      const editor = (el as any).__vueParentComponent.setupState.editor
      Object.assign(window, { __previewEditor: editor, __previewModel: editor.getModel() })
    })
    await append(page, '\nEdited C')
    await expect(tab(page, c)).toHaveAttribute('data-tab-mode', 'pinned')
    expect(await host(page).evaluate((el) => {
      const editor = (el as any).__vueParentComponent.setupState.editor
      return editor === (window as any).__previewEditor && editor.getModel() === (window as any).__previewModel
    })).toBe(true)
    await host(page).evaluate((el) => (el as any).__vueParentComponent.setupState.editor.trigger('preview-test', 'undo', null))
    await expect(tab(page, c)).toHaveAttribute('data-tab-mode', 'pinned')
    await host(page).evaluate((el) => (el as any).__vueParentComponent.setupState.editor.trigger('preview-test', 'redo', null))
    await (await row(page, d)).click()
    await expect(tab(page, d)).toHaveAttribute('data-tab-mode', 'preview')
    await expect(noteTabs(page)).toHaveCount(3)
    await expect(tab(page, c)).toHaveAttribute('data-save-status', 'saved')
    expect((await (await request.get(`/api/posts/${c}`)).json()).raw).toBe(f.bodies.c + '\nEdited C')
    const persisted = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((key) => key.startsWith('nuvyn:tabs:v1:'))!
      return JSON.parse(localStorage.getItem(key)!)
    })
    expect(persisted.paths).toEqual([b, c])
    expect(persisted.active).toBeNull()
    await expectNoteRoute(page, d)
    await page.reload()
    await expect(tab(page, d)).toHaveAttribute('data-tab-mode', 'pinned')
    await expect(tab(page, b)).toHaveAttribute('data-tab-mode', 'pinned')
    await expect(tab(page, c)).toHaveAttribute('data-tab-mode', 'pinned')
    await expect(noteTabs(page)).toHaveCount(3)
  } finally { await f.cleanup() }
})

test('tab double-click and keyboard context menu pin without reload or save', async ({ page, request }) => {
  const f = await fixture(request)
  try {
    await gotoVaultReady(page)
    await (await row(page, f.paths.a)).click()
    await expect(host(page)).toBeVisible()
    const requests: string[] = []
    page.on('request', (event) => {
      if (new URL(event.url()).pathname === `/api/posts/${f.paths.a}`) requests.push(event.method())
    })
    await tab(page, f.paths.a).dblclick()
    await expect(tab(page, f.paths.a)).toHaveAttribute('data-tab-mode', 'pinned')
    expect(requests).toEqual([])
    await (await row(page, f.paths.b)).click()
    await expect(tab(page, f.paths.b)).toHaveAttribute('data-tab-mode', 'preview')
    await tab(page, f.paths.b).focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: /固定标签|Pin Tab/ }).click()
    await expect(tab(page, f.paths.b)).toHaveAttribute('data-tab-mode', 'pinned')
    await (await row(page, f.paths.c)).click()
    await expect(noteTabs(page)).toHaveCount(3)
  } finally { await f.cleanup() }
})

test('global search previews documents and refresh retains the route document', async ({ page, request }) => {
  const f = await fixture(request)
  try {
    await gotoVaultReady(page)
    await (await row(page, f.paths.a)).click()
    await page.keyboard.press('Control+p')
    await expect(page.locator('.palette-empty')).toContainText(/输入关键词开始搜索|Start typing to search/)
    await expect(page.getByRole('option')).toHaveCount(0)
    await page.locator('.palette-input input').fill(f.paths.b.split('/').at(-1)!)
    await page.getByRole('option').filter({ hasText: f.paths.b.split('/').at(-1)! }).click()
    await expect(tab(page, f.paths.b)).toHaveAttribute('data-tab-mode', 'preview')
    await expect(tab(page, f.paths.a)).toHaveCount(0)
    await expectNoteRoute(page, f.paths.b)
    await page.reload()
    await expect(tab(page, f.paths.b)).toHaveAttribute('data-tab-mode', 'pinned')
  } finally { await f.cleanup() }
})

test('Note body search shows a one-line excerpt and clearing returns to the empty state', async ({ page, request }) => {
  const f = await fixture(request)
  try {
    await gotoVaultReady(page)
    await page.locator('.nav-search').click()
    await expect(page.locator('.palette-empty')).toContainText(/输入关键词开始搜索|Start typing to search/)
    await expect(page.getByRole('option')).toHaveCount(0)

    const input = page.locator('.palette-input input')
    await input.fill(f.bodyQuery)
    const result = page.getByRole('option').filter({ hasText: f.bodyQuery })
    await expect(result).toBeVisible()
    await expect(result.locator('.palette-badge')).toContainText(/正文|Content/)
    await expect(result.locator('.palette-snippet .palette-note-highlight')).toHaveText(f.bodyQuery)
    await expect(result.locator('.palette-note-snippet')).toHaveCSS('white-space', 'nowrap')
    const excerpt = (await result.locator('.palette-note-snippet').innerText()).trim()
    expect(excerpt).not.toMatch(/^…|…$/)
    await expect(result.locator('.palette-path, .palette-parent, .palette-note-path-tooltip-content')).toHaveCount(0)

    await input.press('ArrowDown')
    await expect(input).toHaveAttribute('aria-activedescendant', await result.getAttribute('id') ?? '')
    await expect(result.locator('.palette-path, .palette-parent, .palette-note-path-tooltip-content')).toHaveCount(0)

    await input.fill('')
    await expect(page.locator('.palette-empty')).toContainText(/输入关键词开始搜索|Start typing to search/)
    await input.fill(f.bodyQuery)
    await expect(result).toBeVisible()
    await result.hover()
    await expect(result.locator('.palette-path, .palette-parent, .palette-note-path-tooltip-content')).toHaveCount(0)

    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      const layout = await page.locator('.palette').evaluate((element) => ({
        width: element.clientWidth,
        scrollWidth: element.scrollWidth,
        viewportWidth: window.innerWidth,
        right: element.getBoundingClientRect().right,
      }))
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width)
      expect(layout.right).toBeLessThanOrEqual(layout.viewportWidth + 1)
    }

    await input.fill('')
    await expect(page.locator('.palette-empty')).toContainText(/输入关键词开始搜索|Start typing to search/)
    await expect(page.getByRole('option')).toHaveCount(0)
  } finally { await f.cleanup() }
})

test.describe('touch preview operations', () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true })

  test('tablet FileTree switches previews without exposing open documents or a tab strip', async ({ page, request }) => {
    const f = await fixture(request)
    try {
      await gotoVaultReady(page)
      await (await row(page, f.paths.a)).tap()
      await expect(host(page)).toBeVisible()
      await expect(page.locator('.monaco-editor .view-lines')).toContainText('Alpha')
      await ensureVaultLeftDrawerOpen(page)
      await expect(page.locator('.file-tree')).toBeVisible()
      await expect(page.getByTestId('open-workspace-documents')).toHaveCount(0)
      await (await row(page, f.paths.b)).tap()
      await expect(host(page)).toBeVisible()
      await expect(page.locator('.monaco-editor .view-lines')).toContainText('Beta')
      await expect(page.locator('.editor-tabs-shell')).toHaveCount(0)
      const editorArea = await page.locator('.editor-area').boundingBox()
      const editorPane = await page.locator('.editor-pane').boundingBox()
      expect(editorPane?.y).toBe(editorArea?.y)
      await (await row(page, f.paths.a)).tap()
      await expect(page.locator('.monaco-editor .view-lines')).toContainText('Alpha')
    } finally { await f.cleanup() }
  })
})

test('Wiki and relative Markdown links reuse the preview slot and preserve anchor navigation', async ({ page, request }) => {
  const f = await fixture(request)
  try {
    await gotoVaultReady(page)
    await (await row(page, f.paths.a)).click()
    await expect(host(page)).toBeVisible()
    await page.getByTestId('view-toggle').click()
    for (const name of ['Wiki target', 'Relative target']) {
      const link = page.locator('.reading-pane').getByRole('link', { name, exact: true })
      const response = await page.request.get('/api/posts/' + f.paths.b)
      const { metadata } = await response.json()
      await expect(link).toHaveAttribute('href', `/note/${metadata.id}#preview-section`)
      await link.click()
      await expect(tab(page, f.paths.b)).toHaveAttribute('data-tab-mode', 'preview')
      await expect(noteTabs(page)).toHaveCount(1)
      await expect(page.locator('.reading-pane #preview-section')).toBeInViewport()
      await expectNoteRoute(page, f.paths.b)
      await (await row(page, f.paths.a)).click()
      await expect(page.locator('.reading-pane').getByRole('link', { name: 'Wiki target', exact: true })).toBeVisible()
    }
  } finally { await f.cleanup() }
})

test('reading many repeated links needs no target body or metadata requests', async ({ page, request }) => {
  const f = await fixture(request)
  const links = Array.from({ length: 60 }, (_, i) => `[[${f.paths.b}#preview-section|Repeat ${i}]]`).join('\n\n')
  const source = `inbox/linked-reader-${randomUUID().slice(0, 8)}`
  try {
    const { documentId } = await createDoc(request, source, `# Lots of links\n\n${links}`, [])
    const { metadata } = await (await request.get('/api/posts/' + f.paths.b)).json()
    const targetRequests: string[] = []
    page.on('request', req => {
      const path = new URL(req.url()).pathname
      if (path === '/api/posts/' + f.paths.b || path === '/api/metadata/documents/' + metadata.id) targetRequests.push(path)
    })
    await page.goto('/note/' + documentId)
    await expect(host(page)).toBeVisible()
    await page.getByTestId('view-toggle').click()
    const reader = page.locator('.reading-pane')
    await expect(reader.locator(`a[href="/note/${metadata.id}#preview-section"]`)).toHaveCount(60)
    expect(targetRequests).toEqual([])
    await reader.getByRole('link', { name: 'Repeat 59', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/note/${metadata.id}$`))
    await expect(reader.locator('#preview-section')).toBeInViewport()
    expect(targetRequests).toContain('/api/posts/' + f.paths.b)
  } finally {
    await request.delete('/api/posts/' + source)
    await f.cleanup()
  }
})

test('delayed replaced and closed preview requests cannot resurrect tabs; pinning while loading is retained', async ({ page, request }) => {
  const f = await fixture(request)
  let releaseA!: () => void
  let releaseD!: () => void
  const aGate = new Promise<void>((resolve) => { releaseA = resolve })
  const dGate = new Promise<void>((resolve) => { releaseD = resolve })
  await page.route(`**/api/posts/${f.paths.a}`, async (route) => { await aGate; await route.continue() })
  await page.route(`**/api/posts/${f.paths.d}`, async (route) => { await dGate; await route.continue() })
  try {
    await gotoVaultReady(page)
    await (await row(page, f.paths.a)).click()
    await expect(tab(page, f.paths.a)).toHaveAttribute('data-tab-mode', 'preview')
    await (await row(page, f.paths.b)).click()
    await (await row(page, f.paths.c)).click()
    await expect(tab(page, f.paths.c)).toHaveAttribute('aria-selected', 'true')
    const aResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/posts/${f.paths.a}`)
    releaseA()
    await aResponse
    await expect(host(page)).toBeVisible()
    await expect(noteTabs(page)).toHaveCount(1)
    await expect(tab(page, f.paths.a)).toHaveCount(0)
    await (await row(page, f.paths.d)).dblclick()
    await expect(tab(page, f.paths.d)).toHaveAttribute('data-tab-mode', 'pinned')
    await (await row(page, f.paths.b)).click()
    await expect(tab(page, f.paths.d)).toBeVisible()
    const dResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/posts/${f.paths.d}`)
    await tab(page, f.paths.d).locator('.tab-close').click()
    releaseD()
    await dResponse
    await expect(tab(page, f.paths.d)).toHaveCount(0)
    await expect(tab(page, f.paths.b)).toHaveAttribute('aria-selected', 'true')
  } finally {
    releaseA(); releaseD()
    await page.unrouteAll({ behavior: 'wait' })
    await f.cleanup()
  }
})

test('save failure keeps edited preview pinned and preserves its body while browsing another Note', async ({ page, request }) => {
  const f = await fixture(request)
  await page.route(`**/api/posts/${f.paths.a}`, async (route) => {
    if (route.request().method() === 'PUT') await route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"Injected save failure"}' })
    else await route.continue()
  })
  try {
    await gotoVaultReady(page)
    await (await row(page, f.paths.a)).click()
    await expect(host(page)).toBeVisible()
    await append(page, '\nUNSAVED LOCAL BODY')
    await expect(tab(page, f.paths.a)).toHaveAttribute('data-tab-mode', 'pinned')
    await expect(tab(page, f.paths.a)).toHaveAttribute('data-save-status', 'error')
    await (await row(page, f.paths.b)).click()
    await expect(tab(page, f.paths.a)).toBeVisible()
    await expect(tab(page, f.paths.b)).toHaveAttribute('data-tab-mode', 'preview')
    await tab(page, f.paths.a).click()
    await expect(page.locator('.monaco-editor .view-lines')).toContainText('UNSAVED LOCAL BODY')
    expect((await (await request.get(`/api/posts/${f.paths.a}`)).json()).raw).toBe(f.bodies.a)
  } finally {
    await page.unrouteAll({ behavior: 'wait' })
    await f.cleanup()
  }
})
