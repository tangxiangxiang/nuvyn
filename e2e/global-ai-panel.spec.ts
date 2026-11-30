import { expect, test, type Locator } from './fixtures/auth'
import {
  cleanupCreatedPaths,
  createDoc,
  gotoVaultReady,
  interceptAiChat,
  interceptAiChatGated,
  jsonResponse,
  sse,
  sendAi,
} from './helpers/edit-program'
import type { AnyRecord } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen, selectWorkspace } from './helpers/workspace-navigation'
import { unlockDiary } from './helpers/diary-life'
import {
  boardCard,
  clearBoardRecovery,
  createBoardThroughUi,
  deleteBoardIfExists,
  goBackToBoardHome,
  waitForEditorReady,
} from './helpers/board'

async function computedColorForToken(
  element: Locator,
  property: 'backgroundColor' | 'color',
  token: string,
): Promise<{ actual: string; expected: string }> {
  return computedColorForCssValue(element, property, `var(${token})`)
}

async function computedColorForCssValue(
  element: Locator,
  property: 'backgroundColor' | 'color',
  value: string,
): Promise<{ actual: string; expected: string }> {
  return element.evaluate((node, args) => {
    const probe = document.createElement('span')
    if (args.property === 'backgroundColor') probe.style.backgroundColor = args.value
    else probe.style.color = args.value
    document.body.append(probe)
    const expected = getComputedStyle(probe)[args.property]
    probe.remove()
    return { actual: getComputedStyle(node)[args.property], expected }
  }, { property, value })
}

async function waitForStableRect(element: Locator): Promise<void> {
  let previous = ''
  let stableSamples = 0
  await expect.poll(async () => {
    const rect = await element.evaluate(node => {
      const bounds = node.getBoundingClientRect()
      return [bounds.x, bounds.y, bounds.width, bounds.height].map(value => Math.round(value * 10) / 10)
    })
    const current = rect.join(',')
    stableSamples = current === previous ? stableSamples + 1 : 0
    previous = current
    return stableSamples >= 2
  }).toBe(true)
}

test.describe('AI history keyboard interaction', () => {
  test.beforeEach(async ({ page }) => {
    let session = { id: 21, title: 'Saved conversation', createdAt: 1, updatedAt: 1 }
    await page.route('**/api/ai/**', async (route) => {
      const request = route.request()
      switch (new URL(request.url()).pathname) {
        case '/api/ai/active': return route.fulfill(jsonResponse({ activeId: session.id, activeSession: session, configured: true }))
        case '/api/ai/sessions': return route.fulfill(jsonResponse([session]))
        case '/api/ai/sessions/21/messages': return route.fulfill(jsonResponse([]))
        case '/api/ai/sessions/21':
          expect(request.method()).toBe('PATCH')
          session = { ...session, title: request.postDataJSON().title }
          return route.fulfill(jsonResponse(session))
        default: return route.fallback()
      }
    })
    await gotoVaultReady(page)
    await page.getByTestId('global-ai-trigger').click()
    await page.getByTestId('global-ai-history').click()
    await expect(page.locator('.ai-sp-name')).toHaveText('Saved conversation')
  })

  test('Escape cancels rename, then closes history, then closes the panel', async ({ page }) => {
    const history = page.locator('.ai-sp-dialog')
    const panel = page.getByTestId('global-ai-panel')
    await history.getByRole('button', { name: /重命名|Rename/ }).click()
    const input = history.getByRole('textbox')
    await expect(input).toBeFocused()
    await input.fill('Discard this name')
    await page.keyboard.press('Escape')
    await expect(history).toBeVisible()
    await expect(history.locator('.ai-sp-name')).toHaveText('Saved conversation')
    await expect(history.locator('.ai-sp-close')).toBeFocused()

    await page.keyboard.press('Shift+Tab')
    await expect(history.locator('.ai-sp-new')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(history.locator('.ai-sp-close')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(history).toBeHidden()
    await expect(panel).toBeVisible()
    await expect(panel.getByTestId('global-ai-history')).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(page.getByTestId('global-ai-trigger')).toBeFocused()
  })

  test('Escape closes delete confirmation before history and Enter renames once', async ({ page }) => {
    const history = page.locator('.ai-sp-dialog')
    const writes: string[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/ai/sessions/21') writes.push(request.method())
    })
    await history.getByRole('button', { name: /删除|Delete/ }).click()
    const confirmation = page.getByRole('dialog', { name: /Saved conversation/ })
    const cancel = confirmation.getByRole('button', { name: /取消|Cancel/ })
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(confirmation.locator('button:focus')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(confirmation).toBeHidden()
    await expect(history).toBeVisible()
    await expect(history.getByRole('button', { name: /删除|Delete/ })).toBeFocused()
    await expect(history.locator('.ai-sp-name')).toHaveText('Saved conversation')
    expect(writes).toEqual([])
    await page.keyboard.press('Escape')
    await expect(history).toBeHidden()
    await expect(page.getByTestId('global-ai-panel')).toBeVisible()
    await page.getByTestId('global-ai-history').click()

    await history.getByRole('button', { name: /重命名|Rename/ }).click()
    const input = history.getByRole('textbox')
    await input.fill('Updated conversation')
    await input.press('Enter')
    await expect(history.locator('.ai-sp-name')).toHaveText('Updated conversation')
    expect(writes).toEqual(['PATCH'])
    await expect(history.locator('.ai-sp-close')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(history).toBeHidden()
    await expect(page.getByTestId('global-ai-panel')).toBeVisible()
  })
})

test('global AI drag position persists, stays in view, and resets on title double-click', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await gotoVaultReady(page)
  const trigger = page.getByTestId('global-ai-trigger')
  await trigger.click()
  const panel = page.getByTestId('global-ai-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toHaveCSS('transform', 'none')
  await expect(panel.locator('.ai-quick-prompt')).toHaveCount(3)

  const initial = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return { left: rect.left, top: rect.top }
  })
  const dragRegion = panel.locator('.ai-floating-drag-region')
  const box = await dragRegion.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(box!.x + box!.width / 2 - 110, box!.y + box!.height / 2 + 42, { steps: 5 })
  await page.mouse.up()

  const moved = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return { left: rect.left, top: rect.top }
  })
  expect(moved.left).toBeLessThan(initial.left)
  expect(moved.top).toBeGreaterThan(initial.top)
  expect(moved.left).toBeGreaterThanOrEqual(8)
  expect(moved.top).toBeGreaterThanOrEqual(await page.locator('.navbar').evaluate((element) => element.getBoundingClientRect().bottom + 8))

  await panel.getByTestId('global-ai-close').click()
  await expect(panel).toBeHidden()
  await trigger.click()
  await expect(panel).toBeVisible()
  await expect(panel).toHaveCSS('transform', 'none')
  await expect.poll(() => panel.evaluate((element) => element.getBoundingClientRect().left)).toBeCloseTo(moved.left, 0)

  await page.reload()
  await gotoVaultReady(page)
  await page.getByTestId('global-ai-trigger').click()
  await expect(panel).toHaveCSS('transform', 'none')
  const restored = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return { left: rect.left, top: rect.top }
  })
  expect(restored.left).toBeCloseTo(moved.left, 0)
  expect(restored.top).toBeCloseTo(moved.top, 0)

  await panel.locator('.ai-floating-drag-region').dblclick()
  const reset = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return { left: rect.left, top: rect.top }
  })
  expect(reset.left).toBeGreaterThan(moved.left)
  expect(reset.top).toBeLessThan(moved.top)
})

test('global AI maximizes below the navbar and restores its floating position and state', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  await gotoVaultReady(page)
  const trigger = page.getByTestId('global-ai-trigger')
  await trigger.click()
  const panel = page.getByTestId('global-ai-panel')
  const input = panel.locator('textarea')
  await expect(panel).toBeVisible()
  await expect(panel).not.toHaveClass(/\bis-maximized\b/)
  await expect(panel.getByTestId('global-ai-maximize')).toHaveAttribute('aria-label', /最大化|Maximize/)
  await input.fill('Draft survives display changes')
  await expect(panel).toHaveCSS('transform', 'none')
  await expect(panel).toHaveCSS('opacity', '1')
  await page.screenshot({ path: testInfo.outputPath('ai-panel-floating.png') })
  const documentWidthBeforeMaximize = await page.evaluate(() => document.documentElement.scrollWidth)

  await panel.getByTestId('global-ai-maximize').click()
  await expect(panel).toHaveClass(/\bis-maximized\b/)
  await expect(panel.getByTestId('global-ai-maximize')).toHaveAttribute('aria-label', /还原窗口|Restore window/)
  await page.screenshot({ path: testInfo.outputPath('ai-panel-maximized.png') })
  const lightBackground = await panel.evaluate(element => getComputedStyle(element).backgroundColor)
  await page.locator('.navbar .theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(() => panel.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(lightBackground)
  await page.locator('.navbar .theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  for (const width of [1920, 1440, 1280, 1024, 768]) {
    await page.setViewportSize({ width, height: 960 })
    await expect.poll(async () => panel.evaluate(element => element.getBoundingClientRect().width)).toBe(width)
    const layout = await panel.evaluate((element) => {
      const panelRect = element.getBoundingClientRect()
      const navbar = document.querySelector('.navbar')!.getBoundingClientRect()
      const triggerRect = document.querySelector('[data-testid="immersive-global-ai-trigger"]')?.getBoundingClientRect()
      const messageList = element.querySelector('.ai-message-list')!.getBoundingClientRect()
      const composerCard = element.querySelector('.ai-composer-card')!.getBoundingClientRect()
      return {
        left: panelRect.left,
        right: panelRect.right,
        top: panelRect.top,
        bottom: panelRect.bottom,
        chromeBottom: Math.max(navbar.bottom, triggerRect?.bottom ?? 0),
        borderRadius: getComputedStyle(element).borderRadius,
        boxShadow: getComputedStyle(element).boxShadow,
        messageLeft: messageList.left,
        messageRight: messageList.right,
        composerLeft: composerCard.left,
        composerRight: composerCard.right,
        messageWidth: messageList.width,
        composerWidth: composerCard.width,
        panelWidth: panelRect.width,
        panelScrollWidth: element.scrollWidth,
        panelClientWidth: element.clientWidth,
      }
    })
    expect(layout.left).toBe(0)
    expect(layout.right).toBe(width)
    expect(layout.top).toBeCloseTo(layout.chromeBottom, 0)
    expect(layout.bottom).toBe(960)
    expect(layout.borderRadius).toBe('0px')
    expect(layout.boxShadow).toBe('none')
    expect(layout.messageWidth).toBeLessThanOrEqual(860)
    expect(layout.composerWidth).toBeLessThanOrEqual(860)
    expect(layout.panelScrollWidth).toBeLessThanOrEqual(layout.panelClientWidth)
    expect(Math.abs(layout.messageLeft - layout.composerLeft)).toBeLessThanOrEqual(1)
    expect(Math.abs(layout.messageRight - layout.composerRight)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => getComputedStyle(document.body).overflowX)).toBe('hidden')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(Math.max(width, documentWidthBeforeMaximize))
  }

  for (const width of [430, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(panel).toHaveClass(/\bis-mobile\b/)
    await expect(panel).not.toHaveClass(/\bis-maximized\b/)
    await expect(panel.getByTestId('global-ai-maximize')).toHaveCount(0)
    await expect(panel).toHaveCSS('width', `${width}px`)
    const mobileWidths = await panel.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }))
    expect(mobileWidths.scroll).toBeLessThanOrEqual(mobileWidths.client)
  }

  await page.setViewportSize({ width: 1024, height: 768 })
  await expect(panel).toHaveClass(/\bis-maximized\b/)
  await expect.poll(async () => panel.evaluate(element => element.getBoundingClientRect().bottom)).toBe(768)
  expect(await input.inputValue()).toBe('Draft survives display changes')

  await panel.getByTestId('global-ai-close').click()
  await expect(panel).toBeHidden()
  await expect(panel).not.toHaveClass(/\bis-maximized\b/)
  expect(await page.evaluate(() => document.body.matches(':has(.ai-panel.is-maximized)'))).toBe(false)
  await trigger.click()
  await expect(panel).toBeVisible()
  await expect(panel).toHaveClass(/\bis-maximized\b/)
  expect(await page.evaluate(() => document.body.matches(':has(.ai-panel.is-maximized)'))).toBe(true)
  expect(await input.inputValue()).toBe('Draft survives display changes')

  await panel.getByTestId('global-ai-maximize').click()
  await expect(panel).not.toHaveClass(/\bis-maximized\b/)
  await expect.poll(async () => panel.evaluate((element) => {
    const navbarBottom = document.querySelector('.navbar')!.getBoundingClientRect().bottom
    const immersiveTriggerBottom = document.querySelector('[data-testid="immersive-global-ai-trigger"]')?.getBoundingClientRect().bottom ?? 0
    return element.getBoundingClientRect().top - Math.max(navbarBottom, immersiveTriggerBottom) - 8
  })).toBeGreaterThanOrEqual(0)
  const restored = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const navbarBottom = document.querySelector('.navbar')!.getBoundingClientRect().bottom
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, navbarBottom }
  })
  expect(restored.left).toBeGreaterThanOrEqual(8)
  expect(restored.right).toBeLessThanOrEqual(1024 - 8)
  expect(restored.top).toBeGreaterThanOrEqual(restored.navbarBottom + 8)
  expect(restored.bottom).toBeLessThanOrEqual(768 - 8)
  expect(await input.inputValue()).toBe('Draft survives display changes')
})

test('model selection uses configured Profiles, preserves drafts, and persists by workspace', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  const chatBodies: AnyRecord[] = []
  await interceptAiChat(page, chatBodies)
  await page.route('**/api/ai/profiles', route => route.fulfill(jsonResponse({
    profiles: [
      { id: 'fixture-claude', name: 'Claude profile', provider: 'anthropic', baseURL: '', model: 'claude-fixture', configured: true, maskedKey: '••••••••', createdAt: 1, updatedAt: 1 },
      { id: 'fixture-minimax', name: 'MiniMax profile', provider: 'openai', baseURL: '', model: 'MiniMax-M3.1-Flash', configured: true, maskedKey: '••••••••', createdAt: 2, updatedAt: 2 },
    ],
    activeProfileId: 'fixture-claude',
  })))
  await gotoVaultReady(page)
  await page.getByTestId('global-ai-trigger').click()
  const panel = page.getByTestId('global-ai-panel')
  const selector = panel.getByTestId('ai-model-selector')
  const input = panel.locator('textarea.ai-input')
  await expect(selector).toContainText('claude-fixture')
  await input.fill('Keep this draft while I change models')
  await selector.click()
  await panel.getByTestId('ai-model-option-fixture-minimax').click()
  await expect(selector).toContainText('MiniMax-M3.1-Flash')
  await expect(input).toHaveValue('Keep this draft while I change models')

  await sendAi(page, 'Use the selected model')
  await expect.poll(() => chatBodies.length).toBe(1)
  expect(chatBodies[0]).toMatchObject({ profileId: 'fixture-minimax' })

  await selectWorkspace(page, 'ledger')
  await expect(selector).toContainText('claude-fixture')
  await selectWorkspace(page, 'note')
  await expect(selector).toContainText('MiniMax-M3.1-Flash')
  await page.reload()
  await gotoVaultReady(page)
  await page.getByTestId('global-ai-trigger').click()
  await expect(page.getByTestId('global-ai-panel').getByTestId('ai-model-selector')).toContainText('MiniMax-M3.1-Flash')
})

test('an in-flight Note response survives a workspace switch and later requests get no Ledger context', async ({ page, request }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  const slug = `inbox/e2e-global-ai-${Date.now()}`
  const created: string[] = []
  const chatBodies: AnyRecord[] = []
  let releaseStream!: () => void
  const streamGate = new Promise<void>((resolve) => { releaseStream = resolve })
  try {
    await createDoc(request, slug, '# Global AI context test\n\nA Note snapshot.', created)
    await interceptAiChatGated(page, chatBodies, streamGate, () => [
      sse('user', { id: 1 }),
      sse('token', { text: 'stream finished after switching workspaces' }),
      sse('done', { userId: 1, assistantId: 2 }),
    ].join(''))
    await page.route('**/api/ai/ledger-session', route => route.fulfill(jsonResponse({
      session: { id: 2, title: 'AI Finance', createdAt: 1, updatedAt: 1 }, messages: [],
    })))
    await gotoVaultReady(page)
    await ensureVaultLeftDrawerOpen(page)
    const row = page.locator(`[data-tree-key="file:${slug}"]`)
    if (!(await row.isVisible().catch(() => false))) {
      await page.locator(`[data-tree-key="folder:${slug.split('/')[0]}"]`).click()
    }
    await expect(row).toBeVisible()
    await row.locator(':scope > .row-line').dblclick()
    await expect(page.locator('.editor-pane .monaco-editor .view-lines').first()).toBeVisible()
    await page.getByTestId('global-ai-trigger').click()
    const panel = page.getByTestId('global-ai-panel')
    await expect(panel).toBeVisible()
    await expect(panel.locator('.ai-quick-prompt')).toHaveCount(3)

    await sendAi(page, 'capture the current Note')
    await expect.poll(() => chatBodies.length).toBe(1)
    expect(chatBodies[0]?.liveContext?.identity?.path).toBe(slug)

    const historyButton = panel.getByTestId('global-ai-history')
    await historyButton.click()
    const historyDialog = page.locator('.ai-sp-dialog')
    await expect(historyDialog.locator('.ai-sp-close')).toBeFocused()
    await expect(historyDialog.locator('.ai-sp-new')).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(historyDialog).toBeHidden()
    await expect(historyButton).toBeFocused()

    await selectWorkspace(page, 'ledger')
    await expect(page).toHaveURL(/\/ledger(?:\/|$)/)
    await expect(panel).toBeVisible()
    releaseStream()
    await expect(panel.getByText('stream finished after switching workspaces')).toHaveCount(0)

    await sendAi(page, 'ordinary Ledger workspace question')
    await expect.poll(() => chatBodies.length).toBe(2)
    expect(chatBodies[1]).toMatchObject({ sessionId: 2, ledgerAnalysis: true })
    expect(chatBodies[1]).not.toHaveProperty('liveContext')
    expect(JSON.stringify(chatBodies[1])).not.toContain(slug)
    await selectWorkspace(page, 'note')
    await expect(panel.getByText('stream finished after switching workspaces')).toBeVisible()

    await selectWorkspace(page, 'board')
    await expect(page).toHaveURL(/\/board(?:\/|$)/)
    await expect.poll(async () => (
      await page.getByTestId('global-ai-trigger').count()
      + await page.getByTestId('immersive-global-ai-trigger').count()
    )).toBeGreaterThan(0)
    await expect(panel).toBeVisible()
  } finally {
    releaseStream()
    await cleanupCreatedPaths(request, created)
  }
})

test('a workspace modal takes priority over the floating AI panel and consumes the first Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await gotoVaultReady(page)
  const trigger = page.getByTestId('global-ai-trigger')
  await trigger.click()
  const panel = page.getByTestId('global-ai-panel')
  await expect(panel).toBeVisible()

  await page.locator('.mobile-workspace-selector').click()
  const workspaceDialog = page.locator('#workspace-switcher-dialog')
  await expect(workspaceDialog).toBeVisible()
  await expect(panel).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(workspaceDialog).toBeHidden()
  await expect(panel).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-pressed', 'true')

  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('Diary and Board show a non-interactive AI status while Note and Ledger keep separate drafts', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'language', { configurable: true, get: () => 'zh-CN' })
  })
  await gotoVaultReady(page)
  const trigger = page.getByTestId('global-ai-trigger')
  await trigger.click()
  const panel = page.getByTestId('global-ai-panel')
  const prompts = panel.locator('.ai-quick-prompt')
  const composer = panel.locator('textarea')
  let chatRequests = 0
  const aiRequests: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/ai/')) aiRequests.push(path)
    if (path === '/api/ai/chat') chatRequests += 1
  })

  await expect(prompts).toHaveCount(3)
  const selectedPromptText = await prompts.first().getAttribute('title')
  expect(selectedPromptText).toBeTruthy()
  await prompts.first().click()
  await expect(composer).toHaveValue(selectedPromptText!)
  expect(chatRequests).toBe(0)
  await composer.fill('草稿在切换工作区后仍要保留')

  await selectWorkspace(page, 'ledger')
  await expect(panel).toBeVisible()
  await expect(prompts).toHaveText(['分析本月收支', '分析我的消费结构', '查看近期财务趋势'])
  await expect(panel.locator('.ai-empty-hint')).toHaveText('了解你的财务状况，合理规划每一笔钱。')
  await expect(composer).toHaveValue('')
  await composer.fill('财务草稿')
  const requestsBeforeUnavailableWorkspaces = aiRequests.length
  expect(chatRequests).toBe(0)

  await selectWorkspace(page, 'board')
  await expect(panel).toBeVisible()
  await expect(panel.locator('[data-testid="ai-coming-soon"]')).toContainText('开发中')
  await expect(panel.locator('.ai-coming-soon')).toContainText('当前模块的 AI 功能尚未开放，敬请期待。')
  await expect(prompts).toHaveCount(0)
  await expect(composer).toHaveCount(0)
  await expect(panel.getByTestId('global-ai-new-session')).toHaveCount(0)
  await expect(panel.getByTestId('global-ai-history')).toHaveCount(0)
  expect(aiRequests).toHaveLength(requestsBeforeUnavailableWorkspaces)

  await selectWorkspace(page, 'diary')
  await unlockDiary(page)
  await expect(panel).toBeVisible()
  await expect(panel.locator('[data-testid="ai-coming-soon"]')).toContainText('开发中')
  await expect(prompts).toHaveCount(0)
  await expect(composer).toHaveCount(0)
  expect(aiRequests).toHaveLength(requestsBeforeUnavailableWorkspaces)
  const comingSoonTitle = panel.locator('.ai-coming-soon h2')
  const lightTitleColor = await comingSoonTitle.evaluate(element => getComputedStyle(element).color)
  await page.locator('.navbar .theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(() => comingSoonTitle.evaluate(element => getComputedStyle(element).color)).not.toBe(lightTitleColor)
  await page.locator('.navbar .theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.getByTestId('diary-view-mode-events').click()
  await expect(panel.locator('[data-testid="ai-coming-soon"]')).toContainText('当前模块的 AI 功能尚未开放，敬请期待。')
  await page.getByTestId('diary-view-mode-tasks').click()
  await expect(panel.locator('[data-testid="ai-coming-soon"]')).toContainText('开发中')
  expect(aiRequests).toHaveLength(requestsBeforeUnavailableWorkspaces)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(panel).toHaveCSS('width', '390px')
  const centered = await panel.evaluate(element => {
    const header = element.querySelector('.ai-header')!.getBoundingClientRect()
    const panelBounds = element.getBoundingClientRect()
    const content = element.querySelector('.ai-coming-soon')!.getBoundingClientRect()
    return {
      horizontalOffset: content.left + content.width / 2 - (panelBounds.left + panelBounds.width / 2),
      verticalOffset: content.top + content.height / 2 - (header.bottom + panelBounds.bottom) / 2,
    }
  })
  expect(Math.abs(centered.horizontalOffset)).toBeLessThan(2)
  expect(Math.abs(centered.verticalOffset)).toBeLessThan(2)
  await page.setViewportSize({ width: 1024, height: 768 })

  await selectWorkspace(page, 'ledger')
  await expect(composer).toHaveValue('财务草稿')
  await selectWorkspace(page, 'note')
  await expect(composer).toHaveValue('草稿在切换工作区后仍要保留')
  expect(chatRequests).toBe(0)
})

test('AI Finance isolates its transcript and executes local commands without sending chat', async ({ page }) => {
  const ordinary = { id: 30, title: 'Note chat', createdAt: 1, updatedAt: 1 }
  const finance = { id: 31, title: 'AI Finance', createdAt: 1, updatedAt: 1 }
  const chatRequests: AnyRecord[] = []
  const commands: string[] = []
  const financeMessages: AnyRecord[] = []
  const financeMemories: AnyRecord[] = [
    { id: 101, kind: 'user', content: '优先保留应急资金。', createdAt: 1, updatedAt: 1, revision: 1 },
    { id: 102, kind: 'agent', content: '把还款本金计入现金流分析。', createdAt: 2, updatedAt: 2, revision: 1 },
    ...Array.from({ length: 24 }, (_, index) => ({
      id: 200 + index,
      kind: 'agent',
      content: `分析经验 ${index + 1}：明确区分账本事实和推测。`,
      createdAt: index + 3,
      updatedAt: index + 3,
      revision: 1,
    })),
  ]
  const financeSkills = [
    { name: 'monthly-review', title: 'Monthly review', description: 'Review monthly finances.', source: 'builtin' },
    { name: 'spending-analysis', title: 'Spending analysis', description: 'Analyze spending.', source: 'builtin' },
    { name: 'debt-analysis', title: 'Debt analysis', description: 'Analyze debt.', source: 'builtin' },
    { name: 'cashflow-analysis', title: 'Cashflow analysis', description: 'Analyze cashflow.', source: 'builtin' },
    { name: 'financial-planning', title: 'Financial planning', description: 'Plan finances.', source: 'builtin' },
  ]
  const customFinanceSkills = new Map<string, AnyRecord>()
  let nextCustomFinanceSkillId = 800
  let financeSkillCreateRequests = 0
  const memoryState = () => {
    const user = financeMemories.filter(item => item.kind === 'user').reduce((sum, item) => sum + [...String(item.content)].length, 0)
    const agent = financeMemories.filter(item => item.kind === 'agent').reduce((sum, item) => sum + [...String(item.content)].length, 0)
    return {
      items: financeMemories,
      usage: {
        user: { used: user, limit: 2_000 },
        agent: { used: agent, limit: 3_000 },
        total: { used: user + agent, limit: 5_000 },
      },
    }
  }
  await page.route('**/api/ai/**', async (route) => {
    const request = route.request()
    switch (new URL(request.url()).pathname) {
      case '/api/ai/profiles':
        return route.fulfill(jsonResponse({ profiles: [{
          id: 'finance-model', name: 'Finance fixture', provider: 'openai', baseURL: '', model: 'MiniMax-M3.1-Flash',
          configured: true, maskedKey: '••••••••', createdAt: 1, updatedAt: 1,
        }], activeProfileId: 'finance-model' }))
      case '/api/ai/active':
        return route.fulfill(jsonResponse({ activeId: ordinary.id, activeSession: ordinary, configured: true }))
      case '/api/ai/settings':
        return route.fulfill(jsonResponse({ provider: 'openai', model: 'fixture' }))
      case '/api/ai/sessions':
        return route.fulfill(jsonResponse([ordinary]))
      case '/api/ai/sessions/30/messages':
        return route.fulfill(jsonResponse([
          { id: 1, sessionId: ordinary.id, role: 'assistant', content: 'Previous Note conversation', createdAt: 1 },
        ]))
      case '/api/ai/ledger-session':
        return route.fulfill(jsonResponse({ session: finance, messages: financeMessages }))
      case '/api/ai/finance-skills':
        if (request.method() === 'POST') {
          financeSkillCreateRequests++
          const body = request.postDataJSON()
          const skill = {
            id: nextCustomFinanceSkillId++,
            name: 'custom-personal-monthly-review',
            ...body,
            source: 'custom',
            revision: 1,
            createdAt: 3,
            updatedAt: 3,
          }
          customFinanceSkills.set(skill.name, skill)
          return route.fulfill(jsonResponse({ skill, usage: { count: customFinanceSkills.size, contentCharacters: String(skill.content).length } }, 201))
        }
        return route.fulfill(jsonResponse({
          skills: [
            ...financeSkills,
            ...[...customFinanceSkills.values()].map(skill => ({
              id: skill.id, name: skill.name, title: skill.title, description: skill.description,
              source: 'custom', revision: skill.revision,
            })),
          ],
        }))
      case '/api/ai/finance-skills/monthly-review':
        return route.fulfill(jsonResponse({ ...financeSkills[0], content: '# 月度财务回顾\n\n先核对收支汇总。' }))
      case '/api/ai/finance-skills/custom-personal-monthly-review': {
        const skill = customFinanceSkills.get('custom-personal-monthly-review')
        if (request.method() === 'GET') return route.fulfill(skill ? jsonResponse(skill) : jsonResponse({ error: 'not found' }, 404))
        if (request.method() === 'PATCH' && skill) {
          const body = request.postDataJSON()
          if (body.expectedId !== skill.id) return route.fulfill(jsonResponse({ error: 'stale-instance', code: 'stale-instance' }, 409))
          if (body.expectedRevision !== skill.revision) return route.fulfill(jsonResponse({ error: 'stale-revision' }, 409))
          const updated = { ...skill, ...body, revision: Number(skill.revision) + 1, updatedAt: 4 }
          delete updated.expectedId
          delete updated.expectedRevision
          customFinanceSkills.set(skill.name, updated)
          return route.fulfill(jsonResponse({ skill: updated, usage: { count: customFinanceSkills.size } }))
        }
        if (request.method() === 'DELETE' && skill) {
          if (new URL(request.url()).searchParams.get('expectedId') !== String(skill.id)) return route.fulfill(jsonResponse({ error: 'stale-instance', code: 'stale-instance' }, 409))
          if (new URL(request.url()).searchParams.get('expectedRevision') !== String(skill.revision)) return route.fulfill(jsonResponse({ error: 'stale-revision' }, 409))
          customFinanceSkills.delete(skill.name)
          return route.fulfill(jsonResponse({ deleted: true, usage: { count: customFinanceSkills.size } }))
        }
        return route.fallback()
      }
      case '/api/ai/finance-memory':
        if (request.method() === 'POST') {
          const body = request.postDataJSON()
          const memory = { id: 103, kind: body.kind, content: body.content, createdAt: 3, updatedAt: 3, revision: 1 }
          financeMemories.push(memory)
          return route.fulfill(jsonResponse({ memory, usage: memoryState().usage }, 201))
        }
        if (request.method() === 'DELETE') {
          financeMemories.length = 0
          return route.fulfill(jsonResponse({ cleared: true, usage: memoryState().usage }))
        }
        return route.fulfill(jsonResponse(memoryState()))
      case '/api/ai/finance-memory/101':
        if (request.method() === 'PATCH') {
          const body = request.postDataJSON()
          if (body.expectedRevision !== financeMemories[0]!.revision) return route.fulfill(jsonResponse({ error: 'stale revision' }, 409))
          financeMemories[0] = { ...financeMemories[0], content: body.content, updatedAt: 3, revision: Number(financeMemories[0]!.revision) + 1 }
          return route.fulfill(jsonResponse({ memory: financeMemories[0], usage: memoryState().usage }))
        }
        if (request.method() === 'DELETE') {
          if (new URL(request.url()).searchParams.get('expectedRevision') !== String(financeMemories[0]!.revision)) return route.fulfill(jsonResponse({ error: 'stale revision' }, 409))
          const index = financeMemories.findIndex(item => item.id === 101)
          if (index >= 0) financeMemories.splice(index, 1)
          return route.fulfill(jsonResponse({ deleted: true, usage: memoryState().usage }))
        }
        return route.fallback()
      case '/api/ai/finance-memory/102':
        if (request.method() === 'DELETE') {
          if (new URL(request.url()).searchParams.get('expectedRevision') !== String(financeMemories.find(item => item.id === 102)?.revision)) return route.fulfill(jsonResponse({ error: 'stale revision' }, 409))
          const index = financeMemories.findIndex(item => item.id === 102)
          if (index >= 0) financeMemories.splice(index, 1)
          return route.fulfill(jsonResponse({ deleted: true, usage: memoryState().usage }))
        }
        return route.fallback()
      case '/api/ai/ledger-session/command': {
        const { command } = request.postDataJSON()
        commands.push(command)
        if (command === 'clear') financeMessages.length = 0
        return route.fulfill(jsonResponse({ outcome: 'cleared' }))
      }
      case '/api/ai/chat': {
        const body = request.postDataJSON()
        chatRequests.push(body)
        const number = chatRequests.length
        const userId = number * 2
        const assistantId = userId + 1
        const interrupted = body.ledgerAnalysis === true && number === 2
        const reply = body.ledgerAnalysis
          ? `### Ledger analysis ${number}\n\n**推断** · 支出和还款会共同影响可支配资金。\n\n- 日常支出：¥825.01`
          : 'Ordinary conversation'
        const text = interrupted ? reply + '\n\n回答因长度限制未完成，部分分析内容可能缺失。' : reply
        const activity = [
          { id: 1, operation: 'accounts', status: 'success' },
          { id: 2, operation: 'cashflow', status: 'failed' },
        ]
        if (body.ledgerAnalysis) {
          financeMessages.push(
            { id: userId, sessionId: finance.id, role: 'user', content: body.content, createdAt: userId },
            { id: assistantId, sessionId: finance.id, role: 'assistant', content: text, createdAt: assistantId,
              ...(number === 1 ? { blocks: { v: 1, text, toolCalls: [], financeActivity: activity } } : {}) },
          )
        }
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          ...(number === 1 ? { headers: { 'x-finance-progress-fixture': '1' } } : {}),
          body: sse('user', { id: userId })
            + (number === 1 ? sse('finance_progress', { phase: 'reading' })
              + sse('finance_activity', { activity: { ...activity[0], status: 'running' } })
              + sse('finance_activity', { activity: activity[0] })
              + sse('finance_activity', { activity: { ...activity[1], status: 'running' } }) : '')
            + sse('token', { text })
            + (number === 1 ? sse('finance_activity', { activity: activity[1] }) : '')
            + sse('done', { userId, assistantId, ...(interrupted ? { interrupted } : {}) }),
        })
      }
      default: return route.fallback()
    }
  })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'language', { configurable: true, get: () => 'zh-CN' })
    // Hold the final SSE frames so the test can interact with a running
    // request without depending on an arbitrary provider delay.
    const fetch = window.fetch.bind(window)
    window.fetch = async (...args) => {
      const response = await fetch(...args)
      if (response.headers.get('x-finance-progress-fixture') !== '1') return response
      const body = await response.text()
      const final = body.indexOf('event: token')
      const encoder = new TextEncoder()
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(body.slice(0, final)))
          window.addEventListener('finance-fixture-answer', () => {
            controller.enqueue(encoder.encode(body.slice(final)))
            controller.close()
          }, { once: true })
        },
      }), { headers: response.headers })
    }
  })
  await gotoVaultReady(page)
  await page.getByTestId('global-ai-trigger').click()
  const panel = page.getByTestId('global-ai-panel')
  await expect(panel.getByText('Previous Note conversation')).toBeVisible()
  await selectWorkspace(page, 'ledger')
  await expect(panel.locator('.ai-floating-title')).toHaveText('AI财务')
  await expect(panel.getByTestId('global-ai-new-session')).toHaveCount(0)
  await expect(panel.getByTestId('global-ai-history')).toHaveCount(0)
  await expect(panel.getByText('Previous Note conversation')).toHaveCount(0)
  await expect(panel.getByRole('heading', { name: '今天想了解什么？' })).toBeVisible()
  await expect(panel.getByPlaceholder('询问你的财务状况…')).toBeVisible()
  await panel.getByRole('button', { name: '分析本月收支' }).click()
  const progress = panel.getByTestId('finance-agent-progress')
  await expect(progress).toHaveText('正在查询账本…')
  await expect(panel.getByText('Ledger analysis 1')).toHaveCount(0)
  const execution = panel.getByTestId('finance-activity')
  await expect(execution.locator('[data-status="success"]')).toContainText('读取账户数据')
  await expect(execution.locator('[data-status="running"]')).toContainText('计算收支情况')
  await selectWorkspace(page, 'board')
  await expect(progress).toHaveCount(0)
  await expect(panel.locator('[data-testid="ai-coming-soon"]')).toContainText('开发中')
  await selectWorkspace(page, 'ledger')
  await expect(progress).toHaveText('正在查询账本…')
  await page.evaluate(() => window.dispatchEvent(new Event('finance-fixture-answer')))
  await expect(panel.getByRole('heading', { name: 'Ledger analysis 1' })).toBeVisible()
  await expect(panel.getByText('支出和还款会共同影响可支配资金。', { exact: false })).toBeVisible()
  await expect(panel.getByText('日常支出：¥825.01', { exact: true })).toBeVisible()
  await expect(progress).toHaveCount(0)
  const operationSummary = execution.locator('summary')
  await expect(operationSummary).toHaveText('已完成 1 项操作 · 1 项失败')
  await expect(execution.locator('[data-status="failed"]')).toBeHidden()
  await operationSummary.click()
  await expect(execution.locator('[data-status="failed"]')).toBeVisible()
  await operationSummary.click()
  await sendAi(page, '那上个月呢？')
  await expect(panel.getByText('Ledger analysis 2')).toBeVisible()
  await expect(panel.getByText('回答因长度限制未完成，部分分析内容可能缺失。', { exact: true })).toBeVisible()
  await expect(progress).toHaveCount(0)
  await expect(panel.getByTestId('ai-ledger-approval')).toHaveCount(0)

  await selectWorkspace(page, 'board')
  await expect(panel.getByText('Ledger analysis 2')).toHaveCount(0)
  await expect(panel.locator('[data-testid="ai-coming-soon"]')).toContainText('开发中')
  await expect(panel.getByText('Previous Note conversation')).toHaveCount(0)
  await expect(panel.getByTestId('global-ai-new-session')).toHaveCount(0)
  await expect(panel.getByTestId('global-ai-history')).toHaveCount(0)
  await expect(panel.locator('textarea')).toHaveCount(0)
  expect(chatRequests.map(({ sessionId, ledgerAnalysis, liveContext }) => [sessionId, ledgerAnalysis, liveContext])).toEqual([
    [finance.id, true, undefined], [finance.id, true, undefined],
  ])

  await selectWorkspace(page, 'ledger')
  await expect(panel.getByText('Ledger analysis 2')).toBeVisible()
  await panel.getByTestId('global-ai-close').click()
  await page.getByTestId('global-ai-trigger').click()
  await expect(panel.getByText('Ledger analysis 2')).toBeVisible()

  await page.reload()
  await page.getByTestId('global-ai-trigger').click()
  await expect(panel.getByText('回答因长度限制未完成，部分分析内容可能缺失。', { exact: true })).toBeVisible()

  await expect(operationSummary).toBeVisible()
  await expect(execution.locator('[data-status="failed"]')).toBeHidden()
  await sendAi(page, '  /compact  ')
  await expect(page.getByText('未知命令。可用命令为 /clear、/memory 和 /skills。')).toBeVisible()
  expect(chatRequests).toHaveLength(2)
  expect(commands).toEqual([])
  const input = panel.locator('textarea')
  await input.fill('/')
  await expect(panel.getByRole('option')).toHaveCount(3)
  await panel.getByRole('option', { name: '/clear', exact: true }).click()
  await expect(page.getByText('清空财务对话？')).toHaveCount(0)
  await expect(panel.getByText('Ledger analysis 2')).toHaveCount(0)
  expect(commands).toEqual(['clear'])
  await input.fill('/clear')
  await input.press('Enter')
  await expect.poll(() => commands.length).toBe(2)
  await expect(page.getByText('清空财务对话？')).toHaveCount(0)
  await expect(panel.getByText('Ledger analysis 2')).toHaveCount(0)
  await expect(input).toHaveValue('')
  expect(commands).toEqual(['clear', 'clear'])
  expect(chatRequests).toHaveLength(2)

  const messagesBeforeMemory = structuredClone(financeMessages)
  await input.fill('/')
  await panel.getByRole('option', { name: '/memory', exact: true }).click()
  const memoryDialog = page.locator('.ai-finance-memory-dialog')
  await expect(memoryDialog).toBeVisible()
  await waitForStableRect(memoryDialog)
  const memorySurface = await computedColorForToken(memoryDialog, 'backgroundColor', '--nuvyn-surface-1')
  expect(memorySurface.actual).toBe(memorySurface.expected)
  expect(memorySurface.actual).not.toBe('rgba(0, 0, 0, 0)')
  const memoryText = await computedColorForToken(memoryDialog, 'color', '--nuvyn-text-1')
  expect(memoryText.actual).toBe(memoryText.expected)
  const hoveredMemoryEntry = memoryDialog.locator('.ai-finance-memory-entry').first()
  await hoveredMemoryEntry.hover()
  const memoryHover = await computedColorForCssValue(
    hoveredMemoryEntry,
    'backgroundColor',
    'color-mix(in srgb, var(--nuvyn-accent) 5%, var(--nuvyn-surface-1))',
  )
  expect(memoryHover.actual).toBe(memoryHover.expected)
  await page.mouse.move(0, 0)
  const memoryBody = memoryDialog.locator('.ai-finance-memory-body')
  await expect(memoryBody).toHaveCSS('overflow-y', 'auto')
  await expect(memoryBody).toHaveCSS('scrollbar-width', 'none')
  await expect.poll(() => memoryBody.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
  const header = memoryDialog.locator('.ai-finance-memory-header')
  const footer = memoryDialog.locator('.ai-finance-memory-footer')
  const fixedRegions = await Promise.all([
    header.evaluate(element => {
      const dialog = element.closest('.ai-finance-memory-dialog')!.getBoundingClientRect()
      return element.getBoundingClientRect().top - dialog.top
    }),
    footer.evaluate(element => {
      const dialog = element.closest('.ai-finance-memory-dialog')!.getBoundingClientRect()
      return dialog.bottom - element.getBoundingClientRect().bottom
    }),
  ])
  await memoryBody.evaluate(element => { element.scrollTop = element.scrollHeight })
  expect(await header.evaluate(element => {
    const dialog = element.closest('.ai-finance-memory-dialog')!.getBoundingClientRect()
    return element.getBoundingClientRect().top - dialog.top
  })).toBe(fixedRegions[0])
  expect(await footer.evaluate(element => {
    const dialog = element.closest('.ai-finance-memory-dialog')!.getBoundingClientRect()
    return dialog.bottom - element.getBoundingClientRect().bottom
  })).toBe(fixedRegions[1])
  await memoryBody.evaluate(element => { element.scrollTop = 0 })
  for (const [width, height] of [[320, 740], [390, 844], [768, 900], [1280, 900]]) {
    await page.setViewportSize({ width, height })
    await waitForStableRect(memoryDialog)
    const bounds = await memoryDialog.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width, `dialog should fit ${width}px viewport`).toBeLessThanOrEqual(width)
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  const lightBackground = memorySurface.actual
  await page.locator('.navbar .theme-toggle').evaluate((element) => (element as HTMLButtonElement).click())
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(async () => (await computedColorForToken(memoryDialog, 'backgroundColor', '--nuvyn-surface-1')).actual).not.toBe(lightBackground)
  const darkSurface = await computedColorForToken(memoryDialog, 'backgroundColor', '--nuvyn-surface-1')
  expect(darkSurface.actual).toBe(darkSurface.expected)
  expect(darkSurface.actual).not.toBe('rgba(0, 0, 0, 0)')
  await page.locator('.navbar .theme-toggle').evaluate((element) => (element as HTMLButtonElement).click())
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(memoryDialog.getByRole('heading', { name: '用户记忆' })).toBeVisible()
  await expect(memoryDialog.getByRole('heading', { name: '分析经验' })).toBeVisible()
  await expect(memoryDialog.getByText('优先保留应急资金。')).toBeVisible()
  expect(chatRequests).toHaveLength(2)
  expect(financeMessages).toEqual(messagesBeforeMemory)
  expect(commands).toEqual(['clear', 'clear'])

  await memoryDialog.getByRole('button', { name: '编辑记忆: 优先保留应急资金。' }).click()
  const editMemoryInput = memoryDialog.getByRole('textbox', { name: '编辑记忆' })
  const editInputBackground = await computedColorForToken(editMemoryInput, 'backgroundColor', '--nuvyn-surface-2')
  expect(editInputBackground.actual).toBe(editInputBackground.expected)
  await editMemoryInput.fill('先留足家庭应急资金。')
  await memoryDialog.getByRole('button', { name: '保存' }).click()
  await expect(memoryDialog.getByText('先留足家庭应急资金。')).toBeVisible()
  await memoryDialog.getByRole('button', { name: '添加财务记忆' }).click()
  const memoryTypeSelect = memoryDialog.getByRole('combobox', { name: '记忆类型' })
  const memoryTypeBackground = await computedColorForToken(memoryTypeSelect, 'backgroundColor', '--nuvyn-surface-2')
  expect(memoryTypeBackground.actual).toBe(memoryTypeBackground.expected)
  const newMemoryInput = memoryDialog.getByRole('textbox', { name: '添加财务记忆' })
  const newMemoryBackground = await computedColorForToken(newMemoryInput, 'backgroundColor', '--nuvyn-surface-2')
  expect(newMemoryBackground.actual).toBe(newMemoryBackground.expected)
  await memoryTypeSelect.selectOption('agent')
  await newMemoryInput.fill('清晰区分事实与假设。')
  await memoryDialog.getByRole('button', { name: '保存' }).click()
  await expect(memoryDialog.getByText('清晰区分事实与假设。')).toBeVisible()
  await memoryDialog.getByRole('button', { name: '删除记忆: 把还款本金计入现金流分析。' }).click()
  await expect(memoryDialog.getByText('把还款本金计入现金流分析。')).toHaveCount(0)
  await memoryDialog.getByRole('button', { name: '清空全部记忆' }).click()
  await expect(memoryDialog.getByText('这不会删除原始聊天中的相关内容。')).toBeVisible()
  await memoryDialog.getByRole('button', { name: '清空全部记忆' }).click()
  await expect(memoryDialog.getByText('还没有长期记忆。')).toBeVisible()
  expect(chatRequests).toHaveLength(2)
  expect(financeMessages).toEqual(messagesBeforeMemory)
  await memoryDialog.getByRole('button', { name: '关闭' }).click()

  const chatCountBeforeSkills = chatRequests.length
  await input.fill('/')
  await panel.getByRole('option', { name: '/skills', exact: true }).click()
  const skillsDialog = page.locator('.ai-finance-skills-dialog')
  await expect(skillsDialog).toBeVisible()
  const skillsSurface = await computedColorForToken(skillsDialog, 'backgroundColor', '--nuvyn-surface-1')
  expect(skillsSurface.actual).toBe(skillsSurface.expected)
  expect(skillsSurface.actual).not.toBe('rgba(0, 0, 0, 0)')
  const skillsText = await computedColorForToken(skillsDialog, 'color', '--nuvyn-text-1')
  expect(skillsText.actual).toBe(skillsText.expected)
  const skillsLightBackground = skillsSurface.actual
  await page.locator('.navbar .theme-toggle').evaluate((element) => (element as HTMLButtonElement).click())
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(async () => (await computedColorForToken(skillsDialog, 'backgroundColor', '--nuvyn-surface-1')).actual).not.toBe(skillsLightBackground)
  const darkSkillsSurface = await computedColorForToken(skillsDialog, 'backgroundColor', '--nuvyn-surface-1')
  expect(darkSkillsSurface.actual).toBe(darkSkillsSurface.expected)
  expect(darkSkillsSurface.actual).not.toBe('rgba(0, 0, 0, 0)')
  await page.locator('.navbar .theme-toggle').evaluate((element) => (element as HTMLButtonElement).click())
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  const skillsBody = skillsDialog.locator('.ai-finance-skills-body')
  await expect(skillsBody).toHaveCSS('overflow-y', 'auto')
  await expect(skillsBody).toHaveCSS('scrollbar-width', 'none')
  await expect(skillsDialog).not.toHaveClass(/enter-active/)
  await waitForStableRect(skillsDialog)
  const desktopSize = page.viewportSize()!
  for (const [width, height] of [[320, 740], [390, 844], [768, 900], [1280, 900]]) {
    await page.setViewportSize({ width, height })
    await waitForStableRect(skillsDialog)
    const bounds = await skillsDialog.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width, `dialog should fit ${width}px viewport`).toBeLessThanOrEqual(width)
  }
  await page.setViewportSize(desktopSize)
  await expect(skillsDialog.getByText('月度财务回顾')).toBeVisible()
  await expect(skillsDialog.locator('li')).toHaveCount(5)
  expect(chatRequests).toHaveLength(chatCountBeforeSkills)
  expect(commands).toEqual(['clear', 'clear'])
  const firstSkill = skillsDialog.locator('li button').first()
  await firstSkill.hover()
  const skillsHover = await computedColorForCssValue(
    firstSkill,
    'backgroundColor',
    'color-mix(in srgb, var(--nuvyn-accent) 8%, var(--nuvyn-surface-1))',
  )
  expect(skillsHover.actual).toBe(skillsHover.expected)
  await firstSkill.click()
  await expect(skillsDialog.locator('pre')).toContainText('# 月度财务回顾')
  const skillTextColor = await computedColorForToken(skillsDialog.locator('pre'), 'color', '--nuvyn-text-1')
  expect(skillTextColor.actual).toBe(skillTextColor.expected)
  expect(chatRequests).toHaveLength(chatCountBeforeSkills)
  await skillsDialog.getByRole('button', { name: '返回技能列表' }).click()
  await expect(skillsDialog.locator('li')).toHaveCount(5)
  await skillsDialog.getByRole('button', { name: '新增技能' }).click()
  await skillsDialog.getByRole('textbox', { name: '标题' }).fill('未保存的草稿')
  await skillsDialog.getByRole('textbox', { name: '简短描述' }).fill('取消后应清除')
  await skillsDialog.getByRole('textbox', { name: 'Markdown 正文' }).fill('不会被创建。')
  const createCountBeforeCancel = financeSkillCreateRequests
  await skillsDialog.getByRole('button', { name: '取消' }).click()
  await expect(skillsDialog.locator('li')).toHaveCount(5)
  expect(financeSkillCreateRequests).toBe(createCountBeforeCancel)
  await skillsDialog.getByRole('button', { name: '新增技能' }).click()
  await expect(skillsDialog.getByRole('textbox', { name: '标题' })).toHaveValue('')
  await expect(skillsDialog.getByRole('textbox', { name: '简短描述' })).toHaveValue('')
  await expect(skillsDialog.getByRole('textbox', { name: 'Markdown 正文' })).toHaveValue('')
  await skillsDialog.getByRole('textbox', { name: '标题' }).fill('个人月度回顾')
  await skillsDialog.getByRole('textbox', { name: '简短描述' }).fill('按我的偏好复盘收支')
  await skillsDialog.getByRole('textbox', { name: 'Markdown 正文' }).fill('先列收入和支出，再比较上月同期。')
  await skillsDialog.getByRole('button', { name: '保存' }).click()
  await expect(skillsDialog.getByRole('heading', { name: '个人月度回顾' })).toBeVisible()
  await expect(skillsDialog.locator('.ai-finance-skill-content')).toContainText('比较上月同期')
  await skillsDialog.getByRole('button', { name: '返回技能列表' }).click()
  const customSkillsGroup = skillsDialog.getByRole('region', { name: '自定义技能' })
  await expect(customSkillsGroup.getByRole('button', { name: /个人月度回顾/ })).toBeVisible()
  await customSkillsGroup.getByRole('button', { name: /个人月度回顾/ }).click()
  await skillsDialog.locator('.ai-finance-skill-actions').getByRole('button', { name: '编辑技能' }).click()
  await skillsDialog.getByRole('textbox', { name: 'Markdown 正文' }).fill('先列收入、支出和还款，再比较上月同期。')
  await skillsDialog.getByRole('button', { name: '保存' }).click()
  await expect(skillsDialog.locator('.ai-finance-skill-content')).toContainText('还款')
  await skillsDialog.locator('.ai-finance-skill-actions').getByRole('button', { name: '删除技能' }).click()
  await skillsDialog.locator('.ai-finance-skill-delete-confirm').getByRole('button', { name: '删除技能' }).click()
  await expect(skillsDialog.getByRole('region', { name: '自定义技能' })).toHaveCount(0)
  await expect(skillsDialog.getByRole('button', { name: '新增技能' })).toBeVisible()
  await skillsDialog.getByRole('button', { name: '新增技能' }).click()
  await skillsDialog.getByRole('textbox', { name: '标题' }).fill('个人月度回顾')
  await skillsDialog.getByRole('textbox', { name: '简短描述' }).fill('按我的偏好复盘收支')
  await skillsDialog.getByRole('textbox', { name: 'Markdown 正文' }).fill('重新创建的复盘步骤。')
  await skillsDialog.getByRole('button', { name: '保存' }).click()
  await expect(skillsDialog.getByRole('heading', { name: '个人月度回顾' })).toBeVisible()
  await skillsDialog.getByRole('button', { name: '关闭' }).click()

  await page.reload()
  await page.getByTestId('global-ai-trigger').click()
  await expect(panel.locator('.ai-floating-title')).toHaveText('AI财务')
  await expect(panel.locator('.ai-empty-hint')).toBeVisible()
  await expect(panel.getByText('Ledger analysis 2')).toHaveCount(0)
  await panel.locator('textarea').fill('/')
  await panel.getByRole('option', { name: '/memory', exact: true }).click()
  await expect(page.locator('.ai-finance-memory-dialog')).toBeVisible()
  const refreshedMemorySurface = await computedColorForToken(page.locator('.ai-finance-memory-dialog'), 'backgroundColor', '--nuvyn-surface-1')
  expect(refreshedMemorySurface.actual).toBe(refreshedMemorySurface.expected)
  await page.locator('.ai-finance-memory-dialog').getByRole('button', { name: '关闭' }).click()
  await selectWorkspace(page, 'note')
  await expect(panel.getByText('Previous Note conversation')).toBeVisible()
})

test.describe('tablet global AI panel', () => {
  test.use({ hasTouch: true, isMobile: false, viewport: { width: 1024, height: 768 } })

  test('keeps a floating layout and supports touch dragging within the viewport', async ({ page }) => {
    await gotoVaultReady(page)
    await page.getByTestId('global-ai-trigger').tap()
    const panel = page.getByTestId('global-ai-panel')
    await expect(panel).toBeVisible()

    const before = await panel.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return { left: rect.left, top: rect.top }
    })
    const box = await panel.locator('.ai-floating-drag-region').boundingBox()
    expect(box).not.toBeNull()
    const client = await page.context().newCDPSession(page)
    const x = box!.x + box!.width / 2
    const y = box!.y + box!.height / 2
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ id: 1, x, y, radiusX: 2, radiusY: 2, force: 1 }],
    })
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ id: 1, x: x - 72, y: y + 36, radiusX: 2, radiusY: 2, force: 1 }],
    })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await client.detach()

    const after = await panel.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return { left: rect.left, top: rect.top }
    })
    expect(after.left).toBeLessThan(before.left)
    expect(after.top).toBeGreaterThan(before.top)
    expect(after.left).toBeGreaterThanOrEqual(8)
    expect(after.top).toBeGreaterThanOrEqual(await page.locator('.navbar').evaluate((element) => element.getBoundingClientRect().bottom + 8))
  })
})

test.describe('mobile global AI panel', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('opens as a full-screen touch panel and closes without a backdrop', async ({ page }) => {
    await gotoVaultReady(page)
    await page.getByTestId('global-ai-trigger').tap()
    const panel = page.getByTestId('global-ai-panel')
    await expect(panel).toBeVisible()
    await expect(panel).toHaveCSS('position', 'fixed')
    await expect(panel.getByTestId('global-ai-maximize')).toHaveCount(0)
    await expect(panel.locator('.ai-quick-prompt')).toHaveCount(3)
    await expect(panel.locator('.ai-floating-drag-region')).toHaveCSS('cursor', 'default')
    await panel.getByTestId('global-ai-close').tap()
    await expect(panel).toBeHidden()
    await expect(page.locator('.ai-floating-backdrop')).toHaveCount(0)
  })
})

test.describe('AI Finance responsive layout', () => {
  test.use({ hasTouch: true })

  test('keeps the composer accessible and preserves the reading position around wide reports', async ({ page }) => {
    const session = { id: 31, title: 'AI Finance', createdAt: 1, updatedAt: 1 }
    const headings = Array.from({ length: 10 }, (_, index) => `Reporting period ${index + 1}`)
    const table = [
      `| ${headings.join(' | ')} |`,
      `| ${headings.map(() => '---').join(' | ')} |`,
      `| ${headings.map(() => '¥1,234.56').join(' | ')} |`,
    ].join('\n')
    const report = `## Quarterly report\n\n${table}\n\n${Array.from({ length: 35 }, (_, index) =>
      `Review period ${index + 1} and its relationship to the household budget.`).join('\n\n')}`
    await page.route('**/api/ai/active', route => route.fulfill(jsonResponse({ activeId: null, configured: true })))
    await page.route('**/api/ai/ledger-session', route => route.fulfill(jsonResponse({
      session,
      messages: [{ id: 1, sessionId: session.id, role: 'assistant', content: report, createdAt: 1 }],
    })))
    await gotoVaultReady(page)
    await selectWorkspace(page, 'ledger')
    const trigger = page.getByTestId('global-ai-trigger')
    await trigger.click()
    const panel = page.getByTestId('global-ai-panel')
    const messages = panel.getByRole('log')
    const input = panel.locator('textarea')
    const tableScroll = panel.locator('.ai-table-scroll')

    await expect(tableScroll).toHaveCount(1)
    await expect(tableScroll.getByRole('cell').first()).toHaveCSS('text-align', 'right')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    const lightBackground = await panel.evaluate(el => getComputedStyle(el).backgroundColor)
    await page.locator('.navbar .theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect.poll(() => panel.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(lightBackground)
    for (const width of [1440, 1024, 768, 430, 390]) {
      await page.setViewportSize({ width, height: 840 })
      await expect(panel).toHaveCSS('width', width > 640 ? '720px' : `${width}px`)
      await expect(messages).toHaveCSS('scrollbar-width', 'none')
      await expect(tableScroll).toHaveCSS('scrollbar-width', 'none')
      const bounds = await panel.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const composer = element.querySelector('.ai-composer')!.getBoundingClientRect()
        return { left: rect.left, right: rect.right, bottom: rect.bottom, composerBottom: composer.bottom }
      })
      expect(bounds.left).toBeGreaterThanOrEqual(0)
      expect(bounds.right).toBeLessThanOrEqual(width)
      expect(bounds.bottom).toBeLessThanOrEqual(840)
      expect(bounds.composerBottom).toBeLessThanOrEqual(bounds.bottom)
      expect(await tableScroll.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
    }
    await expect(panel.getByRole('heading', { name: 'Quarterly report' })).toHaveCount(1)
    await expect(panel.getByRole('heading', { name: 'What would you like to explore today?' })).toHaveCount(0)
    await expect(panel.getByTestId('finance-activity')).toHaveCount(0)

    await messages.evaluate(el => { el.scrollTop = 48 })
    await expect(panel.locator('.ai-scroll-latest')).toBeVisible()
    await panel.getByTestId('global-ai-close').click()
    await trigger.click()
    await expect.poll(() => messages.evaluate(el => el.scrollTop)).toBe(48)

    const compactHeight = (await input.boundingBox())!.height
    await input.fill('first line\nsecond line\nthird line\nfourth line')
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(compactHeight)
    await input.fill('')
    await expect.poll(async () => (await input.boundingBox())!.height).toBe(compactHeight)

    await input.fill('/')
    await expect(panel.getByRole('option')).toHaveCount(3)
    await input.press('ArrowDown')
    await expect(panel.getByRole('option', { name: /\/memory/ })).toHaveAttribute('aria-selected', 'true')
    await input.press('Escape')
    await expect(panel.getByRole('listbox')).toHaveCount(0)
    await expect(panel).toBeVisible()
    await input.fill('/comp')
    await expect(panel.getByRole('option')).toHaveCount(0)
    await input.press('Enter')
    await expect(page.getByText(/Unknown command|未知命令/)).toBeVisible()
    await input.fill('Keyboard test')
    await input.focus()

    // A keyboard reduces the visual viewport without changing the layout viewport.
    await page.evaluate(() => {
      const viewport = window.visualViewport!
      Object.defineProperty(viewport, 'height', { configurable: true, value: 410 })
      viewport.dispatchEvent(new Event('resize'))
    })
    await expect(panel).toHaveCSS('height', '410px')
    expect((await input.boundingBox())!.y).toBeLessThan(410)
    await expect(panel.locator('.ai-send')).toBeInViewport()
  })
})

test('uses the Ledger panel shell across ordinary AI and Ledger workspaces', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.route('**/api/ai/profiles', route => route.fulfill(jsonResponse({
    activeProfileId: 'ai-panel-visual',
    profiles: [{
      id: 'ai-panel-visual',
      name: 'Visual test model',
      provider: 'openai',
      model: 'test-model',
      configured: true,
      credentialError: null,
    }],
  })))
  await page.route('**/api/ai/ledger-session', route => route.fulfill(jsonResponse({
    session: { id: 41, title: 'AI Finance', createdAt: 1, updatedAt: 1 },
    messages: [],
  })))
  await gotoVaultReady(page)
  const trigger = page.getByTestId('global-ai-trigger')
  await trigger.click()
  const panel = page.getByTestId('global-ai-panel')
  await expect(panel.getByRole('heading', { name: 'What can I help with?' })).toBeVisible()
  await expect(panel.locator('.ai-avatar')).toHaveCount(0)
  await expect(panel.locator('.ai-quick-prompt')).toHaveCount(3)
  await expect(panel).toHaveCSS('width', '720px')
  const ordinaryComposerHeight = (await panel.locator('textarea.ai-input').boundingBox())!.height
  const assistantScreenshot = await panel.screenshot({
    path: testInfo.outputPath('ai-assistant-panel-after.png'),
    animations: 'disabled',
  })
  await testInfo.attach('AI assistant panel', {
    body: assistantScreenshot,
    contentType: 'image/png',
  })

  for (const width of [390, 430, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 840 })
    await expect(panel).toHaveCSS('width', width <= 640 ? `${width}px` : '720px')
    const bounds = await panel.evaluate(element => {
      const rect = element.getBoundingClientRect()
      const composer = element.querySelector('.ai-composer')!.getBoundingClientRect()
      return { left: rect.left, right: rect.right, bottom: rect.bottom, composerBottom: composer.bottom }
    })
    expect(bounds.left).toBeGreaterThanOrEqual(0)
    expect(bounds.right).toBeLessThanOrEqual(width)
    expect(bounds.bottom).toBeLessThanOrEqual(840)
    expect(bounds.composerBottom).toBeLessThanOrEqual(bounds.bottom)
  }

  const lightBackground = await panel.evaluate(element => getComputedStyle(element).backgroundColor)
  await page.locator('.navbar .theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(() => panel.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(lightBackground)
  await page.locator('.navbar .theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.setViewportSize({ width: 390, height: 840 })
  await expect(panel.locator('.ai-send')).toBeInViewport()
  await panel.getByTestId('ai-model-selector').click()
  const modelOption = panel.getByTestId('ai-model-option-ai-panel-visual')
  await expect(modelOption).toBeVisible()
  await expect(modelOption).toBeInViewport()
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { configurable: true, value: 410 })
    viewport.dispatchEvent(new Event('resize'))
  })
  await expect(panel).toHaveCSS('height', '410px')
  await expect(panel.locator('.ai-send')).toBeInViewport()

  await page.setViewportSize({ width: 1280, height: 900 })
  await selectWorkspace(page, 'ledger')
  await expect(panel.locator('.ai-floating-title')).toHaveText('AI Finance')
  await expect(panel.getByRole('heading', { name: 'What would you like to explore today?' })).toBeVisible()
  await expect(panel.locator('.ai-avatar')).toHaveCount(0)
  await expect(panel).toHaveCSS('width', '720px')
  expect((await panel.locator('textarea.ai-input').boundingBox())!.height).toBe(ordinaryComposerHeight)
  const financeScreenshot = await panel.screenshot({
    path: testInfo.outputPath('ai-finance-panel-after.png'),
    animations: 'disabled',
  })
  await testInfo.attach('AI Finance panel', {
    body: financeScreenshot,
    contentType: 'image/png',
  })
})

test('places the immersive AI trigger beside Excalidraw actions and restores the navbar trigger', async ({ page, request }) => {
  let boardId = ''
  const aiRequests: string[] = []
  page.on('request', (requestEvent) => {
    const path = new URL(requestEvent.url()).pathname
    if (path.startsWith('/api/ai/')) aiRequests.push(path)
  })
  try {
    await page.goto('/board')
    await expect(page.getByTestId('board-home')).toBeVisible()
    const themeToggle = page.locator('.theme-toggle')
    if (await page.locator('html').getAttribute('data-theme') !== 'light') await themeToggle.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    boardId = await createBoardThroughUi(page)
    const aiTrigger = page.getByTestId('immersive-global-ai-trigger')
    const nativeButton = page.locator('.layer-ui__wrapper__top-right .sidebar-trigger__label-element')
    const panel = page.getByTestId('global-ai-panel')

    await expect(page.getByTestId('global-ai-trigger')).toHaveCount(0)
    await expect(aiTrigger).toHaveCount(1)
    await expect(nativeButton).toBeVisible()
    for (const width of [1280, 1024, 768]) {
      await page.setViewportSize({ width, height: 840 })
      const geometry = await page.evaluate(() => {
        const ai = document.querySelector<HTMLElement>('[data-testid="immersive-global-ai-trigger"]')
        const native = document.querySelector<HTMLElement>('.layer-ui__wrapper__top-right .sidebar-trigger__label-element')
        if (!ai || !native) throw new Error('Excalidraw top-right actions are not mounted')
        const aiRect = ai.getBoundingClientRect()
        const nativeRect = native.getBoundingClientRect()
        return { aiRight: aiRect.right, nativeLeft: nativeRect.left, gap: nativeRect.left - aiRect.right }
      })
      expect(geometry.aiRight).toBeLessThanOrEqual(geometry.nativeLeft)
      expect(geometry.gap).toBeGreaterThanOrEqual(8)
      await expect(aiTrigger).toBeInViewport()
      await expect(nativeButton).toBeInViewport()
    }

    const requestsBeforeOpeningComingSoon = aiRequests.length
    await aiTrigger.click()
    await expect(panel).toBeVisible()
    await expect(panel.locator('[data-testid="ai-coming-soon"]')).toContainText(/开发中|Coming soon/)
    await expect(panel.getByTestId('global-ai-new-session')).toHaveCount(0)
    await expect(panel.getByTestId('global-ai-history')).toHaveCount(0)
    await expect(panel.locator('.ai-quick-prompt')).toHaveCount(0)
    await expect(panel.locator('textarea')).toHaveCount(0)
    expect(aiRequests).toHaveLength(requestsBeforeOpeningComingSoon)
    await expect(aiTrigger).toHaveAttribute('aria-pressed', 'true')
    await panel.getByTestId('global-ai-close').click()
    await expect(panel).toBeHidden()
    await expect(aiTrigger).toHaveAttribute('aria-pressed', 'false')

    await nativeButton.click()
    await expect(nativeButton).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(nativeButton).toHaveAttribute('aria-pressed', 'false')

    await goBackToBoardHome(page)
    await expect(page.getByTestId('immersive-global-ai-trigger')).toHaveCount(0)
    await expect(page.getByTestId('global-ai-trigger')).toBeVisible()

    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await themeToggle.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await boardCard(page, boardId).getByRole('button', { name: /打开白板|Open Board/ }).click()
    await waitForEditorReady(page)
    await expect(page.locator('[data-board-excalidraw-root] .excalidraw.theme--dark')).toBeVisible()
    await page.setViewportSize({ width: 768, height: 840 })
    const darkGeometry = await page.evaluate(() => {
      const ai = document.querySelector<HTMLElement>('[data-testid="immersive-global-ai-trigger"]')!.getBoundingClientRect()
      const native = document.querySelector<HTMLElement>('.layer-ui__wrapper__top-right .sidebar-trigger__label-element')!.getBoundingClientRect()
      return native.left - ai.right
    })
    expect(darkGeometry).toBeGreaterThanOrEqual(8)

    await aiTrigger.click()
    await expect(panel).toBeVisible()
    await goBackToBoardHome(page)
    await expect(panel).toBeVisible()
    await expect(page.getByTestId('global-ai-trigger')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('immersive-global-ai-trigger')).toHaveCount(0)
    await panel.getByTestId('global-ai-close').click()
    await expect(panel).toBeHidden()
  } finally {
    if (boardId) {
      await clearBoardRecovery(page, boardId).catch(() => {})
      await deleteBoardIfExists(request, boardId).catch(() => {})
    }
  }
})
