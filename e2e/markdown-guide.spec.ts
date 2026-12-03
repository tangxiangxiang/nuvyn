import { MARKDOWN_SLASH_COMMANDS } from '../src/components/vault/monacoMarkdown'
import { getMarkdownGuideCategories } from '../src/lib/markdownGuide'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen } from './helpers/workspace-navigation'

test('Note Activity Bar opens a searchable, isolated Markdown guide without changing the active panel', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await gotoVaultReady(page)

  const trigger = page.getByTestId('markdown-guide-trigger')
  await expect(trigger).toBeVisible()
  const explorer = page.getByRole('button', { name: /文件浏览器|Explorer/ })
  const activePanelBefore = await explorer.getAttribute('aria-pressed')
  await trigger.click()

  const dialog = page.getByTestId('markdown-guide-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('heading', { name: /标题、段落与列表|Headings, paragraphs, and lists/ })).toHaveCount(1)
  await expect(dialog.locator('.markdown-guide-rendered h1')).toHaveText(/项目计划|Project plan/)

  const search = page.getByTestId('markdown-guide-search').locator('input')
  await search.fill('basis')
  const result = dialog.locator('.markdown-guide-search-result').filter({ hasText: /Flex 布局|Flex layout/ })
  await expect(result).toBeVisible()
  await result.click()
  await expect(dialog.locator('.markdown-guide-rendered .nuvyn-flex').first()).toBeVisible()
  await expect(dialog.locator('.markdown-guide-rendered .nuvyn-flex img')).toHaveCount(0)
  await expect(dialog.locator('.markdown-guide-rendered table')).toContainText('basis')
  const flex = getMarkdownGuideCategories('zh').find((category) => category.id === 'layout')!.entries[0]!
  const copyButtons = dialog.getByTestId('markdown-guide-copy')
  await expect(copyButtons).toHaveCount(flex.examples.length)
  for (const [index, example] of flex.examples.entries()) {
    await copyButtons.nth(index).click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(example.source)
  }

  await search.fill('formula')
  await dialog.locator('.markdown-guide-search-result').filter({ hasText: /数学公式|Math formulas/ }).click()
  await expect(dialog.locator('.markdown-guide-rendered .katex').first()).toBeVisible()

  await search.fill('line numbers')
  await dialog.locator('.markdown-guide-search-result').filter({ hasText: /代码围栏与元数据|Code fences and metadata/ }).click()
  const codePreview = dialog.locator('.markdown-guide-preview')
  await expect(codePreview.locator('.nuvyn-line-number').first()).toHaveText('10')
  await expect(codePreview.locator('.line.highlighted').first()).toHaveCSS('box-shadow', 'none')
  const diffLine = codePreview.locator('.line.diff.add')
  await expect(diffLine).toHaveCSS('filter', /blur/)
  expect(await diffLine.evaluate((line) => {
    const marker = getComputedStyle(line, '::before')
    return parseFloat(marker.left) + parseFloat(marker.width) <= parseFloat(getComputedStyle(line).paddingLeft)
  })).toBe(true)
  await diffLine.hover()
  await expect(diffLine).toHaveCSS('filter', 'none')

  await search.fill('代码组')
  const codeGroupIndex = await dialog.locator('.markdown-guide-search-result').evaluateAll((buttons) => (
    buttons.findIndex((button) => ['代码组', 'Code Group'].includes(button.querySelector('span')?.textContent?.trim() ?? '')
      && ['代码', 'Code'].includes(button.querySelector('small')?.textContent?.trim() ?? ''))
  ))
  expect(codeGroupIndex).toBeGreaterThanOrEqual(0)
  await dialog.locator('.markdown-guide-search-result').nth(codeGroupIndex).click()
  const codeGroup = dialog.locator('.markdown-guide-rendered .nuvyn-code-group').filter({ has: page.getByRole('tab', { name: 'Python' }) })
  await expect(codeGroup).toBeVisible()
  const pythonTab = codeGroup.getByRole('tab', { name: 'Python' })
  await pythonTab.click()
  await expect(pythonTab).toHaveAttribute('aria-selected', 'true')
  await expect(codeGroup.locator('[role="tabpanel"][aria-hidden="false"]')).toContainText('print("Hello")')

  await search.fill('折叠详情')
  const detailsIndex = await dialog.locator('.markdown-guide-search-result').evaluateAll((buttons) => (
    buttons.findIndex((button) => ['容器与折叠详情', 'Containers and Details'].includes(button.querySelector('span')?.textContent?.trim() ?? ''))
  ))
  expect(detailsIndex).toBeGreaterThanOrEqual(0)
  await dialog.locator('.markdown-guide-search-result').nth(detailsIndex).click()
  const details = dialog.locator('.markdown-guide-rendered details.markdown-container-details').filter({ hasText: '默认收起的补充内容' }).first()
  await expect(details).toBeVisible()
  await expect(details).not.toHaveAttribute('open', '')
  await details.locator('summary').click()
  await expect(details).toHaveAttribute('open', '')

  await search.fill('引用代码文件')
  const commandResult = dialog.locator('.markdown-guide-search-result')
  await expect(commandResult).toHaveCount(1)
  await expect(commandResult.first().locator('span')).toHaveText(/快捷命令|Quick commands/)
  await commandResult.first().click()
  await expect(dialog.locator('.markdown-guide-entry-header h3')).toHaveText(/快捷命令|Quick commands/)
  await expect(dialog.locator('.markdown-guide-rendered table')).toContainText('/snippet')
  await expect(dialog.locator('.markdown-guide-rendered')).not.toContainText('${1:')

  await search.fill('flowchart')
  const mermaidIndex = await dialog.locator('.markdown-guide-search-result').evaluateAll((buttons) => (
    buttons.findIndex((button) => ['Mermaid 流程图', 'Mermaid diagrams'].includes(button.querySelector('span')?.textContent?.trim() ?? ''))
  ))
  expect(mermaidIndex).toBeGreaterThanOrEqual(0)
  await dialog.locator('.markdown-guide-search-result').nth(mermaidIndex).click()
  await expect(dialog.locator('.markdown-guide-rendered [data-mermaid-ready="true"]')).toHaveCount(3)

  await search.fill('mind map')
  const markmapIndex = await dialog.locator('.markdown-guide-search-result').evaluateAll((buttons) => (
    buttons.findIndex((button) => ['Markmap 思维导图', 'Markmap mind map'].includes(button.querySelector('span')?.textContent?.trim() ?? ''))
  ))
  expect(markmapIndex).toBeGreaterThanOrEqual(0)
  await dialog.locator('.markdown-guide-search-result').nth(markmapIndex).click()
  await expect(dialog.locator('.markdown-guide-rendered [data-markmap-ready="true"]')).toHaveCount(1)

  const boardReads: string[] = []
  page.on('request', (request) => {
    if (/\/api\/boards\//u.test(new URL(request.url()).pathname)) boardReads.push(request.url())
  })
  await search.fill('00000000-0000-4000-8000-000000000001')
  await dialog.locator('.markdown-guide-search-result').filter({ hasText: /Board 图形引用|Board embeds/ }).click()
  await expect(dialog.locator('.markdown-guide-rendered')).toContainText(/不运行|without running/)
  expect(boardReads).toEqual([])
  await search.fill('')
  await expect(dialog.locator('.markdown-guide-category-button[aria-current="true"]')).toContainText(/知识链接与资源|Knowledge links and resources/)

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  expect(await explorer.getAttribute('aria-pressed')).toBe(activePanelBefore)
})

test('guide entry changes reset only article scroll and local anchors stay inside the guide', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 560 })
  const slug = `inbox/markdown-guide-link-isolation-${Date.now()}`
  const created: string[] = []
  await createDoc(request, slug, '## Same anchor {#database-transaction}\n\n' + 'Reader content.\n\n'.repeat(70), created)
  try {
    await page.goto(`/vault/${slug}`)
    const toggle = page.getByTestId('view-toggle')
    await expect(toggle).toBeVisible()
    if (/read|阅读/i.test(await toggle.getAttribute('aria-label') ?? '')) await toggle.click()
    const reader = page.locator('.reading-pane')
    await expect(reader.locator('[id="database-transaction"]')).toBeVisible()
    await reader.evaluate((element) => { element.scrollTop = 400 })
    const readerScroll = await reader.evaluate((element) => element.scrollTop)
    expect(readerScroll).toBeGreaterThan(0)
    const trigger = page.getByTestId('markdown-guide-trigger')
    await trigger.click()
    const dialog = page.getByTestId('markdown-guide-dialog')
    const articleScroll = dialog.getByTestId('markdown-guide-article-scroll')
    const search = dialog.getByTestId('markdown-guide-search').locator('input')

    await search.fill('basis')
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /Flex 布局|Flex layout/ }).click()
    await expect(dialog.locator('.markdown-guide-rendered table')).toContainText('basis')
    await articleScroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await expect.poll(() => articleScroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    const bottom = await articleScroll.evaluate((element) => element.scrollTop)

    await search.fill('basis')
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /Flex 布局|Flex layout/ }).click()
    await expect.poll(() => articleScroll.evaluate((element) => element.scrollTop)).toBe(bottom)
    await search.fill('')
    await expect.poll(() => articleScroll.evaluate((element) => element.scrollTop)).toBe(bottom)
    await search.fill('formula')
    await expect.poll(() => articleScroll.evaluate((element) => element.scrollTop)).toBe(bottom)
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /数学公式|Math formulas/ }).click()
    await expect(dialog.locator('.markdown-guide-rendered .katex').first()).toBeVisible()
    await expect.poll(() => articleScroll.evaluate((element) => element.scrollTop)).toBe(0)

    await search.fill('heading anchors')
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /链接与标题锚点|Links and heading anchors/ }).click()
    const initialUrl = page.url()
    const headingLink = dialog.locator('.markdown-guide-rendered a').filter({ hasText: '跳转到本节' })
    await headingLink.click()
    await expect(dialog.locator('[id="database-transaction"]')).toBeFocused()
    await expect.poll(() => articleScroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    const autoLink = dialog.getByRole('link', { name: '自动标题锚点' })
    await autoLink.press('Enter')
    await expect(dialog.locator('[id="checklist"]')).toBeFocused()
    const footnote = dialog.locator('.footnote-ref a')
    const referenceId = await footnote.getAttribute('id')
    const target = await footnote.getAttribute('href')
    expect(target).toMatch(/^#fn/u)
    await footnote.press('Enter')
    await expect(dialog.locator(`[id="${target!.slice(1)}"]`)).toBeFocused()
    await dialog.locator('a.footnote-backref').press('Enter')
    await expect(dialog.locator(`[id="${referenceId}"]`)).toBeFocused()
    expect(page.url()).toBe(initialUrl)

    const externalLink = dialog.locator('.markdown-guide-rendered a[href^="https://"]').first()
    const pageCount = page.context().pages().length
    await externalLink.press('Enter')
    await externalLink.click({ modifiers: ['Meta'] })
    await externalLink.click({ modifiers: ['Control'] })
    await externalLink.click({ button: 'middle' })
    await externalLink.click()
    await search.fill('wiki link')
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /Wiki 链接|Wiki links/ }).click()
    await dialog.locator('.markdown-guide-rendered a.wiki-link').first().click()
    expect(page.context().pages()).toHaveLength(pageCount)
    expect(page.url()).toBe(initialUrl)
    expect(await reader.evaluate((element) => element.scrollTop)).toBe(readerScroll)

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await trigger.click()
    await expect(dialog.locator('.markdown-guide-rendered h1')).toContainText(/项目计划|Project plan/)
    await expect.poll(() => articleScroll.evaluate((element) => element.scrollTop)).toBe(0)
    await page.keyboard.press('Escape')
  } finally {
    await cleanupCreatedPaths(request, created)
  }
})

test('mobile guide stays within the viewport and preserves an unsaved Note draft', async ({ page, request }) => {
  const slug = `inbox/markdown-guide-${Date.now()}`
  const created: string[] = []
  await createDoc(request, slug, '# Saved source\n', created)

  try {
    await gotoVaultReady(page)
    await openDoc(page, slug)
    const editor = page.locator('.monaco-host')
    const draft = '# Unsaved guide check\n\nThe editor stays mounted.'
    await editor.evaluate((host, value) => {
      const instance = (host as any).__vueParentComponent.setupState.editor
      instance.getModel().setValue(value)
    }, draft)
    await expect.poll(() => editor.evaluate((host) => (
      (host as any).__vueParentComponent.setupState.editor.getValue()
    ))).toBe(draft)

    await page.setViewportSize({ width: 390, height: 844 })
    await ensureVaultLeftDrawerOpen(page)
    const trigger = page.getByTestId('markdown-guide-trigger')
    await expect(trigger).toBeVisible()
    await trigger.click()
    const dialog = page.getByTestId('markdown-guide-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.markdown-guide-compact-nav')).toBeVisible()
    const bounds = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width }
    })
    expect(bounds.left).toBeGreaterThanOrEqual(0)
    expect(bounds.right).toBeLessThanOrEqual(390)
    expect(bounds.top).toBeGreaterThanOrEqual(0)
    expect(bounds.bottom).toBeLessThanOrEqual(844)

    const articleScroll = dialog.getByTestId('markdown-guide-article-scroll')
    const browse = dialog.getByRole('button', { name: /浏览语法|Browse syntax/ })
    await browse.click()
    const search = dialog.getByTestId('markdown-guide-search').locator('input')
    await search.fill('quick commands')
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /快捷命令|Quick commands/ }).click()
    const commandTable = dialog.locator('.markdown-guide-reference .table-scroll')
    await expect(commandTable.locator('tbody tr')).toHaveCount(MARKDOWN_SLASH_COMMANDS.length)
    expect(await commandTable.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0)

    await browse.click()
    await search.fill('basis')
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /Flex 布局|Flex layout/ }).click()
    await expect(search).toBeHidden()
    await expect(browse).toBeFocused()
    await expect(dialog.locator('.markdown-guide-preview .nuvyn-flex').first()).toBeVisible()
    await dialog.getByRole('button', { name: /Markdown 写法|Markdown source/ }).click()
    await expect(dialog.locator('.markdown-guide-code').first()).toContainText('direction=row')
    await expect(dialog.locator('.markdown-guide-rendered table')).toContainText('basis')
    const scrollMetrics = await articleScroll.evaluate((element) => ({
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
      canScroll: element.scrollHeight > element.clientHeight,
    }))
    expect(scrollMetrics.height).toBeGreaterThan(0)
    expect(scrollMetrics.canScroll).toBe(true)
    const guideTable = dialog.locator('.markdown-guide-rendered .table-scroll').last()
    const tableOverflow = await guideTable.evaluate((element) => element.scrollWidth - element.clientWidth)
    expect(tableOverflow).toBeGreaterThan(0)
    await expect(guideTable).toHaveAttribute('tabindex', '0')
    await guideTable.press('ArrowRight')
    await expect.poll(() => guideTable.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
    await guideTable.evaluate((element) => { element.scrollLeft = 0 })
    await articleScroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await expect.poll(() => articleScroll.evaluate((element) => Math.ceil(element.scrollTop + element.clientHeight))).toBeGreaterThanOrEqual(scrollMetrics.scrollHeight)

    for (const viewport of [{ width: 390, height: 568 }, { width: 320, height: 568 }]) {
      await page.setViewportSize(viewport)
      const compactBounds = await dialog.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const article = element.querySelector<HTMLElement>('[data-testid="markdown-guide-article-scroll"]')
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          articleHeight: article?.clientHeight ?? 0,
          articleScrollHeight: article?.scrollHeight ?? 0,
        }
      })
      expect(compactBounds.left).toBeGreaterThanOrEqual(0)
      expect(compactBounds.right).toBeLessThanOrEqual(viewport.width)
      expect(compactBounds.top).toBeGreaterThanOrEqual(0)
      expect(compactBounds.bottom).toBeLessThanOrEqual(viewport.height)
      expect(compactBounds.articleHeight).toBeGreaterThan(0)
      expect(compactBounds.articleScrollHeight).toBeGreaterThan(compactBounds.articleHeight)
      await articleScroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
      await expect.poll(() => articleScroll.evaluate((element) => Math.ceil(element.scrollTop + element.clientHeight))).toBeGreaterThanOrEqual(compactBounds.articleScrollHeight)
    }

    await browse.click()
    await search.fill('flowchart')
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /Mermaid 流程图|Mermaid diagrams/ }).click()
    await dialog.getByRole('button', { name: /预览效果|Preview/ }).click()
    const diagrams = dialog.locator('[data-mermaid-ready="true"]')
    await expect(diagrams).toHaveCount(3)
    const diagramHeight = await diagrams.first().evaluate(element => element.clientHeight)
    expect(diagramHeight).toBeGreaterThan(0)
    expect(diagramHeight).toBeLessThan(await articleScroll.evaluate(element => element.clientHeight))
    await articleScroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await expect.poll(() => articleScroll.evaluate((element) => (
      element.scrollHeight - Math.ceil(element.scrollTop + element.clientHeight)
    ))).toBeLessThanOrEqual(1)

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect.poll(() => editor.evaluate((host) => (
      (host as any).__vueParentComponent.setupState.editor.getValue()
    ))).toBe(draft)
  } finally {
    await cleanupCreatedPaths(request, created)
  }
})

test('guide tablet layouts stay inside short and portrait viewports', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 640 })
  await gotoVaultReady(page)
  await ensureVaultLeftDrawerOpen(page)
  const trigger = page.getByTestId('markdown-guide-trigger')
  await expect(trigger).toBeVisible()
  await trigger.click()
  const dialog = page.getByTestId('markdown-guide-dialog')
  await expect(dialog).toBeVisible()
  const search = dialog.getByTestId('markdown-guide-search').locator('input')
  await search.fill('basis')
  await dialog.locator('.markdown-guide-search-result').filter({ hasText: /Flex layout|Flex 布局/ }).click()
  await expect(dialog.locator('.markdown-guide-rendered table')).toContainText('basis')

  for (const viewport of [{ width: 1024, height: 640 }, { width: 768, height: 1024 }]) {
    if (page.viewportSize()?.width !== viewport.width || page.viewportSize()?.height !== viewport.height) {
      await page.setViewportSize(viewport)
    }
    await expect(dialog).toBeVisible()
    const articleScroll = dialog.getByTestId('markdown-guide-article-scroll')
    await expect(articleScroll).toBeVisible()
    const metrics = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const article = element.querySelector<HTMLElement>('[data-testid="markdown-guide-article-scroll"]')
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        articleHeight: article?.clientHeight ?? 0,
        articleScrollHeight: article?.scrollHeight ?? 0,
      }
    })
    expect(metrics.left).toBeGreaterThanOrEqual(0)
    expect(metrics.right).toBeLessThanOrEqual(viewport.width)
    expect(metrics.top).toBeGreaterThanOrEqual(0)
    expect(metrics.bottom).toBeLessThanOrEqual(viewport.height)
    expect(metrics.articleHeight).toBeGreaterThan(0)
    expect(metrics.articleScrollHeight).toBeGreaterThan(metrics.articleHeight)
    const guideTable = dialog.locator('.markdown-guide-rendered .table-scroll').last()
    const tableOverflow = await guideTable.evaluate((element) => element.scrollWidth - element.clientWidth)
    expect(tableOverflow).toBeGreaterThan(0)
    await guideTable.evaluate((element) => { element.scrollLeft = element.scrollWidth })
    await expect.poll(() => guideTable.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
    await guideTable.evaluate((element) => { element.scrollLeft = 0 })
    await articleScroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await expect.poll(() => articleScroll.evaluate((element) => Math.ceil(element.scrollTop + element.clientHeight))).toBeGreaterThanOrEqual(metrics.articleScrollHeight)
    await dialog.screenshot({ path: testInfo.outputPath(`markdown-guide-tablet-${viewport.width}x${viewport.height}-parameters.png`) })
    await articleScroll.evaluate((element) => { element.scrollTop = 0 })
    await dialog.screenshot({ path: testInfo.outputPath(`markdown-guide-tablet-${viewport.width}x${viewport.height}.png`) })
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('slash commands stay in one searchable reference and sample resources remain local', async ({ page }, testInfo) => {
  await gotoVaultReady(page)
  await page.getByTestId('markdown-guide-trigger').click()
  const dialog = page.getByTestId('markdown-guide-dialog')
  const title = dialog.locator('.markdown-guide-entry-header h3')
  const search = dialog.getByTestId('markdown-guide-search').locator('input')
  await dialog.getByRole('button', { name: /^(编辑器|Editor)$/ }).click()
  const command = dialog.getByRole('button', { name: /^(快捷命令|Quick commands)$/ })
  await expect(command).toHaveCount(1)
  await expect(dialog.locator('.markdown-guide-category-entries button')).toHaveCount(2)
  await command.click()
  await expect(dialog.locator('tbody tr')).toHaveCount(MARKDOWN_SLASH_COMMANDS.length)
  await expect(dialog.getByTestId('markdown-guide-copy')).toHaveCount(0)
  for (const value of ['/flex', '/emoji', '/heading 1', '代码组', '引用代码文件']) {
    await search.fill(value)
    await dialog.locator('.markdown-guide-search-result').filter({ hasText: /快捷命令|Quick commands/ }).click()
    await expect(title).toHaveText(/快捷命令|Quick commands/)
  }
  await dialog.screenshot({ path: testInfo.outputPath('markdown-guide-commands.png') })
  const resourceReads: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/') && /markdown-guide(?:%2F|\/)|attachments(?:%2F|\/)/iu.test(request.url())) {
      resourceReads.push(request.url())
    }
  })
  for (const [query, title, preview] of [
    ['code-group', /^(代码组|Code Group)$/, 'This is still a labeled, closed code fence.'],
    ['snippet', /^Snippet/, 'export const answer = 42'],
    ['include', /^Include/, 'Relative Include paths resolve from the file that contains the directive.'],
  ] as const) {
    await search.fill(query)
    await dialog.locator('.markdown-guide-search-result').filter({ has: page.locator('span', { hasText: title }) }).click()
    await expect(dialog.locator('.markdown-guide-rendered')).toContainText(preview)
    await expect(dialog.locator('.markdown-resource-error')).toHaveCount(0)
    await dialog.screenshot({ path: testInfo.outputPath(`markdown-guide-${query}.png`) })
  }
  expect(resourceReads).toEqual([])
})

for (const brand of ['ink', 'violet']) {
  test(`Markdown Guide renders in both ${brand} display modes`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('nuvyn.appearance.brand', value), brand)
    await gotoVaultReady(page)
    await expect(page.locator('html')).toHaveAttribute('data-brand-theme', brand)
    const trigger = page.getByTestId('markdown-guide-trigger')
    const themeButton = page.getByRole('button', { name: /Theme:/ })
    const dialog = page.getByTestId('markdown-guide-dialog')

    for (const theme of ['light', 'dark']) {
      await expect(themeButton).toHaveAccessibleName(new RegExp(theme, 'i'))
      await trigger.click()
      await expect(dialog.locator('.markdown-guide-rendered h1')).toBeVisible()
      await dialog.screenshot({ path: testInfo.outputPath(`markdown-guide-${brand}-${theme}.png`) })
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
      if (theme === 'light') await themeButton.click()
    }
  })
}
