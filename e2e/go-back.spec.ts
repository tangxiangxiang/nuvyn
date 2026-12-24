import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc, waitForVaultReady } from './helpers/edit-program'
import { deleteBoardIfExists, waitForEditorReady } from './helpers/board'
import { selectWorkspace } from './helpers/workspace-navigation'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

async function goBack(page: Page) {
  await page.keyboard.press('g')
  await page.keyboard.press('b')
}

test('G B returns from a Home recent note without adding a history entry', async ({ page, request }) => {
  const path = 'inbox/go-back-' + randomUUID().slice(0, 8)
  const paths: string[] = []
  try {
    const note = await createDoc(request, path, '# Back test\n', paths)
    expect((await request.post('/api/home/recent/notes/' + note.documentId)).status()).toBe(204)
    await page.goto('/')
    const home = page.getByRole('article', { name: 'HOME' })
    const recentNote = home.getByRole('region', { name: '最近访问' }).locator('a[href="/note/' + note.documentId + '"]')
    // Wait for the actual note read while the lazy Note workspace resolves.
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/posts/' + path && response.ok()),
      recentNote.click(),
    ])
    await expect(page).toHaveURL('/note/' + note.documentId)
    await waitForVaultReady(page)
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
    await goBack(page)
    await expect(page).toHaveURL('/')
    await expect(home).toBeVisible()
    await page.goForward()
    await expect(page).toHaveURL('/note/' + note.documentId)
    await waitForVaultReady(page)
  } finally {
    await cleanupCreatedPaths(request, paths)
  }
})

test('G B in the immersive board editor returns to the actual Home predecessor', async ({ page, request }) => {
  const made = await request.post('/api/board', { data: { title: 'go-back-' + randomUUID().slice(0, 8), folderId: null } })
  expect(made.status()).toBe(201)
  const board = (await made.json()).metadata.id
  try {
    // Opening the original board records a real recent visit.
    await page.goto('/board/' + board)
    await waitForEditorReady(page)
    await page.goto('/')
    const home = page.getByRole('article', { name: 'HOME' })
    await home.getByRole('region', { name: '最近访问' }).locator('a[href="/board/' + board + '"]').click()
    await waitForEditorReady(page)
    await goBack(page)
    await expect(page).toHaveURL('/')
    await expect(home).toBeVisible()
  } finally {
    await deleteBoardIfExists(request, board)
  }
})

test('G B also works for ordinary Ledger workspace navigation', async ({ page }) => {
  await page.goto('/ledger')
  await expect(page.getByTestId('ledger-page')).toBeVisible()
  await page.locator('.navbar .brand').click()
  await expect(page.getByRole('article', { name: 'HOME' })).toBeVisible()
  await selectWorkspace(page, 'ledger')
  await expect(page.getByTestId('ledger-page')).toBeVisible()
  // The shortcut intentionally yields while the workspace selection dialog closes.
  await expect(page.locator('.workspace-switcher-modal')).toHaveCount(0)
  await goBack(page)
  await expect(page).toHaveURL('/')
})
