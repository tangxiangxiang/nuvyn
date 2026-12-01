import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createBoardThroughUi, deleteBoardIfExists, drawRectangle, getBoard, waitForBoardSaved } from './helpers/board'
import { cleanupCreatedPaths, createDoc, openDoc, reloadApp, setEditorContent } from './helpers/edit-program'
import { ensureLedgerDashboardFixtures } from './helpers/ledger-live'

const captureDir = process.env.NUVYN_APPEARANCE_SCREENSHOTS
const modes = { light: /^(浅色|Light)$/, dark: /^(深色|Dark)$/, system: /^(跟随系统|System)$/ }

async function openAppearance(page: Page) {
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await expect(settings).toBeVisible()
  const categories = settings.locator('.settings-category-select')
  if (await categories.isVisible()) {
    await categories.selectOption('appearance')
  } else {
    await settings.getByRole('button', { name: /^(外观|Appearance)$/ }).click()
  }
  await expect(settings.locator('#settings-appearance-title')).toBeVisible()
  return settings
}

async function chooseMode(page: Page, mode: keyof typeof modes) {
  await page.getByTestId('appearance-display-mode').click()
  await page.locator('.n-base-select-option').filter({ hasText: modes[mode] }).click()
}

const ledgerSemanticTokens = ['--ledger-income', '--ledger-expense', '--ledger-transfer', '--ledger-repayment']

test('applies four combinations and responsive previews without replacing the Ledger workspace', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('/ledger')
  const dashboard = page.getByTestId('ledger-dashboard')
  await expect(dashboard).toBeVisible()
  await dashboard.evaluate((el) => el.setAttribute('data-appearance-existing-workspace', 'yes'))
  const nav = page.locator('.navbar-inner')
  const originalNavHeight = (await nav.boundingBox())!.height
  const html = page.locator('html')
  const logo = page.locator('.navbar .brand-logo')
  const record = page.getByTestId('ledger-record-button')
  const themeColors = {
    light: { ink: 'rgb(39, 39, 42)', violet: 'rgb(99, 102, 241)' },
    dark: { ink: 'rgb(212, 212, 216)', violet: 'rgb(129, 140, 248)' },
  }

  const settings = await openAppearance(page)
  for (const mode of ['light', 'dark'] as const) {
    await chooseMode(page, mode)
    let semanticColors: string[] | undefined
    for (const brand of ['ink', 'violet'] as const) {
      const card = settings.getByTestId(`appearance-brand-${brand}`)
      await card.click()
      await expect(card).toHaveAttribute('aria-pressed', 'true')
      await expect(html).toHaveAttribute('data-brand-theme', brand)
      await expect(html).toHaveAttribute('data-theme', mode)
      await expect(settings).toBeVisible()
      await expect(dashboard).toHaveAttribute('data-appearance-existing-workspace', 'yes')
      await expect(record).toHaveCSS('background-color', themeColors[mode][brand])
      if (brand === 'ink') {
        await expect(record).toHaveCSS('color', mode === 'dark' ? 'rgb(24, 24, 27)' : 'rgb(250, 250, 250)')
        await expect(logo).toHaveAttribute('src', `/logo-ink-${mode}.svg?brand=water-seal-v3`)
        await expect(page.locator('#nuvyn-favicon')).toHaveAttribute('href', new RegExp(`/logo-${mode === 'dark' ? 'white' : 'black'}\\.svg`))
      } else {
        await expect(logo).toHaveAttribute('src', '/logo-48.png?brand=water-seal-v3')
        await expect(page.locator('#nuvyn-favicon')).toHaveAttribute('href', '/logo.svg?brand=water-seal-v3')
      }
      await expect(logo).toHaveCSS('width', '24px')
      expect((await nav.boundingBox())!.height).toBe(originalNavHeight)
      const currentColors = await dashboard.evaluate((element, tokens) => tokens.map((token) =>
        getComputedStyle(element).getPropertyValue(token).trim()), ledgerSemanticTokens)
      expect(currentColors.every(Boolean)).toBe(true)
      if (semanticColors) expect(currentColors).toEqual(semanticColors)
      else semanticColors = currentColors
      if (captureDir) {
        await page.mouse.move(0, 0)
        await page.screenshot({ path: join(captureDir, `${brand}-${mode}.png`), animations: 'disabled' })
        await settings.getByRole('button', { name: /^(关闭|Close)$/ }).click()
        await expect(settings).toHaveCount(0)
        await page.screenshot({ path: join(captureDir, `ledger-${brand}-${mode}.png`), animations: 'disabled' })
        await openAppearance(page)
      }
    }
  }

  for (const width of [768, 430]) {
    await page.setViewportSize({ width, height: 900 })
    const ink = settings.getByTestId('appearance-brand-ink')
    const violet = settings.getByTestId('appearance-brand-violet')
    await expect(ink).toBeVisible()
    await expect(violet).toBeVisible()
    const [inkBox, violetBox] = await Promise.all([ink.boundingBox(), violet.boundingBox()])
    expect(inkBox!.x).toBeGreaterThanOrEqual(0)
    expect(violetBox!.x + violetBox!.width).toBeLessThanOrEqual(width)
    expect(violetBox!.y).toBe(inkBox!.y)
    await ink.click()
    await expect(html).toHaveAttribute('data-brand-theme', 'ink')
    if (captureDir) await page.screenshot({ path: join(captureDir, `ink-dark-${width}.png`), animations: 'disabled' })
    await violet.click()
    await expect(html).toHaveAttribute('data-brand-theme', 'violet')
  }
})

test('follows system changes and restores independent preferences after reload and sign-in', async ({ page }) => {
  const html = page.locator('html')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/ledger')
  await expect(html).toHaveAttribute('data-brand-theme', 'ink')
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(html).toHaveAttribute('data-theme', 'light')

  let settings = await openAppearance(page)
  await expect(settings.getByTestId('appearance-display-mode')).toContainText(modes.system)
  await settings.getByTestId('appearance-brand-violet').click()
  await chooseMode(page, 'dark')
  await expect(html).toHaveAttribute('data-brand-theme', 'violet')
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(html).toHaveAttribute('data-brand-theme', 'violet')
  await expect(html).toHaveAttribute('data-theme', 'dark')

  // Use a separate valid browser session before signing out so the worker's
  // shared fixture session remains usable by other tests.
  const owner = { username: 'e2e-owner', password: 'e2e-owner-password-strong-123' }
  const login = await page.request.post('/api/auth/login', {
    headers: { Origin: new URL(page.url()).origin }, data: owner,
  })
  expect(login.ok(), await login.text()).toBe(true)
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-logout').click()
  await expect(page).toHaveURL(/\/login(?:\?|$)/)
  await expect(page.getByTestId('auth-logo')).toHaveAttribute('src', '/logo-48.png?brand=water-seal-v3')
  await page.locator('#login-username').fill(owner.username)
  await page.locator('#login-password').fill(owner.password)
  await page.locator('.auth-submit').click()
  await expect(page.getByTestId('account-button')).toBeVisible()
  await expect(html).toHaveAttribute('data-brand-theme', 'violet')
  await expect(html).toHaveAttribute('data-theme', 'dark')

  settings = await openAppearance(page)
  await expect(settings.getByTestId('appearance-brand-violet')).toHaveAttribute('aria-pressed', 'true')
  await chooseMode(page, 'system')
  await expect(html).toHaveAttribute('data-theme', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await expect(html).toHaveAttribute('data-brand-theme', 'violet')
})

test('retains the Monaco editor and its text across appearance changes', async ({ page, request }) => {
  const created: string[] = []
  const slug = `inbox/appearance-${Date.now()}`
  try {
    await createDoc(request, slug, '# Appearance fixture\n\nA readable note.', created)
    await reloadApp(page)
    await openDoc(page, slug)
    const editor = page.locator('.editor-pane .monaco-editor').first()
    const lines = editor.locator('.view-lines')
    await setEditorContent(page, 'Text survives appearance changes.')
    await editor.evaluate((element) => element.setAttribute('data-appearance-existing-editor', 'yes'))
    const settings = await openAppearance(page)
    await settings.getByTestId('appearance-brand-violet').click()
    await chooseMode(page, 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(editor).toHaveAttribute('data-appearance-existing-editor', 'yes')
    await expect(lines).toContainText('Text survives appearance changes.')
    await settings.getByTestId('appearance-brand-ink').click()
    await expect(editor).toHaveAttribute('data-appearance-existing-editor', 'yes')
    await expect(lines).toContainText('Text survives appearance changes.')
  } finally {
    await cleanupCreatedPaths(request, created)
  }
})

test('updates Board chrome without changing the stored drawing', async ({ page, context, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/board')
  const id = await createBoardThroughUi(page)
  const settingsPage = await context.newPage()
  try {
    await drawRectangle(page)
    await waitForBoardSaved(page)
    const before = await getBoard(request, id)
    const data = before.sceneRecord.scene.engineData as { elements: { strokeColor: string }[] }
    expect(data.elements).toHaveLength(1)
    const drawing = page.locator('[data-board-excalidraw-root] .excalidraw')
    const primary = () => drawing.evaluate((el) => getComputedStyle(el).getPropertyValue('--color-primary').trim())
    await expect.poll(primary).toBe('#27272a')

    // The canvas intentionally uses its own chrome. Change the shared
    // preference from a second tab while this canvas stays mounted.
    await settingsPage.goto('/board')
    const settings = await openAppearance(settingsPage)
    await chooseMode(settingsPage, 'light')
    await settings.getByTestId('appearance-brand-violet').click()
    await expect.poll(primary).toBe('#6965db')
    await settings.getByTestId('appearance-brand-ink').click()
    await chooseMode(settingsPage, 'dark')
    await expect.poll(primary).toBe('#d4d4d8')
    const after = await getBoard(request, id)
    expect(after.sceneRecord.scene.engineData).toEqual(before.sceneRecord.scene.engineData)
  } finally {
    await settingsPage.close()
    await deleteBoardIfExists(request, id)
  }
})
