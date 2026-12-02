import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen } from './helpers/workspace-navigation'

test('Note Activity Bar opens a searchable, copyable Markdown guide without changing the active panel', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await gotoVaultReady(page)

  const trigger = page.getByTestId('markdown-guide-trigger')
  await expect(trigger).toBeVisible()
  const explorer = page.getByRole('button', { name: /文件浏览器|Explorer/ })
  const activePanelBefore = await explorer.getAttribute('aria-pressed')
  await trigger.click()

  const dialog = page.getByTestId('markdown-guide-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.markdown-guide-rendered h1')).toHaveText(/项目计划|Project plan/)

  const search = page.getByTestId('markdown-guide-search').locator('input')
  await search.fill('basis')
  const result = dialog.locator('.markdown-guide-search-result').filter({ hasText: /Flex 布局|Flex layout/ })
  await expect(result).toBeVisible()
  await result.click()
  await expect(dialog.locator('.markdown-guide-rendered .nuvyn-flex').first()).toBeVisible()
  await expect(dialog.locator('.markdown-guide-rendered .nuvyn-flex img')).toHaveCount(0)
  await expect(dialog.locator('.markdown-guide-rendered table')).toContainText('basis')
  await dialog.getByTestId('markdown-guide-copy').click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('direction=row')

  await search.fill('formula')
  await dialog.locator('.markdown-guide-search-result').filter({ hasText: /数学公式|Math formulas/ }).click()
  await expect(dialog.locator('.markdown-guide-rendered .katex').first()).toBeVisible()

  await search.fill('代码组')
  const codeGroupIndex = await dialog.locator('.markdown-guide-search-result').evaluateAll((buttons) => (
    buttons.findIndex((button) => ['代码组', 'Code Group'].includes(button.querySelector('span')?.textContent?.trim() ?? '')
      && ['代码', 'Code'].includes(button.querySelector('small')?.textContent?.trim() ?? ''))
  ))
  expect(codeGroupIndex).toBeGreaterThanOrEqual(0)
  await dialog.locator('.markdown-guide-search-result').nth(codeGroupIndex).click()
  const codeGroup = dialog.locator('.markdown-guide-rendered .nuvyn-code-group')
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
  const details = dialog.locator('.markdown-guide-rendered details.markdown-container-details')
  await expect(details).toBeVisible()
  await expect(details).not.toHaveAttribute('open', '')
  await details.locator('summary').click()
  await expect(details).toHaveAttribute('open', '')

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
      return { left: rect.left, right: rect.right, width: rect.width }
    })
    expect(bounds.left).toBeGreaterThanOrEqual(0)
    expect(bounds.right).toBeLessThanOrEqual(390)

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect.poll(() => editor.evaluate((host) => (
      (host as any).__vueParentComponent.setupState.editor.getValue()
    ))).toBe(draft)
  } finally {
    await cleanupCreatedPaths(request, created)
  }
})

test('Markdown Guide renders in both display themes', async ({ page }, testInfo) => {
  await gotoVaultReady(page)
  const trigger = page.getByTestId('markdown-guide-trigger')
  const themeButton = page.getByRole('button', { name: /Theme:/ })
  await expect(themeButton).toHaveAccessibleName(/Light/)

  await trigger.click()
  const dialog = page.getByTestId('markdown-guide-dialog')
  await expect(dialog.locator('.markdown-guide-rendered h1')).toBeVisible()
  await dialog.screenshot({ path: testInfo.outputPath('markdown-guide-light.png') })
  await page.keyboard.press('Escape')

  await themeButton.click()
  await expect(themeButton).toHaveAccessibleName(/Dark/)
  await trigger.click()
  await expect(dialog.locator('.markdown-guide-rendered h1')).toBeVisible()
  await dialog.screenshot({ path: testInfo.outputPath('markdown-guide-dark.png') })
  await page.keyboard.press('Escape')
})
