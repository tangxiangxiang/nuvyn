import { randomUUID } from 'node:crypto'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc, openDoc, waitForVaultReady } from './helpers/edit-program'

test('stable Note URLs survive rename and move, and a deleted ID never opens its replacement', async ({ page, request }, testInfo) => {
  const slug = `permalink-${randomUUID().slice(0, 8)}`
  const original = `inbox/${slug}`
  const renamed = `inbox/${slug}-renamed`
  const moved = `archive/${slug}/moved`
  const created: string[] = []
  try {
    const { documentId } = await createDoc(request, original, '# Stable Note\n\nA Note with a durable address.\n', created)
    const stable = `/note/${documentId}`
    await page.goto(`/vault/${original}?tag=one%26two#stable-note`)
    await waitForVaultReady(page)
    await expect(page.locator(`[data-tab-id="${original}"]`)).toBeVisible()
    expect(new URL(page.url()).pathname).toBe(stable)
    expect(new URL(page.url()).searchParams.get('tag')).toBe('one&two')
    expect(new URL(page.url()).hash).toBe('#stable-note')

    const folder = await request.post('/api/folders', { data: { path: `archive/${slug}` } })
    expect(folder.status(), await folder.text()).toBe(201)
    for (const [from, to] of [[original, renamed], [renamed, moved]]) {
      const result = await request.patch('/api/posts/' + from, { data: { targetPath: to, noAutoSuffix: true } })
      expect(result.ok(), await result.text()).toBe(true)
      created.push(to)
      expect(new URL(page.url()).pathname).toBe(stable)
      await page.reload()
      await waitForVaultReady(page)
      await expect(page.locator(`[data-tab-id="${to}"]`)).toBeVisible()
      expect(new URL(page.url()).pathname).toBe(stable)
    }
    await expect(page.locator(`[data-tree-key="file:${moved}"]`)).toBeVisible()
    if (await page.getByTestId('view-toggle').getAttribute('data-view-mode') !== 'read') {
      const toggle = page.getByTestId('view-toggle')
      if (await toggle.isVisible() && !(await page.locator('.reading-pane').isVisible())) await toggle.click()
    }
    await page.screenshot({ path: testInfo.outputPath('note-stable-permalink.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 430, height: 850 })
    await page.goto(stable)
    await waitForVaultReady(page)
    await expect(page.locator('.reading-pane, .editor-pane')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('note-stable-permalink-mobile.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 1440, height: 900 })

    const removed = await request.delete('/api/posts/' + moved)
    expect(removed.ok(), await removed.text()).toBe(true)
    const replacement = await createDoc(request, moved, '# New document at the same path\n', created)
    expect(replacement.documentId).not.toBe(documentId)
    await page.goto(stable)
    await expect(page.getByTestId('note-route-problem')).toBeVisible()
    await expect(page.locator(`[data-tab-id="${moved}"][aria-selected="true"]`)).toHaveCount(0)
    await page.getByTestId('note-route-problem').getByRole('button', { name: /返回笔记|Back to Note/ }).click()
    await expect(page).toHaveURL(/\/note$/)
  } finally {
    await cleanupCreatedPaths(request, created)
    await request.delete(`/api/folders/archive/${slug}`)
  }
})

test('direct notes and intentional tab opens participate in back and forward', async ({ page, request }) => {
  const slug = randomUUID().slice(0, 8)
  const first = `inbox/timeline-first-${slug}`
  const second = `inbox/timeline-second-${slug}`
  const created: string[] = []
  try {
    const a = await createDoc(request, first, '# First note\n', created)
    const b = await createDoc(request, second, '# Second note\n', created)
    await page.goto('/note/' + a.documentId)
    await waitForVaultReady(page)
    await expect(page.locator(`[data-tab-id="${first}"]`)).toBeVisible()
    await openDoc(page, second)
    await expect(page).toHaveURL(new RegExp(`/note/${b.documentId}$`))
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/note/${a.documentId}$`))
    await expect(page.locator(`.editor-pane[data-path="${first}"]`)).toBeVisible()
    await page.goForward()
    await expect(page.locator(`.editor-pane[data-path="${second}"]`)).toBeVisible()
    await page.locator(`[data-tab-id="${second}"]`).locator('.tab-close').click()
    await expect(page).toHaveURL(/\/note$/)
    await expect(page.locator(`[data-tab-id="${first}"]`)).toBeVisible()
  } finally { await cleanupCreatedPaths(request, created) }
})

test('anonymous historical Note links resume after login and plain login opens Home', async ({ page, request }) => {
  const path = `inbox/login-permalink-${randomUUID().slice(0, 8)}`
  const created: string[] = []
  const login = async () => {
    await page.locator('#login-username').fill('e2e-owner')
    await page.locator('#login-password').fill('e2e-owner-password-strong-123')
    await page.locator('.auth-submit').click()
  }
  const logout = async () => {
    await page.getByTestId('account-button').click()
    await page.getByTestId('account-logout').click()
    await expect(page).toHaveURL(/\/login(?:[?#]|$)/)
  }
  try {
    const { documentId } = await createDoc(request, path, '# Note after login\n', created)
    // Use a separate page session; logging out must not revoke the worker fixture.
    await page.context().clearCookies()
    await page.goto('/login')
    await login()
    await expect(page).not.toHaveURL(/\/login(?:[?#]|$)/)
    await page.goto('/note')
    await waitForVaultReady(page)
    const { user } = await (await page.request.get('/api/auth/status')).json()
    await page.evaluate(owner => {
      localStorage.setItem(`nuvyn.workspace.default:${owner.id}:${encodeURIComponent(owner.username)}`, 'note')
    }, user)
    await logout()
    const legacy = `/vault/${path}?retained=a%2Bb#note-after-login`
    await page.goto(legacy)
    await expect(page).toHaveURL(/\/login\?redirect=/)
    expect(new URL(page.url()).searchParams.get('redirect')).toBe(legacy)
    await login()
    await waitForVaultReady(page)
    await expect(page.locator(`[data-tab-id="${path}"]`)).toBeVisible()
    await expect(page).toHaveURL(`/note/${documentId}?retained=a%2Bb#note-after-login`)
    await logout()
    await page.goto('/login')
    await login()
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible()
    await expect(page.locator('.editor-pane')).toHaveCount(0)
  } finally { await cleanupCreatedPaths(request, created) }
})
