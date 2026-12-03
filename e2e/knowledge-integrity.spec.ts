import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc, gotoVaultReady, openDoc } from './helpers/edit-program'

const captures = process.env.NUVYN_INTEGRITY_SCREENSHOTS
const endpoint = '**/api/note/knowledge-integrity'
const start = /^(开始检查|Start check)$/
const openLabel = /^(打开完整性检查|Open integrity check)$/

async function openIntegrity(page: Page) {
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await expect(settings).toBeVisible()
  const category = settings.locator('.settings-category-select')
  if (await category.isVisible()) await category.selectOption('maintenance')
  else await settings.getByRole('button', { name: /^(数据与维护|Data & maintenance)$/ }).click()
  await settings.getByRole('button', { name: /^(知识库完整性|Knowledge Integrity)$/ }).click()
  const trigger = settings.getByRole('button', { name: openLabel })
  await trigger.click()
  const dialog = page.getByTestId('knowledge-integrity-dialog')
  await expect(dialog).toBeVisible()
  return { dialog, settings, trigger }
}

test('scans saved notes on demand, filters findings and selects the exact occurrence in Monaco', async ({ page, request, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const created: string[] = []
  const slug = 'inbox/integrity-locate-fixture'
  const missing = '[[e2e-integrity-missing]]'
  try {
    const body = ['# Integrity fixture', '', missing, '', 'Second occurrence: ' + missing,
      '', '![Missing image](./e2e-integrity-missing.png)'].join('\n')
    await createDoc(request, slug, body, created)
    await gotoVaultReady(page)
    await openDoc(page, slug)
    await page.getByTestId('view-toggle').click()
    await expect(page.locator('.reading-pane')).toBeVisible()

    const calls: string[] = []
    page.on('request', event => {
      if (new URL(event.url()).pathname.endsWith('/api/note/knowledge-integrity')) calls.push(event.method())
    })
    const { dialog } = await openIntegrity(page)
    await expect(dialog.getByText(/检查知识库中的失效引用|Check references across your notes/)).toBeVisible()
    expect(calls).toEqual([])
    await dialog.getByRole('button', { name: start }).click()
    await expect(dialog.getByRole('button', { name: /重新检查|Check again/ })).toBeVisible()
    expect(calls).toEqual(['POST'])
    await dialog.locator('[data-category="document"]').click()
    const search = dialog.getByRole('textbox', { name: /搜索文档或引用|Search notes or references/ })
    await expect(search).toBeFocused()
    await search.fill('e2e-integrity-missing')
    const rows = dialog.locator('.integrity-issue').filter({ hasText: missing })
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(1)).toContainText(/第 5 行|Line 5/)
    await rows.nth(1).click()
    await expect(dialog).toBeHidden()
    await expect(page.locator('.settings-modal')).toBeHidden()
    const editor = page.locator('.editor-pane .monaco-editor')
    await expect(editor).toBeVisible()
    await expect(editor.locator('.selected-text')).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(missing)
    const stored = await request.get('/api/posts/' + slug)
    expect((await stored.json()).raw).toContain('Second occurrence: ' + missing)
  } finally {
    await cleanupCreatedPaths(request, created)
  }
})

test('follows a stable document identity and relocates a unique reference after an edit', async ({ page, request, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const created: string[] = []
  const source = 'inbox/integrity-before-move'
  const moved = 'archive/integrity-after-move'
  const missing = '[[e2e-integrity-relocated-reference]]'
  try {
    const original = await createDoc(request, source, '# Move fixture\n\n' + missing, created)
    await gotoVaultReady(page)
    const { dialog } = await openIntegrity(page)
    await dialog.getByRole('button', { name: start }).click()
    await dialog.locator('[data-category="document"]').click()
    const issue = dialog.locator('.integrity-issue').filter({ hasText: missing })
    await expect(issue).toContainText(/第 3 行|Line 3/)
    const relocate = await request.patch('/api/posts/' + source, { data: { targetPath: moved } })
    expect(relocate.ok()).toBe(true)
    created.push(moved)
    const changed = '# Move fixture\n\nNew paragraph\n\n' + missing
    expect((await request.put('/api/posts/' + moved, { data: { raw: changed, baseRaw: original.raw } })).ok()).toBe(true)
    await issue.click()
    await expect(page).toHaveURL(/\/vault\/archive\/integrity-after-move$/)
    await expect(page.locator('.editor-pane .monaco-editor .selected-text')).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(missing)
    const stored = await (await request.get('/api/posts/' + moved)).json()
    expect(stored).toMatchObject({ raw: changed, metadata: { id: original.documentId } })
  } finally {
    await cleanupCreatedPaths(request, created)
  }
})

test('cancels late results and restores focus when dismissing the top dialog', async ({ page }) => {
  let release!: () => void
  const responseReady = new Promise<void>(resolve => { release = resolve })
  await page.route(endpoint, async route => {
    await responseReady
    await route.fulfill({
      status: 200, contentType: 'application/x-ndjson',
      body: JSON.stringify({
        type: 'report', report: {
          state: 'completed', checkedAt: 0, total: 0, checked: 0, clean: 0, affected: 0, incomplete: 0, issues: [],
        },
      }) + '\n',
    }).catch(() => {})
  })
  try {
    await gotoVaultReady(page)
    const { dialog, settings, trigger } = await openIntegrity(page)
    const requested = page.waitForRequest(endpoint)
    await dialog.getByRole('button', { name: start }).click()
    await requested
    await expect(dialog.getByText(/正在检查知识库|Checking the vault/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(settings).toBeVisible()
    await expect(trigger).toBeFocused()
    release()
    await trigger.click()
    await expect(dialog.getByText(/检查已取消|Check cancelled/)).toBeVisible()
    await expect(dialog.getByText(/未发现引用问题|No reference issues found/)).toHaveCount(0)
  } finally {
    release()
  }
})

test('fits and scrolls at desktop and tablet sizes in light and dark mode', async ({ page, request }) => {
  const created: string[] = []
  try {
    await createDoc(request, 'inbox/integrity-appearance-fixture', [
      '# Release checklist', '', 'Review the source references before sharing this note.', '',
      '[[meeting-notes]]', '[Design overview](./overview.md#milestones)',
      '![Architecture diagram](@/attachments/images/example.png)',
      ...Array.from({ length: 12 }, (_, index) => '[[project-note-' + (index + 1) + ']]'),
    ].join('\n'), created)
    await page.addInitScript(() => {
      localStorage.setItem('nuvyn.theme', 'system')
      if (!localStorage.getItem('nuvyn.appearance.brand')) localStorage.setItem('nuvyn.appearance.brand', 'ink')
    })
    await page.setViewportSize({ width: 1280, height: 840 })
    await page.emulateMedia({ colorScheme: 'light' })
    await gotoVaultReady(page)
    const { dialog } = await openIntegrity(page)
    await dialog.getByRole('button', { name: start }).click()
    await expect(dialog.getByRole('button', { name: /重新检查|Check again/ })).toBeVisible()
    for (const [mode, width, height] of [
      ['light', 1280, 840], ['dark', 1280, 840], ['dark', 768, 600], ['light', 390, 600],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: mode })
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode)
      const box = (await dialog.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(height)
      if (captures) await page.screenshot({ path: join(captures, `integrity-${mode}-${width}.png`), animations: 'disabled' })
    }
    await dialog.locator('[data-category="document"]').click()
    await expect(dialog.locator('.integrity-issue')).toHaveCount(14)
    const body = dialog.locator('.integrity-body')
    await expect(body).toHaveCSS('scrollbar-width', 'none')
    expect(await body.evaluate(element => {
      element.scrollTop = element.scrollHeight
      return element.scrollTop > 0
    })).toBe(true)
    await page.evaluate(() => localStorage.setItem('nuvyn.appearance.brand', 'violet'))
    await gotoVaultReady(page)
    await expect(page.locator('html')).toHaveAttribute('data-brand-theme', 'violet')
    const violet = (await openIntegrity(page)).dialog
    await violet.getByRole('button', { name: start }).click()
    await violet.locator('[data-category="document"]').click()
    await expect(violet.locator('.integrity-issue')).toHaveCount(14)
    if (captures) await page.screenshot({ path: join(captures, 'integrity-violet-light-390.png'), animations: 'disabled' })
  } finally {
    await cleanupCreatedPaths(request, created)
  }
})
