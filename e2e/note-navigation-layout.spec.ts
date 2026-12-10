import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen, selectCompactNoteAction, selectWorkspace } from './helpers/workspace-navigation'

const layoutButton = (page: Page) => page.getByTestId('note-layout')
const leftPanel = (page: Page) => page.locator('.file-tree')
const rightPanel = (page: Page) => page.locator('.right-rail')
const option = (page: Page, side: 'left' | 'right') => page.locator(`[data-note-layout-side="${side}"]`)

for (const theme of ['light', 'dark'] as const) {
  test.describe(`desktop Note Layout · ${theme}`, () => {
    test.use({ locale: 'en-US', viewport: { width: 1280, height: 850 }, colorScheme: theme })

    test('keeps six buttons and restores each actual layout without resizing the sidebars', async ({ page, request }, testInfo) => {
      const path = 'inbox/layout-sample'
      await createDoc(request, path, '# Layout sample\n\nA short Note for visual review.', [])
      await page.addInitScript(theme => localStorage.setItem('nuvyn.theme', theme), theme)
      try {
        await gotoVaultReady(page)
        await openDoc(page, path)
        const header = page.locator('header.navbar')
        const trigger = layoutButton(page)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(header.locator('.nav-actions button')).toHaveCount(6)
        await expect(header.locator('.nav-actions button').nth(4)).toHaveAttribute('data-testid', 'note-layout')
        const buttonBox = await trigger.boundingBox()
        expect(buttonBox).toMatchObject({ width: 28, height: 28 })
        await expect(header.locator('.nav-actions')).toHaveCSS('gap', '6px')
        const before = [await leftPanel(page).boundingBox(), await rightPanel(page).boundingBox()].map(box => box?.width)
        expect(before.every(width => width && width > 0)).toBe(true)
        const change = async (side: 'left' | 'right', checked: boolean) => {
          await trigger.click({ button: 'right' })
          await expect(option(page, side)).toHaveAttribute('aria-checked', String(checked))
          await option(page, side).click()
          await expect(trigger).toBeFocused()
        }
        const check = async (state: string, left: boolean, right: boolean, capture = false) => {
          await expect(trigger).toHaveAttribute('data-layout', state)
          const icon = trigger.locator('svg')
          await expect(icon).toHaveAttribute('data-corners', state === 'focus' ? 'inward' : 'outward')
          await expect(icon).toHaveCSS('width', '18px')
          await expect(icon).toHaveCSS('height', '18px')
          expect(await trigger.boundingBox()).toEqual(buttonBox)
          expect(await icon.locator('path').evaluate(el => {
            const { x, y, width, height } = (el as SVGPathElement).getBBox()
            return { x, y, width, height }
          })).toEqual({ x: 2, y: 2, width: 12, height: 12 })
          await expect(leftPanel(page)).toHaveCount(Number(left))
          if (right) await expect(rightPanel(page)).toBeVisible()
          else await expect(rightPanel(page)).toBeHidden()
          if (capture) {
            await page.mouse.move(0, 0)
            await header.screenshot({ path: testInfo.outputPath(`${theme}-${state}.png`), animations: 'disabled' })
            await header.locator('.nav-actions').screenshot({ path: testInfo.outputPath(`${theme}-${state}-icons.png`) })
          }
        }
        await check('full', true, true, true)
        await trigger.click()
        await check('focus', false, false, true)
        await trigger.click()
        await check('full', true, true)
        await change('right', true)
        await check('left', true, false, true)
        await trigger.dblclick()
        await check('left', true, false)
        await trigger.click()
        await check('focus', false, false)
        await trigger.click()
        await check('left', true, false)
        await change('left', true)
        await change('right', false)
        await check('right', false, true, true)
        await trigger.click()
        await check('focus', false, false)
        await trigger.click()
        await check('right', false, true)

        await trigger.press('Shift+F10')
        const menu = page.locator('.note-layout-menu')
        await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(2)
        await expect(option(page, 'left')).toHaveAttribute('aria-checked', 'false')
        await expect(option(page, 'right')).toHaveAttribute('aria-checked', 'true')
        await page.screenshot({ path: testInfo.outputPath(`${theme}-layout-menu.png`), animations: 'disabled' })
        await page.keyboard.press('Escape')
        await expect(menu).toBeHidden()
        await expect(trigger).toBeFocused()
        await trigger.press('ArrowDown')
        await expect(option(page, 'left')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(option(page, 'right')).toBeFocused()
        await page.keyboard.press('ArrowUp')
        await page.keyboard.press('Enter')
        await check('full', true, true)
        expect([await leftPanel(page).boundingBox(), await rightPanel(page).boundingBox()].map(box => box?.width)).toEqual(before)

        // The existing sidebar shortcut applies against the very same state.
        await change('left', true)
        await page.locator('.vault').focus()
        await page.keyboard.press('Control+b')
        await check('full', true, true)
        await change('right', true)
        await trigger.click()
        await check('focus', false, false)
        await page.locator('.vault').focus()
        await page.keyboard.press('Control+k')
        await page.keyboard.press('z')
        await expect(page.locator('.vault')).toHaveClass(/is-zen-mode/)
        await page.keyboard.press('Escape')
        await check('focus', false, false)
        await trigger.click()
        await check('left', true, false)
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('nuvyn.vault.layout') ?? '{}')))
          .toMatchObject({ leftSidebarCollapsed: false, rightRailCollapsed: true })
      } finally {
        await request.delete('/api/posts/' + path)
      }
    })
  })
}

test('empty Note restores the allowed default after Workspace changes; Ledger and Board gain no Layout button', async ({ page }) => {
  await gotoVaultReady(page)
  const trigger = layoutButton(page)
  await expect(page.locator('.note-reader-speech-menu')).toHaveCount(0)
  await expect(trigger).toHaveAttribute('data-layout', 'full')
  await trigger.click({ button: 'right' })
  await option(page, 'right').click()
  await trigger.click()
  await expect(trigger).toHaveAttribute('data-layout', 'focus')
  await selectWorkspace(page, 'board')
  await expect(trigger).toHaveCount(0)
  await selectWorkspace(page, 'ledger')
  await expect(trigger).toHaveCount(0)
  await selectWorkspace(page, 'note')
  await expect(trigger).toHaveAttribute('data-layout', 'focus')
  await trigger.click()
  await expect(trigger).toHaveAttribute('data-layout', 'full')
})

test.describe('touch viewport', () => {
  test.use({ locale: 'en-US', viewport: { width: 820, height: 850 }, hasTouch: true })
  test('keeps compact sidebars mutually exclusive and keeps full reading available', async ({ page, request }) => {
    const path = 'inbox/layout-tablet-note'
    await createDoc(request, path, '# Tablet note\n\nRead me.', [])
    try {
      await gotoVaultReady(page)
      await ensureVaultLeftDrawerOpen(page)
      if (!await page.locator(`[data-tree-key="file:${path}"]`).isVisible()) {
        await page.locator('[data-tree-key="folder:inbox"] > .row-line').tap()
      }
      await page.locator(`[data-tree-key="file:${path}"] > .row-line`).tap()
      await expect(layoutButton(page)).toHaveCount(0)
      const compact = page.getByTestId('compact-note-actions')
      await compact.tap()
      await expect(page.locator('.n-dropdown-option').filter({ hasText: /Read note aloud|朗读全文/ })).toBeVisible()
      await page.keyboard.press('Escape')
      await ensureVaultLeftDrawerOpen(page)
      await expect(leftPanel(page)).toBeVisible()
      await page.keyboard.press('Escape')
      await selectCompactNoteAction(page, 'right-panel')
      await expect(page.locator('.right-rail')).toBeVisible()
      await expect(leftPanel(page)).toHaveCount(0)
    } finally {
      await request.delete('/api/posts/' + path)
    }
  })
})

const readingFixture = '# Layout reading reference\n\n' + Array.from({ length: 28 }, (_, i) => [
  `## Section ${i + 1}`,
  'A long reading sample to exercise the same paragraph and heading at different viewport widths. '
    + 'This text wraps naturally so a width change can be measured directly.',
  ...(i === 3 ? [
    '| Measurement | Result |\n| --- | --- |\n| Body position | CSS pixels |',
    'LAYOUT_FIGURE',
    '```text\nA sample code block\n```',
  ] : []),
  '',
].join('\n\n')).join('')

const reader = (page: Page) => page.locator('.reading-pane')

function measureReader(page: Page) {
  return reader(page).evaluate(pane => {
    const box = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    const article = pane.querySelector('article')!
    return {
      pane: box(pane), article: box(article), heading: box(article.querySelector('h2:nth-of-type(5)')!),
      table: box(article.querySelector('table')!), image: box(article.querySelector('img')!), code: box(article.querySelector('pre')!),
      nav: box(document.querySelector('header.navbar')!),
      tabs: box(document.querySelector('.editor-tabs-shell')!),
      status: box(document.querySelector('.status-bar-row')!),
      scrollTop: pane.scrollTop, overflow: pane.scrollWidth > pane.clientWidth,
      gridColumns: getComputedStyle(pane.closest('.vault')!).gridTemplateColumns,
    }
  })
}

function expectStableReader(before: Awaited<ReturnType<typeof measureReader>>, after: typeof before) {
  for (const part of ['article', 'heading', 'table', 'image', 'code'] as const) {
    for (const axis of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(after[part][axis] - before[part][axis]), part + '.' + axis).toBeLessThanOrEqual(2)
    }
  }
  for (const part of ['nav', 'tabs', 'status'] as const) {
    expect(after[part].height, part).toBe(before[part].height)
    expect(after[part].y, part).toBe(before[part].y)
  }
  expect(after.scrollTop).toBe(before.scrollTop)
  expect(after.overflow).toBe(false)
}

for (const viewport of [
  { width: 1440, height: 900, theme: 'light' },
  { width: 1920, height: 1080, theme: 'dark' },
] as const) {
  test.describe(`reading placement at ${viewport.width}px`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height }, colorScheme: viewport.theme })
    test('keeps a long article fixed through full and asymmetric Focus Layout transitions', async ({ page, request }, testInfo) => {
      const path = 'inbox/layout-reading-placement'
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')
      const upload = await request.post('/api/note/images', {
        headers: { Origin: process.env.NUVYN_PUBLIC_ORIGIN! },
        multipart: { image: { name: `layout-${viewport.width}.png`, mimeType: 'image/png', buffer: png } },
      })
      expect(upload.status()).toBe(201)
      const figure = await upload.json() as { path: string }
      await createDoc(request, path, readingFixture.replace('LAYOUT_FIGURE', `![Layout figure](@/${figure.path})`), [])
      await page.addInitScript(({ theme, width }) => {
        localStorage.setItem('nuvyn.theme', theme)
        localStorage.setItem('nuvyn.vault.layout', JSON.stringify({
          activePanel: 'files', sidePanelWidth: width === 1440 ? 300 : 368, rightRailWidth: 510,
          rightRailTab: 'toc', leftSidebarCollapsed: false, rightRailCollapsed: false,
        }))
      }, viewport)
      try {
        await gotoVaultReady(page)
        await openDoc(page, path)
        await page.locator('.view-toggle').click()
        await expect(reader(page).locator('article h2').last()).toHaveText('Section 28')
        await expect.poll(() => reader(page).getByAltText('Layout figure').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(3)
        await reader(page).evaluate(pane => { pane.scrollTop = 480 })
        const trigger = layoutButton(page)
        const change = async (side: 'left' | 'right') => {
          await trigger.click({ button: 'right' })
          await option(page, side).click()
        }
        const check = async (state: 'full' | 'left' | 'right') => {
          await expect(trigger).toHaveAttribute('data-layout', state)
          const before = await measureReader(page)
          expect(before.scrollTop).toBeGreaterThan(0)
          if (state === 'full') {
            await page.screenshot({ path: testInfo.outputPath('reader-normal.png'), animations: 'disabled' })
          }
          await trigger.click()
          await expect(trigger).toHaveAttribute('data-layout', 'focus')
          const focus = await measureReader(page)
          expectStableReader(before, focus)
          expect(focus.pane.width).toBe(viewport.width)
          expect(focus.gridColumns).toBe(`${viewport.width}px`)
          if (state === 'full') {
            await page.screenshot({ path: testInfo.outputPath('reader-focus.png'), animations: 'disabled' })
          }
          await trigger.click()
          await expect(trigger).toHaveAttribute('data-layout', state)
          expectStableReader(before, await measureReader(page))
          await trigger.dblclick()
          await expect(trigger).toHaveAttribute('data-layout', state)
          expectStableReader(before, await measureReader(page))
          return { before, focus }
        }
        const measurements = [await check('full')]
        await change('left')
        measurements.push(await check('right'))
        await change('left')
        await change('right')
        measurements.push(await check('left'))

        // Shrink while focused: the captured left edge no longer fits.
        // The article must move just enough to fit without clipping.
        if (viewport.width === 1920) {
          await trigger.click()
          await expect(trigger).toHaveAttribute('data-layout', 'focus')
          await page.setViewportSize({ width: 1200, height: 850 })
          const narrowed = await measureReader(page)
          expect(narrowed.article.x).toBeLessThan(measurements[2].focus.article.x)
          expect(narrowed.article.x + narrowed.article.width).toBeLessThanOrEqual(1200)
          expect(narrowed.article.width).toBe(measurements[2].focus.article.width)
          expect(narrowed.scrollTop).toBe(measurements[2].focus.scrollTop)
          expect(narrowed.overflow).toBe(false)
          await trigger.click()
          await expect(trigger).toHaveAttribute('data-layout', 'left')
          expect((await measureReader(page)).overflow).toBe(false)
          await expect(leftPanel(page)).toBeVisible()
          await expect(rightPanel(page)).toBeHidden()
          await page.setViewportSize({ width: viewport.width, height: viewport.height })
          expectStableReader(measurements[2].before, await measureReader(page))
          await testInfo.attach('narrowed-reader', { body: JSON.stringify(narrowed), contentType: 'application/json' })
        }
        await testInfo.attach('reader-geometry', { body: JSON.stringify(measurements), contentType: 'application/json' })
      } finally {
        await request.delete('/api/posts/' + path)
      }
    })
  })
}

test.describe('desktop editor placement', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('keeps the mounted Monaco model, selection, scroll, folding and undo history', async ({ page, request }, testInfo) => {
    const path = 'inbox/layout-editor-placement'
    const raw = '# Collapsible\n\nFolded specimen\n\n# Visible\n\n'
      + Array.from({ length: 170 }, (_, i) => `Editor line ${i + 1}\n`).join('')
    await createDoc(request, path, raw, [])
    try {
      // The editor probes use the same Vue test-only access as markdown-folding.spec.ts.
      await gotoVaultReady(page)
      await openDoc(page, path)
      const host = page.locator('.monaco-host')
      await expect(host.locator('.codicon-folding-expanded').first()).toBeVisible()
      await host.locator('.codicon-folding-expanded').first().click()
      await expect(host.locator('.view-lines')).not.toContainText('Folded specimen')
      const editorState = () => host.evaluate(el => {
        const editor = (el as any).__vueParentComponent.setupState.editor
        const selection = editor.getSelection()
        const visible = editor.getVisibleRanges()[0]
        return {
          instance: editor.getId(), model: editor.getModel().id,
          buffer: editor.getModel().getValue(),
          selection: { ...selection },
          scrollTop: editor.getScrollTop(), firstLine: visible?.startLineNumber,
          width: editor.getLayoutInfo().width,
        }
      })
      await host.evaluate(el => {
        const editor = (el as any).__vueParentComponent.setupState.editor
        editor.setPosition({ lineNumber: 84, column: 1 })
        editor.revealPositionInCenter(editor.getPosition(), 1)
        editor.pushUndoStop()
        editor.executeEdits('layout-test', [{
          range: { startLineNumber: 84, startColumn: 1, endLineNumber: 84, endColumn: 1 },
          text: 'Unsaved draft ',
        }])
        editor.pushUndoStop()
        editor.setSelection({ startLineNumber: 84, startColumn: 1, endLineNumber: 84, endColumn: 8 })
      })
      const before = await editorState()
      expect(before.buffer).toContain('Unsaved draft Editor line')
      expect(before.scrollTop).toBeGreaterThan(0)
      const toggle = layoutButton(page)
      await toggle.click()
      await expect(toggle).toHaveAttribute('data-layout', 'focus')
      await expect.poll(async () => (await editorState()).width).toBeGreaterThan(before.width)
      const { width: focusWidth, ...focus } = await editorState()
      expect(focus).toEqual(Object.fromEntries(Object.entries(before).filter(([key]) => key !== 'width')))
      await toggle.click()
      await expect(toggle).toHaveAttribute('data-layout', 'full')
      await expect.poll(editorState).toEqual(before)
      await testInfo.attach('monaco-geometry', {
        body: JSON.stringify({ normalWidth: before.width, focusWidth, scrollTop: before.scrollTop, firstVisibleLine: before.firstLine, selection: before.selection }),
        contentType: 'application/json',
      })
      const editCommand = (command: 'undo' | 'redo') => host.evaluate((el, command) => {
        const editor = (el as any).__vueParentComponent.setupState.editor
        editor.trigger('layout-test', command, null)
        return editor.getModel().getValue()
      }, command)
      expect(await editCommand('undo')).toBe(raw)
      expect(await editCommand('redo')).toBe(before.buffer)
      await host.evaluate(el => {
        const editor = (el as any).__vueParentComponent.setupState.editor
        editor.setPosition({ lineNumber: 1, column: 1 })
        editor.setScrollTop(0)
      })
      await expect(host.locator('.codicon-folding-collapsed').first()).toBeVisible()
      await expect(host.locator('.view-lines')).not.toContainText('Folded specimen')
    } finally {
      await request.delete('/api/posts/' + path)
    }
  })
})

const emptyCard = (page: Page) => page.locator('.editor-area .content-empty:visible > .empty-state')

/** Sample the browser's painted layout, including the first frame after the
 * click, rather than waiting for Vue and asserting only the final geometry. */
function sampleEmptyFrames(page: Page, clicks = 1) {
  return layoutButton(page).evaluate(async (button, clicks) => {
    const vault = document.querySelector<HTMLElement>('.vault')!
    const editor = vault.querySelector<HTMLElement>('.editor-area')!
    const card = editor.querySelector<HTMLElement>('.content-empty > .empty-state')!
    const hint = card.querySelector<HTMLElement>('.empty-state-hint')!
    const nav = document.querySelector<HTMLElement>('header.navbar')!
    const rect = (el: Element) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    }
    const measure = () => {
      const style = getComputedStyle(vault)
      return {
        state: button.getAttribute('data-layout'),
        card: rect(card), hint: rect(hint), nav: rect(nav),
        columns: style.gridTemplateColumns, rows: style.gridTemplateRows,
        editorRows: getComputedStyle(editor).gridTemplateRows,
        overflow: [vault, editor, document.documentElement].map(el => ({
          x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight,
        })),
        sameCard: card.isConnected && editor.querySelector('.content-empty > .empty-state') === card,
        shown: card.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        tabs: editor.querySelectorAll('.editor-tabs-shell').length,
        status: vault.querySelectorAll('.status-bar-row').length,
      }
    }
    const frames = [measure()]
    for (let count = 0; count < clicks; count++) {
      button.click()
      for (let frame = 0; frame < 4; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        frames.push(measure())
      }
    }
    return frames
  }, clicks)
}

type EmptyFrame = Awaited<ReturnType<typeof sampleEmptyFrames>>[number]

function expectStableEmpty(frames: EmptyFrame[]) {
  const [before] = frames
  for (const frame of frames) {
    for (const part of ['card', 'hint', 'nav'] as const) {
      for (const axis of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(frame[part][axis] - before[part][axis]), `${frame.state}: ${part}.${axis}`).toBeLessThanOrEqual(2)
      }
    }
    expect(frame.shown && frame.sameCard).toBe(true)
    expect(frame.rows).toBe(before.rows)
    expect(frame.editorRows).toBe(before.editorRows)
    expect(frame.rows.split(' ')).toHaveLength(1)
    expect(frame.editorRows.split(' ')).toHaveLength(1)
    expect(frame.tabs).toBe(0)
    expect(frame.status).toBe(0)
    expect(frame.overflow.every(({ x, y }) => x <= 1 && y <= 1)).toBe(true)
    if (frame.state === 'focus') expect(frame.columns).toBe(`${frame.nav.width}px`)
  }
}

for (const viewport of [
  { width: 1440, height: 900, theme: 'light' },
  { width: 1920, height: 1080, theme: 'dark' },
] as const) {
  test.describe(`empty workspace at ${viewport.width}px`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height }, colorScheme: viewport.theme })
    test('keeps empty content and shortcuts fixed on every frame', async ({ page, request }, testInfo) => {
      const path = 'inbox/layout-empty-sample'
      await createDoc(request, path, '# Layout note\n\nOpen and close this document in Focus Layout.', [])
      await page.addInitScript(theme => {
        localStorage.setItem('nuvyn.theme', theme)
        if (!localStorage.getItem('nuvyn.vault.layout')) localStorage.setItem('nuvyn.vault.layout', JSON.stringify({
          activePanel: 'files', sidePanelWidth: 300, rightRailWidth: 510, rightRailTab: 'toc',
          leftSidebarCollapsed: false, rightRailCollapsed: false,
        }))
      }, viewport.theme)
      const trigger = layoutButton(page)
      try {
        await gotoVaultReady(page)
        await expect(emptyCard(page)).toBeVisible()
        await expect(trigger).toHaveAttribute('data-layout', 'full')
        await page.screenshot({ path: testInfo.outputPath('empty-normal.png') })
        const first = await sampleEmptyFrames(page)
        await page.screenshot({ path: testInfo.outputPath('empty-focus.png') })
        await testInfo.attach('startup-empty-frames', { body: JSON.stringify(first), contentType: 'application/json' })
        expect(first.at(-1)?.state).toBe('focus')
        expectStableEmpty(first)
        expectStableEmpty(await sampleEmptyFrames(page))
        const rapidly = await sampleEmptyFrames(page, 4)
        expectStableEmpty(rapidly)
        expect(rapidly.map(frame => frame.state)).toEqual([
          'full', ...Array(4).fill('focus'), ...Array(4).fill('full'),
          ...Array(4).fill('focus'), ...Array(4).fill('full'),
        ])

        await openDoc(page, path)
        await trigger.click()
        await expect(trigger).toHaveAttribute('data-layout', 'focus')
        await page.locator(`[data-tab-id="${path}"] .tab-close`).click()
        await expect(emptyCard(page)).toBeVisible()
        expectStableEmpty(await sampleEmptyFrames(page))
        await expect(trigger).toHaveAttribute('data-layout', 'full')
        expectStableEmpty(await sampleEmptyFrames(page, 2))

        // The mode switch is intentionally absent until a document is open.
        await openDoc(page, path)
        await page.locator('.view-toggle').click()
        await expect(page.locator('.reading-pane article')).toBeVisible()
        await page.locator(`[data-tab-id="${path}"] .tab-close`).click()
        await expect(page.locator('.editor-area.is-read')).toBeVisible()
        await expect(emptyCard(page)).toBeVisible()
        const change = async (side: 'left' | 'right') => {
          await trigger.click({ button: 'right' })
          await option(page, side).click()
        }
        await change('right')
        await expect(trigger).toHaveAttribute('data-layout', 'left')
        expectStableEmpty(await sampleEmptyFrames(page, 2))
        await change('left')
        await change('right')
        await expect(trigger).toHaveAttribute('data-layout', 'right')
        expectStableEmpty(await sampleEmptyFrames(page, 2))

        // Open a real document without reopening the hidden sidebar.
        await trigger.click()
        const pathBefore = page.url()
        await page.locator('.nav-search').click()
        await page.locator('.palette-input input').fill('layout-empty-sample')
        await page.getByRole('option').filter({ hasText: 'layout-empty-sample' }).first().click()
        await expect(page).not.toHaveURL(pathBefore)
        await expect(page.locator('.reading-pane article')).toContainText('Open and close this document')
        await expect(trigger).toHaveAttribute('data-layout', 'focus')
        const tab = page.locator(`[data-tab-id="${path}"]`)
        // Search opens a preview tab; the active tab's close affordance
        // also covers the last-tab transition from read mode.
        await tab.locator('.tab-close').click()
        await expect(emptyCard(page)).toBeVisible()

        await page.setViewportSize({ width: 1200, height: 820 })
        const narrowed = (await sampleEmptyFrames(page, 0))[0]
        expect(narrowed.card.x).toBeGreaterThanOrEqual(0)
        expect(narrowed.card.x + narrowed.card.width).toBeLessThanOrEqual(1200)
        expect(narrowed.overflow.every(({ x, y }) => x <= 1 && y <= 1)).toBe(true)
        expectStableEmpty(await sampleEmptyFrames(page))
        await expect(trigger).toHaveAttribute('data-layout', 'right')
        expectStableEmpty(await sampleEmptyFrames(page, 2))

        // Focus is persisted, but the runtime return target is not. The
        // empty page should already align with the allowed default on reload.
        await trigger.click()
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('nuvyn.vault.layout') ?? '{}')))
          .toMatchObject({ leftSidebarCollapsed: true, rightRailCollapsed: true })
        await page.reload()
        await expect(trigger).toHaveAttribute('data-layout', 'focus')
        await expect(emptyCard(page)).toBeVisible()
        expectStableEmpty(await sampleEmptyFrames(page))
        await expect(trigger).toHaveAttribute('data-layout', 'full')
      } finally {
        await request.delete('/api/posts/' + path)
      }
    })
  })
}
