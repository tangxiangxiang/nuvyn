import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc, openDoc, waitForVaultReady } from './helpers/edit-program'

test('ordinary rename updates references while Diary remains locked', async ({ page, request, baseURL }) => {
  const id = Date.now()
  const source = `inbox/e2e-rename-${id}`
  const backlink = `inbox/e2e-backlink-${id}`
  const newName = `e2e-renamed-${id}`
  const destination = `inbox/${newName}`
  const dayUrl = '/api/diary/life/days/1999-02-16'
  const created: string[] = []
  let diaryCreated = false
  const password = 'e2e-diary-access-password-strong-123'
  const origin = { Origin: baseURL! }
  const policy = async () => (await (await request.get('/api/diary/access/policy')).json()).mode
  const originalMode = await policy()
  let configured = false
  const lock = async () => {
    const response = await request.post('/api/diary/access/lock', { headers: origin })
    expect(response.ok(), await response.text()).toBe(true)
    const status = await request.get('/api/diary/access/status')
    expect(await status.json()).toMatchObject({ mode: 'protected', state: 'LOCKED' })
  }
  const unlock = async () => {
    const response = await request.post('/api/diary/access/unlock', { headers: origin, data: { password } })
    expect(response.ok(), await response.text()).toBe(true)
    return { ...origin, 'X-Nuvyn-Diary-Capability': (await response.json()).capability }
  }
  try {
    if (originalMode !== 'protected') {
      const response = await request.post('/api/diary/access/policy', {
        headers: origin, data: { mode: 'protected', password },
      })
      expect(response.ok(), await response.text()).toBe(true)
      configured = true
    }
    const headers = await unlock()
    const diary = await request.put(dayUrl, {
      headers, data: { expectedVersion: 0, moodId: null, description: 'Private record' },
    })
    expect(diary.ok(), await diary.text()).toBe(true)
    diaryCreated = true
    await lock()
    expect((await request.get(dayUrl, { headers })).status()).toBe(423)
    expect((await request.get(dayUrl)).status()).toBe(423)
    await createDoc(request, source, '# Source\n', created)
    await createDoc(request, backlink, `# Backlink\n\n[[${source}]]\n`, created)
    await page.goto('/vault')
    await waitForVaultReady(page)
    await openDoc(page, source)
    await page.locator(`[data-tree-key="file:${source}"]`).click({ button: 'right' })
    await page.locator('.tree-context-menu button', { hasText: 'Rename' }).click()
    const prompt = page.locator('.n-dialog[role="dialog"]')
    await prompt.getByRole('textbox').fill(newName)
    await prompt.getByRole('button', { name: 'Confirm', exact: true }).click()
    const confirmation = page.getByRole('dialog', { name: /link to this note/i })
    created.push(destination)
    await confirmation.getByRole('button').last().click()
    await expect(page.locator(`[data-tab-id="${destination}"]`)).toBeVisible()
    const updated = await (await request.get(`/api/posts/${backlink}`)).json()
    expect(updated.raw).toContain(`[[${destination}]]`)
    const privateRead = await request.get(dayUrl, { headers })
    expect(privateRead.status()).toBe(423)
    expect(await privateRead.text()).not.toContain('Private record')
    expect(await (await request.get('/api/diary/access/status')).json())
      .toMatchObject({ mode: 'protected', state: 'LOCKED' })
  } finally {
    await cleanupCreatedPaths(request, created)
    try {
      if (diaryCreated) {
        const headers = await unlock()
        const response = await request.delete(dayUrl, { headers, data: { expectedVersion: 1 } })
        expect(response.ok(), await response.text()).toBe(true)
        await lock()
      }
    } finally {
      if (configured) {
        const response = await request.post('/api/diary/access/policy', {
          headers: origin, data: { mode: 'standard', password },
        })
        expect(response.ok(), await response.text()).toBe(true)
      }
    }
  }
})
