import { expect, test } from './fixtures/auth'
import { deleteBoardIfExists, uniqueBoardTitle } from './helpers/board'

test('Board Home fits a single canvas on desktop, tablet, and phone', async ({ page, request }) => {
  const title = uniqueBoardTitle('Short gallery')
  const response = await request.post('/api/board', { data: { title, folderId: null } })
  expect(response.status()).toBe(201)
  const { metadata: { id } } = await response.json()

  try {
    await page.goto('/board')
    const card = page.locator('.board-card')
    await expect(card).toHaveCount(1)
    await expect(card.getByTestId('board-card-title')).toHaveText(title)

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 768, height: 1024 },
      { width: 375, height: 812 },
    ]) {
      await test.step(`${viewport.width}×${viewport.height}`, async () => {
        await page.setViewportSize(viewport)
        const layout = await page.evaluate(() => {
          const { clientHeight, scrollHeight } = document.documentElement
          const navbar = document.querySelector('.navbar')!
          return {
            innerHeight: window.innerHeight,
            clientHeight,
            scrollHeight,
            bodyScrollHeight: document.body.scrollHeight,
            navbarHeight: navbar.getBoundingClientRect().height,
            navbarBorder: getComputedStyle(navbar).borderBottomWidth,
            boardHeight: document.querySelector('.board-home')!.getBoundingClientRect().height,
            overflow: scrollHeight - clientHeight,
            boardMode: document.documentElement.classList.contains('board-mode')
              && document.body.classList.contains('board-mode'),
            scrollbarWidth: getComputedStyle(document.documentElement).scrollbarWidth,
            webkitScrollbarDisplay: getComputedStyle(document.documentElement, '::-webkit-scrollbar').display,
          }
        })
        await test.info().attach('layout', { body: JSON.stringify(layout), contentType: 'application/json' })
        expect.soft(layout.overflow, JSON.stringify(layout)).toBe(0)
        expect.soft(layout.bodyScrollHeight).toBeLessThanOrEqual(layout.clientHeight)
        expect(layout.boardMode).toBe(true)
        expect(layout.scrollbarWidth).toBe('none')
        expect(layout.webkitScrollbarDisplay).toBe('none')
        await expect(page.locator('.board-new-folder-button')).toBeInViewport({ ratio: 1 })
        await expect(page.locator('.board-new-button')).toBeInViewport({ ratio: 1 })
        await expect(card).toBeInViewport({ ratio: 1 })
        await expect(page.locator('.board-pagination')).toHaveCount(0)
      })
    }
  } finally {
    await deleteBoardIfExists(request, id)
  }
})

test('Board Home can scroll to the last canvas on a phone without single-page controls', async ({ page, request }) => {
  const boardIds: string[] = []
  try {
    for (let index = 0; index < 6; index++) {
      const response = await request.post('/api/board', {
        data: { title: uniqueBoardTitle('Long gallery'), folderId: null },
      })
      expect(response.status()).toBe(201)
      const { metadata: { id } } = await response.json()
      boardIds.push(id)
    }

    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/board')
    const cards = page.locator('.board-card')
    await expect(cards).toHaveCount(boardIds.length)
    await expect(page.locator('.board-pagination')).toHaveCount(0)
    const maxScroll = await page.evaluate(() => {
      const { scrollHeight, clientHeight } = document.documentElement
      return scrollHeight - clientHeight
    })
    expect(maxScroll).toBeGreaterThan(0)
    const scrollbar = await page.evaluate(() => ({
      width: getComputedStyle(document.documentElement).scrollbarWidth,
      display: getComputedStyle(document.documentElement, '::-webkit-scrollbar').display,
    }))
    expect(scrollbar).toEqual({ width: 'none', display: 'none' })

    await page.mouse.move(180, 400)
    await page.mouse.wheel(0, maxScroll * 2)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(maxScroll)
    await expect(cards.last()).toBeInViewport({ ratio: 1 })
  } finally {
    for (const id of boardIds) await deleteBoardIfExists(request, id)
  }
})

test('Board scrollbar mode is removed outside Board Home and Folder pages', async ({ page }) => {
  await page.goto('/board')
  await expect.poll(() => page.locator('html').evaluate((element) => element.classList.contains('board-mode'))).toBe(true)
  await page.goto('/board/folder/e2e-missing-folder')
  await expect.poll(() => page.locator('body').evaluate((element) => element.classList.contains('board-mode'))).toBe(true)

  for (const route of ['/ledger', '/vault', '/diary']) {
    await page.goto(route)
    await expect.poll(() => page.locator('html').evaluate((element) => element.classList.contains('board-mode'))).toBe(false)
    await expect(page.locator('body')).not.toHaveClass(/board-mode/)
    if (route === '/ledger') await expect(page.locator('html')).toHaveClass(/ledger-mode/)
    else await expect(page.locator('html')).not.toHaveClass(/ledger-mode/)
  }

  await page.goto('/board')
  await expect(page.locator('html')).toHaveClass(/board-mode/)
})

test('Board Home keeps a compact phone toolbar, complete previews, and folder rows', async ({ page, request }) => {
  const title = uniqueBoardTitle('Mobile layout')
  const folderName = uniqueBoardTitle('Mobile folder')
  let boardId = ''
  let folderId = ''

  try {
    const boardResponse = await request.post('/api/board', { data: { title, folderId: null } })
    expect(boardResponse.status()).toBe(201)
    boardId = (await boardResponse.json() as { metadata: { id: string } }).metadata.id

    const folderResponse = await request.post('/api/board-folders', { data: { name: folderName } })
    expect(folderResponse.status()).toBe(201)
    folderId = (await folderResponse.json() as { id: string }).id

    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/board')
    await expect(page.locator('.board-card').filter({ hasText: title })).toBeVisible()
    await expect(page.locator('.board-folder-card').filter({ hasText: folderName })).toBeVisible()

    for (const width of [320, 375, 430, 600]) {
      await page.setViewportSize({ width, height: 812 })
      const toolbar = page.getByTestId('board-toolbar')
      const mobileLayout = await toolbar.evaluate((element) => {
        const sort = element.querySelector<HTMLElement>('.board-sort-select')!
        const box = (selector: string) => {
          const rect = element.querySelector(selector)!.getBoundingClientRect()
          return { top: rect.top, left: rect.left, right: rect.right, width: rect.width }
        }
        return {
          display: getComputedStyle(element).display,
          title: box('h2'),
          sortDisplay: getComputedStyle(sort).display,
          search: box('.board-all-search'),
          filter: box('.board-filter'),
        }
      })
      expect(mobileLayout.display).toBe('grid')
      expect(mobileLayout.sortDisplay).toBe('none')
      expect(mobileLayout.title.top).toBeLessThan(mobileLayout.search.top)
      expect(Math.abs(mobileLayout.search.top - mobileLayout.filter.top)).toBeLessThanOrEqual(4)
      expect(mobileLayout.search.width).toBeGreaterThan(90)
      await expect(page.locator('.board-home-subtitle')).toBeHidden()
      const card = page.locator('.board-card').filter({ hasText: title })
      const preview = await card.locator('.board-card-thumbnail').evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const image = document.createElement('img')
        image.src = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 500"%3E%3C/svg%3E'
        // A dynamically appended node does not receive Vue's scoped-style
        // data-v attribute, so the component's CSS would otherwise not match.
        for (const name of element.getAttributeNames()) {
          if (name.startsWith('data-v-')) image.setAttribute(name, '')
        }
        element.appendChild(image)
        const objectFit = getComputedStyle(image).objectFit
        const objectPosition = getComputedStyle(image).objectPosition
        image.remove()
        return { height: rect.height, objectFit, objectPosition }
      })
      expect(preview.height).toBeGreaterThanOrEqual(180)
      expect(preview.height).toBeLessThanOrEqual(210)
      expect(preview.objectFit).toBe('contain')
      expect(preview.objectPosition).toBe('50% 50%')
      const folderHeight = await page.locator('.board-folder-card').filter({ hasText: folderName })
        .evaluate((element) => element.getBoundingClientRect().height)
      expect(folderHeight).toBeGreaterThanOrEqual(60)
      expect(folderHeight).toBeLessThanOrEqual(64)
      await expect(page.locator('.board-pagination')).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    }

    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(page.locator('.board-home-subtitle')).toBeVisible()
    await expect(page.getByTestId('board-toolbar')).toHaveCSS('display', 'flex')
    await expect(page.locator('.board-sort-select')).toBeVisible()
    await expect(page.locator('.board-pagination')).toHaveCount(0)
    const tabletAspectRatio = await page.locator('.board-card').filter({ hasText: title })
      .locator('.board-card-thumbnail').evaluate((element) => getComputedStyle(element).aspectRatio)
    const ratioParts = tabletAspectRatio.split('/').map((value) => Number.parseFloat(value.trim()))
    expect(ratioParts[0]! / ratioParts[1]!).toBeCloseTo(1.6, 4)
  } finally {
    if (boardId) await request.delete(`/api/board/${encodeURIComponent(boardId)}`).catch(() => {})
    if (folderId) await request.delete(`/api/board-folders/${encodeURIComponent(folderId)}`).catch(() => {})
  }
})

test.describe('Board Home on touch devices', () => {
  test.use({ hasTouch: true })

  test('aligns loading, canvas, and folder grids and keeps long folder toolbars usable', async ({ page, request }) => {
    const name = '跨平台系统架构设计与维护 · Architecture and platform maintenance for shared services'
    const folderResponse = await request.post('/api/board-folders', { data: { name } })
    expect(folderResponse.status()).toBe(201)
    const { id: folderId } = await folderResponse.json()
    const boardResponse = await request.post('/api/board', { data: { title: name, folderId: null } })
    expect(boardResponse.status()).toBe(201)
    const { metadata: { id: boardId } } = await boardResponse.json()
    const viewports = [
      { width: 1920, columns: 5 },
      { width: 1440, columns: 5 },
      { width: 1280, columns: 5 },
      { width: 1024, columns: 4 },
      { width: 768, columns: 3 },
      { width: 700, columns: 2 },
      { width: 375, columns: 1 },
    ]
    const columnWidths = (element: Element) => getComputedStyle(element).gridTemplateColumns
    const skeleton = page.locator('.board-skeleton-grid')
    const layouts = new Map<number, string>()
    let release = () => {}
    const loading = new Promise<void>((resolve) => { release = resolve })
    await page.route(/\/api\/(?:board|board-folders)$/, async (route) => {
      await loading
      await route.continue()
    }, { times: 2 })
    try {
      await page.goto('/board', { waitUntil: 'domcontentloaded' })
      await expect(skeleton).toBeVisible()
      for (const { width, columns } of viewports) {
        await page.setViewportSize({ width, height: 900 })
        const widths = await skeleton.evaluate(columnWidths)
        expect(widths.split(' '), `${width}px grid`).toHaveLength(columns)
        await expect(skeleton.locator('.board-skeleton-card:visible')).toHaveCount(columns)
        layouts.set(width, widths)
      }
      release()
      const card = page.locator(`[data-board-id="${boardId}"]`)
      const folder = page.locator(`[data-folder-id="${folderId}"]`)
      await expect(card).toBeVisible()
      for (const { width } of viewports) {
        await page.setViewportSize({ width, height: 900 })
        expect(await page.locator('.board-gallery').evaluate(columnWidths)).toBe(layouts.get(width))
        expect(await page.locator('.board-folder-grid').evaluate(columnWidths)).toBe(layouts.get(width))
      }
      for (const viewport of [{ width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
        await page.setViewportSize(viewport)
        for (const menu of [card.locator('.board-card-menu'), folder.locator('.board-folder-menu')]) {
          expect(Number(await menu.evaluate((element) => getComputedStyle(element).opacity))).toBeGreaterThan(0)
          await menu.tap()
          await expect(page.locator('.n-dropdown-menu:visible')).toHaveCount(1)
          await page.locator('#board-all-heading').tap()
          await expect(page.locator('.n-dropdown-menu:visible')).toHaveCount(0)
        }
      }

      await folder.locator('.board-folder-open').tap()
      await expect(page.locator('.board-breadcrumb-name')).toHaveAttribute('title', name)
      for (const width of [1024, 768, 700, 601]) {
        await page.setViewportSize({ width, height: 900 })
        const toolbar = await page.getByTestId('board-toolbar').evaluate((element) => {
          const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect()
          return { titleEnd: box('h2').right, searchStart: box('.board-all-search').left,
            searchWidth: box('.board-all-search').width, sortEnd: box('.board-sort-select').right,
            toolbarEnd: element.getBoundingClientRect().right }
        })
        expect(toolbar.titleEnd).toBeLessThan(toolbar.searchStart)
        expect(toolbar.searchWidth).toBeGreaterThanOrEqual(120)
        expect(toolbar.sortEnd).toBeLessThanOrEqual(toolbar.toolbarEnd + 1)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      }
    } finally {
      release()
      await deleteBoardIfExists(request, boardId)
      await request.delete(`/api/board-folders/${folderId}`)
    }
  })
})
