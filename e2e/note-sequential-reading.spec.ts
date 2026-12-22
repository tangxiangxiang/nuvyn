import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/auth'
import { createDoc, gotoVaultReady, interceptAutosaveAborted, interceptAutosaveHeld, interceptHistory, openRecoveryDialog, seedRecoveryDraft, setEditorContent, expectNoteRoute } from './helpers/edit-program'

const footer = (page: Page) => page.locator('.status-bar')
const previous = (page: Page) => footer(page).locator('[data-reading-direction="previous"]')
const next = (page: Page) => footer(page).locator('[data-reading-direction="next"]')
const tabs = (page: Page) => page.locator('.editor-tabs-shell [data-tab-id]')
const tab = (page: Page, path: string) => page.locator(`.editor-tabs-shell [data-tab-id="${path}"]`)
const row = (page: Page, kind: 'file' | 'folder', path: string) => page.locator(`[data-tree-key="${kind}:${path}"]`)
const line = (page: Page, kind: 'file' | 'folder', path: string) => row(page, kind, path).locator(':scope > .row-line')

async function expand(page: Page, path: string) {
  if (await row(page, 'folder', path).getAttribute('aria-expanded') !== 'true') await line(page, 'folder', path).click()
}

async function expectReader(page: Page, slug: string, text: string) {
  await expectNoteRoute(page, slug)
  await expect(footer(page).locator('.sb-path')).toHaveText(slug.split('/').join(' › '))
  await expect(page.locator('.reading-pane article')).toContainText(text)
}

test.describe('desktop sequential reading', () => {
  test.use({ locale: 'en-US', viewport: { width: 1440, height: 900 }, colorScheme: 'light' })

  test('follows visible siblings in FileTree order and safely reuses preview tabs', async ({ page, request }, testInfo) => {
    const dir = 'literature/reading-' + randomUUID().slice(0, 8)
    const first = dir + '/ch1'
    const hidden = dir + '/ch2'
    const middle = dir + '/ch10'
    const last = dir + '/ch20'
    const nested = dir + '/inner'
    expect((await request.post('/api/folders', { data: { path: nested } })).ok()).toBe(true)
    try {
      for (const [path, content] of [[first, 'First chapter'], [hidden, 'Hidden chapter'], [middle, 'Tenth chapter'], [last, 'Last chapter'], [nested + '/ch3', 'Nested chapter']] as const) {
        await createDoc(request, path, `## ${content}\n\nRead this example.`, [])
      }
      expect((await request.put('/api/tree/visibility', { data: { path: hidden, kind: 'file', hidden: true } })).ok()).toBe(true)
      await interceptAutosaveAborted(page, first)
      await gotoVaultReady(page)
      await expect(footer(page)).toHaveCount(0)
      await expand(page, 'literature')
      await expand(page, dir)
      await expect(row(page, 'file', hidden)).toHaveCount(0)
      await line(page, 'file', middle).dblclick()
      await expect(page.locator('.monaco-editor .view-lines')).toBeVisible()
      const read = page.getByTestId('view-toggle')
      const width = footer(page).locator('.sb-focus-width')
      await expect(width).toBeVisible()
      const pressed = await width.getAttribute('aria-pressed')
      await width.click()
      await expect(width).toHaveAttribute('aria-pressed', pressed === 'true' ? 'false' : 'true')
      await expect(previous(page)).toHaveCount(0)
      await footer(page).screenshot({ path: testInfo.outputPath('edit-statusbar.png') })
      const before = await footer(page).boundingBox()
      await read.click()
      await expectReader(page, middle, 'Tenth chapter')
      await expect(width).toHaveCount(0)
      await expect(previous(page)).toHaveAttribute('title', 'Previous note: ch1')
      await expect(next(page)).toHaveAccessibleName('Next note: ch20')
      await expect(row(page, 'file', middle)).toHaveClass(/active/)
      await expect(page.locator('.right-rail')).toContainText('Tenth chapter')
      expect((await footer(page).boundingBox())?.height).toBe(before?.height)
      const controls = footer(page).locator('.sb-reading-actions')
      const controlsWidth = (await controls.boundingBox())?.width
      await footer(page).screenshot({ path: testInfo.outputPath('read-statusbar.png') })

      // Temporarily reveal a hidden sibling, then collapse/filter the tree.
      await line(page, 'folder', dir).click({ button: 'right' })
      await page.locator('.tree-context-menu').getByRole('button', { name: 'Show Hidden Items', exact: true }).click()
      await expect(row(page, 'file', hidden)).toHaveClass(/row-hidden-note/)
      await expect(previous(page)).toHaveAttribute('title', 'Previous note: ch1')
      await line(page, 'folder', dir).click()
      await page.locator('.file-tree input').fill('nothing-matches-this-query')
      await expect(row(page, 'file', middle)).toHaveCount(0)
      await expect(next(page)).toHaveAttribute('title', 'Next note: ch20')
      const layout = page.getByTestId('note-layout')
      await layout.click()
      await expect(layout).toHaveAttribute('data-layout', 'focus')

      await next(page).click()
      await expectReader(page, last, 'Last chapter')
      await expect(next(page)).toBeDisabled()
      await expect(previous(page)).toHaveAttribute('title', 'Previous note: ch10')
      await expect(tab(page, last)).toHaveClass(/preview/)
      await previous(page).click()
      await expectReader(page, middle, 'Tenth chapter')
      await expect(tabs(page)).toHaveCount(2)
      await expect(tab(page, middle)).not.toHaveClass(/preview/)
      await previous(page).click()
      await expectReader(page, first, 'First chapter')
      await expect(previous(page)).toBeDisabled()
      await expect(next(page)).toHaveAttribute('title', 'Next note: ch10')
      await expect(tabs(page)).toHaveCount(2)
      await expect(tab(page, last)).toHaveCount(0)
      await expect(tab(page, first)).toHaveClass(/preview/)
      await expect(layout).toHaveAttribute('data-layout', 'focus')
      expect((await controls.boundingBox())?.width).toBe(controlsWidth)
      await footer(page).screenshot({ path: testInfo.outputPath('first-statusbar.png') })

      await read.click()
      await setEditorContent(page, '# Local dirty draft from first chapter')
      await expect(tab(page, first)).toHaveAttribute('data-save-status', /dirty|error/)
      await read.click()
      await next(page).click()
      await expectReader(page, middle, 'Tenth chapter')
      await next(page).click()
      await expectReader(page, last, 'Last chapter')
      await expect(tab(page, first)).toHaveAttribute('data-save-status', /dirty|error/)
      await expect(tab(page, last)).toHaveClass(/preview/)
      await expect(tabs(page)).toHaveCount(3)
      expect((await controls.boundingBox())?.width).toBe(controlsWidth)
      await footer(page).screenshot({ path: testInfo.outputPath('last-statusbar.png') })
      await layout.click()
      await expect(page.locator('.right-rail .toc-panel-list')).toContainText('Last chapter')
      await page.locator('.right-rail [data-tab="properties"]').click()
      await expect(page.locator('.right-rail .metadata-slot')).toContainText(last + '.md')
      await tab(page, first).click()
      await expectReader(page, first, 'Local dirty draft from first chapter')
      expect((await (await request.get('/api/posts/' + first)).json()).raw).not.toContain('Local dirty draft')
    } finally {
      await request.delete(`/api/folders/${dir}?recursive=true`)
    }
  })
})

test.describe('tablet sequential reading', () => {
  test.use({ locale: 'zh-CN', viewport: { width: 820, height: 900 }, colorScheme: 'dark', hasTouch: true })

  test('keeps boundaries and hidden ancestors private', async ({ page, request }, testInfo) => {
    const dir = 'archive/reading-' + randomUUID().slice(0, 8)
    const first = dir + '/ch1'
    const last = dir + '/ch2'
    const hiddenDir = dir + '/private'
    const secret = hiddenDir + '/secret'
    expect((await request.post('/api/folders', { data: { path: hiddenDir } })).ok()).toBe(true)
    try {
      await createDoc(request, first, '# 第一篇', [])
      await createDoc(request, last, '# 第二篇', [])
      await createDoc(request, secret, '# 隐藏目录下的文件', [])
      await createDoc(request, hiddenDir + '/other', '# 同目录的另一篇', [])
      expect((await request.put('/api/tree/visibility', { data: { path: hiddenDir, kind: 'folder', hidden: true } })).ok()).toBe(true)
      await page.addInitScript(() => {
        localStorage.setItem('nuvyn.theme', 'dark')
        localStorage.setItem('nuvyn.vault.viewMode', 'read')
      })
      await page.goto('/note/' + first)
      await expectReader(page, first, '第一篇')
      await expect(previous(page)).toBeDisabled()
      await expect(next(page)).toHaveAttribute('title', '下一篇：ch2')
      await next(page).tap()
      await expectReader(page, last, '第二篇')
      await expect(next(page)).toBeDisabled()
      await expect(previous(page)).toHaveAccessibleName('上一篇：ch1')
      await footer(page).screenshot({ path: testInfo.outputPath('tablet-read-statusbar.png') })

      // An explicit URL may still open a hidden note, but neither neighbor
      // can be discovered via the status bar.
      await page.goto('/note/' + secret)
      await expectReader(page, secret, '隐藏目录下的文件')
      await expect(previous(page)).toBeDisabled()
      await expect(next(page)).toBeDisabled()
      await expect(footer(page)).not.toContainText('other')
    } finally {
      await request.delete(`/api/folders/${dir}?recursive=true`)
    }
  })
})

test('reads the latest directory after rename, move and deletion and omits history and diff actions', async ({ page, request }) => {
  const dir = 'literature/reading-lifecycle-' + randomUUID().slice(0, 8)
  const current = dir + '/ch1'
  const peer = dir + '/ch2'
  const renamed = dir + '/ch10'
  const final = dir + '/ch20'
  const outside = dir + '/inner/ch10'
  expect((await request.post('/api/folders', { data: { path: dir + '/inner' } })).ok()).toBe(true)
  try {
    await createDoc(request, current, '## Current chapter', [])
    await createDoc(request, peer, '## Renamed chapter', [])
    await createDoc(request, final, '## Last chapter', [])
    await interceptHistory(page, { files: [current + '.md'], raw: '## Historical chapter', sha: 'sequential-history' })
    await page.route('**/api/history/status', route => route.fulfill({
      json: { available: true, dirty: [{ path: current + '.md', index: ' ', worktree: 'M' }] },
    }))
    await page.addInitScript(() => localStorage.setItem('nuvyn.vault.viewMode', 'read'))
    const visit = async () => {
      await page.goto('/note/' + current)
      await expectReader(page, current, 'Current chapter')
      await expect(previous(page)).toBeDisabled()
    }
    await visit()
    await expect(next(page)).toHaveAttribute('title', 'Next note: ch2')
    expect((await request.patch('/api/posts/' + peer, { data: { name: 'ch10' } })).ok()).toBe(true)
    await visit()
    await next(page).click()
    await expectReader(page, renamed, 'Renamed chapter')
    expect((await request.patch('/api/posts/' + renamed, { data: { targetPath: outside } })).ok()).toBe(true)
    await visit()
    await expect(next(page)).toHaveAttribute('title', 'Next note: ch20')
    expect((await request.delete('/api/posts/' + final)).ok()).toBe(true)
    await visit()
    await expect(next(page)).toBeDisabled()

    await page.locator('.right-rail [data-tab="history"]').click()
    await page.locator('.right-rail .history-file-commit-row').click()
    await expect(page.locator('.history-comparison-pane')).toBeVisible()
    await expect(previous(page)).toHaveCount(0)
    await expect(next(page)).toHaveCount(0)
    await tab(page, current).click()
    await expectReader(page, current, 'Current chapter')
    await expect(previous(page)).toBeDisabled()

    await page.locator('button.ab-btn[aria-label="History"]').click()
    await page.locator('.history-change-open').click()
    await expect(page.getByRole('region', { name: 'HEAD and working tree comparison' })).toBeVisible()
    await expect(previous(page)).toHaveCount(0)
    await expect(next(page)).toHaveCount(0)
  } finally {
    await request.delete(`/api/folders/${dir}?recursive=true`)
  }
})

for (const locale of ['en-US', 'zh-CN']) {
  test.describe(`document status · ${locale}`, () => {
    test.use({ locale, viewport: { width: 1440, height: 900 } })

    test('announces opening, editing, saving, navigation and load errors', async ({ page, request }) => {
      const dir = 'literature/save-status-' + randomUUID().slice(0, 8)
      const first = dir + '/ch1'
      const second = dir + '/ch2'
      const unavailable = dir + '/ch3'
      const zh = locale === 'zh-CN'
      const status = footer(page).locator('.sb-status')
      expect((await request.post('/api/folders', { data: { path: dir } })).ok()).toBe(true)
      let releaseSave = () => {}
      let releaseLoad = () => {}
      try {
        await createDoc(request, first, '## First chapter', [])
        await createDoc(request, second, '## Second chapter', [])
        await createDoc(request, unavailable, '## Unavailable chapter', [])
        const saveGate = new Promise<void>(resolve => { releaseSave = resolve })
        const loadGate = new Promise<void>(resolve => { releaseLoad = resolve })
        const save = { seen: false, statuses: [] as number[] }
        await interceptAutosaveHeld(page, first, save, saveGate)
        await page.route(`**/api/posts/${second}`, async route => {
          if (route.request().method() === 'GET') await loadGate
          await route.continue()
        })
        await page.route(`**/api/posts/${unavailable}`, route => route.fulfill({
          status: 500, json: { error: 'Internal unpublished load diagnostic' },
        }))
        await page.goto('/note/' + first)
        await expect(page.locator('.monaco-editor .view-lines')).toBeVisible()
        await expect(status).toHaveText(zh ? '已保存' : 'Saved')
        await expect(status).toHaveAttribute('data-status', 'saved')
        await setEditorContent(page, '## A saved edit')
        await expect(status).toHaveText(zh ? '未保存' : 'Unsaved changes')
        await expect.poll(() => save.seen).toBe(true)
        await expect(status).toHaveText(zh ? '保存中…' : 'Saving…')
        releaseSave()
        await expect(status).toHaveText(zh ? '已保存' : 'Saved')
        expect(save.statuses).toEqual([200])

        await page.getByTestId('view-toggle').click()
        await next(page).click()
        await expect(status).toHaveText(zh ? '正在加载…' : 'Loading…')
        await expect(status).not.toHaveAttribute('data-status', 'saved')
        // A stable URL is published only after the body confirms the identity.
        await expectNoteRoute(page, first)
        releaseLoad()
        await expectReader(page, second, 'Second chapter')
        await expect(status).toHaveText(zh ? '已保存' : 'Saved')
        await next(page).click()
        await expect(status).toHaveText(zh ? '加载失败' : 'Could not load document')
        await expect(status).not.toHaveAttribute('data-status', 'saved')
        await expect(footer(page)).not.toContainText('Internal unpublished load diagnostic')
      } finally {
        releaseSave()
        releaseLoad()
        await request.delete(`/api/folders/${dir}?recursive=true`)
      }
    })
  })
}

test('a recovered draft has no sequential navigation or saved status', async ({ page, request }) => {
  const path = 'inbox/reading-recovery-' + randomUUID().slice(0, 8)
  await page.addInitScript(() => localStorage.setItem('nuvyn.vault.viewMode', 'read'))
  const { documentId } = await createDoc(request, path, '## Document on disk', [])
  try {
    const { vaultId } = await (await request.get('/api/vault/identity')).json()
    await gotoVaultReady(page)
    await seedRecoveryDraft(page, { vaultId, documentId, documentPath: path, content: '## Recovered document draft' })
    await page.reload()
    const confirmation = await openRecoveryDialog(page)
    await confirmation.getByRole('button', { name: 'Open Recovered Content' }).click()
    await expect(page.locator('.draft-recovery-pane')).toBeVisible()
    await expect(footer(page).locator('.sb-status')).toHaveText('—')
    await expect(previous(page)).toHaveCount(0)
    await expect(next(page)).toHaveCount(0)
  } finally {
    await request.delete('/api/posts/' + path)
  }
})

test('keeps footer controls still when note paths and file sizes change', async ({ page, request }) => {
  const dir = 'literature/reading-footer-' + randomUUID().slice(0, 8)
  const short = dir + '/ch1'
  const long = dir + '/ch2-' + 'w'.repeat(170)
  const larger = dir + '/ch3'
  const smallBody = '## Small chapter'
  expect((await request.post('/api/folders', { data: { path: dir } })).ok()).toBe(true)
  try {
    await createDoc(request, short, smallBody, [])
    await createDoc(request, long, smallBody, [])
    await createDoc(request, larger, '## Larger chapter\n\n' + 'A paragraph.\n\n'.repeat(1000), [])
    await page.addInitScript(() => localStorage.setItem('nuvyn.vault.viewMode', 'read'))
    const bar = footer(page)
    const path = bar.locator('.sb-path')
    const format = bar.getByText('Markdown', { exact: true })
    const measure = () => Promise.all([bar, previous(page), next(page), format].map(control => control.boundingBox()))
    const expectStable = (before: Awaited<ReturnType<typeof measure>>, after: typeof before, context: string) => {
      for (const [i, rect] of before.entries()) {
        const current = after[i]
        if (!rect || !current) throw new Error(`Missing footer geometry: ${context} (${i})`)
        for (const axis of ['x', 'y', 'width', 'height'] as const) {
          expect(Math.abs(rect[axis] - current[axis]), `${context}, control ${i} ${axis}: ${rect[axis]} → ${current[axis]}`).toBeLessThanOrEqual(1)
        }
      }
    }
    for (const width of [1440, 820]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/note/' + short)
      await expectReader(page, short, 'Small chapter')
      await expect(bar.getByText(/^[\d.]+ B$/)).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const before = await measure()

      await next(page).click()
      await expectReader(page, long, 'Small chapter')
      await expect(bar.getByText(/^[\d.]+ B$/)).toBeVisible()
      await expect(path).toHaveAttribute('title', long.split('/').join(' › '))
      expect(await path.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
      expectStable(before, await measure(), `${width}px, longer path with equal size`)

      await next(page).click()
      await expectReader(page, larger, 'Larger chapter')
      await expect(bar.getByText(/^[\d.]+ KB$/)).toBeVisible()
      await expect(next(page)).toBeDisabled()
      expectStable(before, await measure(), `${width}px, bytes to kilobytes`)

      await previous(page).click()
      await expectReader(page, long, 'Small chapter')
      expectStable(before, await measure(), `${width}px, kilobytes to bytes`)
    }
  } finally {
    await request.delete(`/api/folders/${dir}?recursive=true`)
  }
})
