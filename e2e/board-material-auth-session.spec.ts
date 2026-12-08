import { expect, test } from './fixtures/auth'
import { boardCard, createBoardThroughUi, deleteBoardIfExists, goBackToBoardHome, openEditorMenuItem, waitForEditorReady } from './helpers/board'

for (const pendingArchived of [false, true]) {
  test(`reloads materials after SPA logout and same-owner login (${pendingArchived ? 'old list pending' : 'warm cache'})`, async ({ page, playwright, baseURL }) => {
    const owner = { username: 'e2e-owner', password: 'e2e-owner-password-strong-123' }
    const independent = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL! } })
    const materialName = 'Material session regression fixture'
    let id = ''
    let board = ''
    let releaseOldList: (() => void) | undefined
    try {
      expect((await independent.post('/api/auth/login', { data: owner })).status()).toBe(200)
      // Revoking the page's real session must not revoke the worker fixture
      // shared by the rest of the application test shard.
      expect((await page.request.post('/api/auth/login', {
        headers: { Origin: baseURL! }, data: owner,
      })).status()).toBe(200)
      const created = await independent.post('/api/board-materials', { data: {
        name: materialName, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
      } })
      expect(created.status()).toBe(201)
      id = (await created.json()).id
      await page.goto('/board')
      await page.evaluate(() => { Object.defineProperty(window, '__materialAuthSameDocument', { value: true }) })
      board = await createBoardThroughUi(page)
      const reads: string[] = []
      page.on('request', (request) => {
        const url = new URL(request.url())
        if (request.method() === 'GET' && url.pathname === '/api/board-materials') reads.push(url.search)
      })
      if (pendingArchived) {
        const hold = new Promise<void>((resolve) => { releaseOldList = resolve })
        await page.route('**/api/board-materials?archived=true', async (route) => {
          const response = await route.fetch()
          await hold
          await route.fulfill({ response })
        }, { times: 1 })
      }
      await openEditorMenuItem(page, /我的素材|My materials/)
      const card = page.getByTestId('board-material-panel').locator('.board-material-card').filter({ hasText: materialName })
      const close = page.getByTestId('board-material-panel').getByRole('button', { name: /关闭|Close/ })
      if (pendingArchived) {
        await expect(page.getByTestId('board-material-panel').getByRole('status')).toBeVisible()
        await expect(card).toHaveCount(0)
        await expect.poll(() => reads).toEqual(['', '?archived=true'])
      } else {
        await expect(card).toBeVisible()
        expect(reads).toEqual(['', '?archived=true'])
        await close.click()
        await openEditorMenuItem(page, /我的素材|My materials/)
        await expect(card).toBeVisible()
        expect(reads).toEqual(['', '?archived=true'])
      }
      await close.click()
      await goBackToBoardHome(page)
      await page.getByTestId('account-button').click()
      await page.getByTestId('account-logout').click()
      await expect(page).toHaveURL(/\/login(?:\?|$)/)
      expect((await independent.post(`/api/board-materials/${id}/archive`)).status()).toBe(200)
      expect((await independent.delete(`/api/board-materials/${id}`)).status()).toBe(204)
      expect(reads).toEqual(['', '?archived=true'])
      await page.locator('#login-username').fill(owner.username)
      await page.locator('#login-password').fill(owner.password)
      await page.locator('.auth-submit').click()
      await expect(page).not.toHaveURL(/\/login(?:\?|$)/)
      await page.getByTestId('account-button').waitFor()
      // SPA navigation (rather than a full reload that would clear the module).
      await page.getByTestId('mobile-workspace-selector').click()
      await page.getByTestId('workspace-switcher-board').click()
      await expect(page.getByTestId('board-home')).toBeVisible()
      await boardCard(page, board).getByRole('button', { name: /打开白板|Open Board/ }).click()
      await waitForEditorReady(page)
      await openEditorMenuItem(page, /我的素材|My materials/)
      expect(await page.evaluate(() => Reflect.get(window, '__materialAuthSameDocument'))).toBe(true)
      // The new pair must start independently, even while the old archived
      // response is still held at the browser boundary.
      await expect.poll(() => reads).toEqual(['', '?archived=true', '', '?archived=true'])
      await expect(page.getByTestId('board-material-panel').getByRole('status')).toHaveCount(0)
      await expect(card).toHaveCount(0)
      if (releaseOldList) {
        const completed = page.waitForResponse((response) => new URL(response.url()).search === '?archived=true'
          && new URL(response.url()).pathname === '/api/board-materials')
        releaseOldList()
        await (await completed).finished()
        await expect(card).toHaveCount(0)
        expect(reads).toHaveLength(4)
      }
    } finally {
      releaseOldList?.()
      if (id) {
        await independent.post(`/api/board-materials/${id}/archive`).catch(() => {})
        await independent.delete(`/api/board-materials/${id}`).catch(() => {})
      }
      if (board) await deleteBoardIfExists(independent, board).catch(() => {})
      await independent.dispose()
    }
  })
}
