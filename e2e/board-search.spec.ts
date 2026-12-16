import { expect, test } from './fixtures/auth'
import {
  createBoardThroughUi,
  deleteBoardIfExists,
  drawRectangle,
  getBoard,
  goBackToBoardHome,
  readCheckpoint,
  waitForBoardSaved,
  waitForEditorReady,
} from './helpers/board'
import { CURRENT_BOARD_SCENE_VERSION } from '../shared/boardProtocol'

interface BoardRuntimeViewport {
  centerX: number
  centerY: number
  zoom: number
  viewportWidth: number
  viewportHeight: number
}

async function readBoardRuntimeViewport(page: import('@playwright/test').Page): Promise<BoardRuntimeViewport> {
  let viewport: BoardRuntimeViewport | null = null
  await expect.poll(async () => {
    const raw = await page.locator('[data-board-excalidraw-root]').getAttribute('data-board-viewport')
    if (!raw) return null
    try {
      viewport = JSON.parse(raw) as BoardRuntimeViewport
      return viewport
    } catch {
      return null
    }
  }).not.toBeNull()
  if (!viewport) throw new Error('Board runtime viewport was not reported')
  return viewport
}

function savedTextScene(text: string, elementId: string) {
  return {
    engineData: {
      elements: [{
        id: elementId,
        type: 'text',
        text,
        originalText: text,
        isDeleted: false,
      }],
      fileMap: {},
    },
    persistentAppState: {},
    assetRefs: [],
  }
}

async function searchFor(page: import('@playwright/test').Page, query: string) {
  const searchButton = page.locator('.nav-search')
  await expect(searchButton).toBeVisible()
  await searchButton.click()
  const dialog = page.getByRole('dialog', { name: /全局搜索|Global search/ })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox', { name: /搜索全部内容|Search all content/ }).fill(query)
  return { dialog, results: page.getByRole('option') }
}

async function searchForFromOpenBoard(page: import('@playwright/test').Page, query: string) {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p')
  const dialog = page.getByRole('dialog', { name: /全局搜索|Global search/ })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox', { name: /搜索全部内容|Search all content/ }).fill(query)
  return { dialog, results: page.getByRole('option') }
}

async function distantTextScene(page: import('@playwright/test').Page) {
  return await page.evaluate(async () => {
    const excalidraw = await import('/node_modules/.vite/deps/@excalidraw_excalidraw.js')
    const elements = excalidraw.convertToExcalidrawElements([
      { type: 'text', id: 'search-target-alpha', x: 16000, y: -12000, text: 'Alpha target in far north east', fontSize: 24 },
      { type: 'text', id: 'search-target-beta', x: -18000, y: 14000, text: 'Beta target in far south west', fontSize: 24 },
    ])
    return {
      engineData: { elements, fileMap: {} },
      persistentAppState: { zoom: 1, scrollX: 0, scrollY: 0 },
      assetRefs: [],
    }
  })
}

test('Ctrl/Cmd+P opens global search from Board after the app shell is ready', async ({ page }) => {
  await page.goto('/board')
  const searchButton = page.locator('.nav-search')
  await expect(searchButton).toBeVisible()
  await searchButton.focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p')
  await expect(page.getByRole('dialog', { name: /全局搜索|Global search/ })).toBeVisible()
})

test('Board ID search opens the matching canvas without requesting a body highlight', async ({ page, request }) => {
  const title = 'Canvas identified by ID'
  const created = await request.post('/api/board', { data: { title } })
  expect(created.status()).toBe(201)
  const { metadata: { id } } = await created.json() as { metadata: { id: string } }
  try {
    await page.goto('/board')
    await page.locator('.board-all-search input').fill(id.slice(-12))
    await expect(page.locator(`[data-board-id="${id}"]`)).toBeVisible()
    const { results } = await searchFor(page, `  ${id.toUpperCase()}  `)
    const result = results.filter({ hasText: title })
    await expect(result).toHaveCount(1)
    await expect(result).not.toContainText(id)
    await expect(result.locator('mark')).toHaveCount(0)
    await result.click()
    await expect(page).toHaveURL(new RegExp(`/board/${id}$`))
    await waitForEditorReady(page)
    await expect(page.locator('[data-board-excalidraw-root]')).not.toHaveAttribute('data-search-reveal-element-id', /.+/)
  } finally { await deleteBoardIfExists(request, id) }
})

test('Board global search finds saved text, opens the canvas, and tracks saved revisions', async ({ page, request }) => {
  const title = `B9 E2E body search ${Date.now()}`
  let boardId = ''

  try {
    await page.goto('/board')
    boardId = await createBoardThroughUi(page)
    const renamed = await request.patch(`/api/board/${encodeURIComponent(boardId)}`, { data: { title } })
    expect(renamed.status()).toBe(200)

    const root = page.locator('[data-board-excalidraw-root]')
    await root.getByTestId('toolbar-text').click()
    const canvas = root.locator('canvas.excalidraw__canvas.interactive')
    await canvas.click({ position: { x: 360, y: 220 } })
    const textEditor = root.locator('textarea[data-type="wysiwyg"]')
    await expect(textEditor).toBeVisible()
    await textEditor.fill('死锁的四个必要条件')
    await textEditor.evaluate((element) => (element as HTMLTextAreaElement).blur())
    await waitForBoardSaved(page)
    const savedBoard = await getBoard(request, boardId)
    const checkpointBeforeSearch = await readCheckpoint(page, boardId)
    expect(JSON.stringify(savedBoard.sceneRecord.scene.engineData)).toContain('死锁的四个必要条件')

    await page.goto('/board')

    const firstSearch = await searchFor(page, '死锁')
    const bodyResult = firstSearch.results.filter({ hasText: title })
    await expect(bodyResult).toHaveCount(1)
    await expect(bodyResult).toContainText(/正文|Content/)
    await expect(bodyResult).toContainText('死锁的四个必要条件')
    await expect(bodyResult.locator('.palette-note-highlight')).toHaveText('死锁')
    await expect(bodyResult.locator('.palette-path')).toHaveCount(0)
    await bodyResult.click()
    await expect(page).toHaveURL(new RegExp(`/board/${boardId}$`))
    await waitForEditorReady(page)
    const revealedRoot = page.locator('[data-board-excalidraw-root]')
    await expect(revealedRoot).toHaveAttribute('data-search-reveal-element-id', /.+/)
    await expect.poll(async () => revealedRoot.getAttribute('data-search-reveal-geometry')).not.toBeNull()
    const checkpointAfterReveal = await readCheckpoint(page, boardId)
    expect(checkpointAfterReveal).toEqual(checkpointBeforeSearch)

    const originalSize = page.viewportSize()
    if (!originalSize) throw new Error('Expected a CSS viewport size')
    const currentBoard = await getBoard(request, boardId)
    const currentElements = (currentBoard.sceneRecord.scene.engineData as { elements: Array<Record<string, unknown>> }).elements
    const searchedElement = currentElements.find((element) => element.text === '死锁的四个必要条件')
    expect(searchedElement).toBeTruthy()
    const targetCenterX = Number(searchedElement?.x) + Number(searchedElement?.width) / 2
    const targetCenterY = Number(searchedElement?.y) + Number(searchedElement?.height) / 2
    const beforeResize = await readBoardRuntimeViewport(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(async () => {
      const viewport = await readBoardRuntimeViewport(page)
      return Math.abs(viewport.viewportWidth - beforeResize.viewportWidth)
    }).toBeGreaterThan(5)
    const resizedSearchViewport = await readBoardRuntimeViewport(page)
    expect(Math.abs(resizedSearchViewport.centerX - targetCenterX)).toBeLessThan(100)
    expect(Math.abs(resizedSearchViewport.centerY - targetCenterY)).toBeLessThan(100)
    expect(await readCheckpoint(page, boardId)).toEqual(checkpointBeforeSearch)
    expect((await getBoard(request, boardId)).sceneRecord.revision).toBe(savedBoard.sceneRecord.revision)
    await page.setViewportSize(originalSize)
    await expect.poll(async () => {
      const viewport = await readBoardRuntimeViewport(page)
      return Math.abs(viewport.viewportWidth - beforeResize.viewportWidth)
    }).toBeLessThan(5)

    await page.reload()
    await waitForEditorReady(page)
    await goBackToBoardHome(page)
    const repeatSearch = await searchFor(page, '死锁')
    await expect(repeatSearch.results.filter({ hasText: title })).toHaveCount(1)
    await repeatSearch.dialog.getByRole('textbox', { name: /搜索全部内容|Search all content/ }).fill('线程同步')
    await expect(repeatSearch.results).toHaveCount(0)
    await expect(repeatSearch.dialog.locator('.palette-empty')).toContainText(/没有找到相关内容|No matching results/)

    const changed = await request.put(`/api/board/${encodeURIComponent(boardId)}/scene`, {
      data: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: (await getBoard(request, boardId)).sceneRecord.revision,
        scene: savedTextScene('Java 线程同步实践', 'body-search-text-updated'),
      },
    })
    expect(changed.status()).toBe(200)
    await repeatSearch.dialog.getByRole('textbox', { name: /搜索全部内容|Search all content/ }).fill('死锁')
    await expect(repeatSearch.dialog.locator('.palette-empty')).toContainText(/没有找到相关内容|No matching results/)
    await repeatSearch.dialog.getByRole('textbox', { name: /搜索全部内容|Search all content/ }).fill('线程同步')
    await expect(repeatSearch.results.filter({ hasText: title })).toContainText('Java 线程同步实践')

    const removed = await request.delete(`/api/board/${encodeURIComponent(boardId)}`)
    expect(removed.status()).toBe(204)
    await repeatSearch.dialog.getByRole('textbox', { name: /搜索全部内容|Search all content/ }).fill(title)
    await expect(repeatSearch.dialog.locator('.palette-empty')).toContainText(/没有找到相关内容|No matching results/)
  } finally {
    if (boardId) await deleteBoardIfExists(request, boardId)
  }
})

test('Board body search reveals a distant element without saving navigation and keeps same-board search live', async ({ page, request }) => {
  const title = `B9 E2E distant search ${Date.now()}`
  let boardId = ''

  try {
    await page.goto('/board')
    boardId = await createBoardThroughUi(page)
    const renamed = await request.patch(`/api/board/${encodeURIComponent(boardId)}`, { data: { title } })
    expect(renamed.status()).toBe(200)

    const beforeSeed = await getBoard(request, boardId)
    const seeded = await request.put(`/api/board/${encodeURIComponent(boardId)}/scene`, {
      data: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: beforeSeed.sceneRecord.revision,
        scene: await distantTextScene(page),
      },
    })
    expect(seeded.status()).toBe(200)
    await page.reload()
    await waitForEditorReady(page)
    await waitForBoardSaved(page)

    const initialBoard = await getBoard(request, boardId)
    const checkpointBeforeSearch = await readCheckpoint(page, boardId)
    const initialElements = (initialBoard.sceneRecord.scene.engineData as { elements: Array<Record<string, unknown>> }).elements
    const alpha = initialElements.find((element) => element.text === 'Alpha target in far north east')
    const beta = initialElements.find((element) => element.text === 'Beta target in far south west')
    expect(alpha).toMatchObject({ x: 16000, y: -12000 })
    expect(beta).toMatchObject({ x: -18000, y: 14000 })
    const betaElementId = beta?.id
    expect(typeof betaElementId).toBe('string')
    const viewportSize = page.viewportSize()
    expect(viewportSize).not.toBeNull()
    expect(Math.abs(Number(beta?.x))).toBeGreaterThan((viewportSize?.width ?? 0) * 4)
    expect(Math.abs(Number(beta?.y))).toBeGreaterThan((viewportSize?.height ?? 0) * 4)
    const initialViewport = initialBoard.sceneRecord.scene.persistentAppState
    expect(initialViewport).toMatchObject({ zoom: 1, scrollX: 0, scrollY: 0 })

    const sceneWrites: string[] = []
    const boardReads: string[] = []
    const onRequest = (request: import('@playwright/test').Request) => {
      if (request.method() === 'PUT' && request.url().includes(`/api/board/${boardId}/scene`)) {
        sceneWrites.push(request.postData() ?? request.url())
      }
      if (request.method() === 'GET' && request.url().includes(`/api/board/${boardId}`)) {
        boardReads.push(request.url())
      }
    }
    page.on('request', onRequest)
    try {
      const titleSearch = await searchForFromOpenBoard(page, title)
      const titleResult = titleSearch.results.filter({ hasText: title })
      await expect(titleResult).toHaveCount(1)
      await titleResult.click()
      await expect(page).toHaveURL(new RegExp(`/board/${boardId}$`))
      await expect(page.locator('[data-board-excalidraw-root]')).not.toHaveAttribute('data-search-reveal-element-id', /.+/)

      const root = page.locator('[data-board-excalidraw-root]')
      const selectionButton = root.getByTestId('toolbar-selection')
      const selectionStateBefore = await selectionButton.getAttribute('aria-pressed')
      await expect(selectionButton).toBeVisible()
      let releaseSceneWrite: (() => void) | null = null
      let finishSceneWrite: (() => void) | null = null
      let sceneWriteFinished: Promise<void> = Promise.resolve()
      const sceneWriteGate = new Promise<void>((resolve) => { releaseSceneWrite = resolve })
      await page.route(`**/api/board/${boardId}/scene`, async (route) => {
        if (route.request().method() === 'PUT') {
          sceneWriteFinished = new Promise<void>((resolve) => { finishSceneWrite = resolve })
          await sceneWriteGate
        }
        try {
          await route.continue()
        } finally {
          finishSceneWrite?.()
          finishSceneWrite = null
        }
      })
      let writesBeforeReveal = 0
      let checkpointBeforeReveal: Awaited<ReturnType<typeof readCheckpoint>> = null
      try {
        await drawRectangle(page)
        await expect.poll(() => sceneWrites.length).toBe(1)
        writesBeforeReveal = sceneWrites.length
        checkpointBeforeReveal = await readCheckpoint(page, boardId)
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

        await page.route('**/api/board/search', async (route) => {
          const response = await route.fetch()
          const payload = await response.json() as { items: Array<Record<string, unknown>> }
          await route.fulfill({
            response,
            json: {
              ...payload,
              items: payload.items.map((item) => item.boardId === boardId && item.match === 'body'
                ? { ...item, revision: initialBoard.sceneRecord.revision - 1 }
                : item),
            },
          })
        })
        try {
          const bodySearch = await searchForFromOpenBoard(page, 'Beta target in far south west')
          const bodyResult = bodySearch.results.filter({ hasText: title })
          await expect(bodyResult).toHaveCount(1)
          await expect(bodyResult).toContainText(/正文|Content/)
          await bodyResult.click()
          await expect(page).toHaveURL(new RegExp(`/board/${boardId}$`))
          await expect(root).toHaveAttribute('data-search-reveal-element-id', betaElementId as string)
        } finally {
          await page.unroute('**/api/board/search')
        }

        await expect.poll(async () => root.getAttribute('data-search-reveal-geometry')).not.toBeNull()
        const geometry = await root.getAttribute('data-search-reveal-geometry')
        const measured = JSON.parse(geometry ?? 'null') as {
          elementId: string
          zoom: number
          target: { left: number; top: number; right: number; bottom: number }
          viewport: { left: number; top: number; right: number; bottom: number }
        }
        expect(measured.elementId).toBe(betaElementId)
        expect(measured.zoom).toBeGreaterThan(0)
        expect(measured.target.left).toBeGreaterThanOrEqual(measured.viewport.left)
        expect(measured.target.top).toBeGreaterThanOrEqual(measured.viewport.top)
        expect(measured.target.right).toBeLessThanOrEqual(measured.viewport.right)
        expect(measured.target.bottom).toBeLessThanOrEqual(measured.viewport.bottom)
        const targetCenterX = (measured.target.left + measured.target.right) / 2
        const targetCenterY = (measured.target.top + measured.target.bottom) / 2
        const viewportCenterX = (measured.viewport.left + measured.viewport.right) / 2
        const viewportCenterY = (measured.viewport.top + measured.viewport.bottom) / 2
        expect(Math.abs(targetCenterX - viewportCenterX)).toBeLessThan((measured.viewport.right - measured.viewport.left) * 0.2)
        expect(Math.abs(targetCenterY - viewportCenterY)).toBeLessThan((measured.viewport.bottom - measured.viewport.top) * 0.2)
        await expect(selectionButton).toHaveAttribute('aria-pressed', selectionStateBefore ?? '')
        await expect(root.locator('textarea[data-type="wysiwyg"]')).toHaveCount(0)

        const betaGeometry = await root.getAttribute('data-search-reveal-geometry')
        const nextBodySearch = await searchForFromOpenBoard(page, 'Alpha target in far north east')
        const nextBodyResult = nextBodySearch.results.filter({ hasText: title })
        await expect(nextBodyResult).toHaveCount(1)
        await nextBodyResult.click()
        await expect(root).toHaveAttribute('data-search-reveal-element-id', alpha?.id as string)
        await expect.poll(async () => root.getAttribute('data-search-reveal-geometry')).not.toBeNull()
        await expect.poll(async () => root.getAttribute('data-search-reveal-geometry')).not.toBe(betaGeometry)
        const alphaGeometry = JSON.parse((await root.getAttribute('data-search-reveal-geometry')) ?? 'null') as {
          elementId: string
          target: { left: number; top: number; right: number; bottom: number }
          viewport: { left: number; top: number; right: number; bottom: number }
        }
        expect(alphaGeometry.elementId).toBe(alpha?.id)
        expect(alphaGeometry.target.left).toBeGreaterThanOrEqual(alphaGeometry.viewport.left)
        expect(alphaGeometry.target.top).toBeGreaterThanOrEqual(alphaGeometry.viewport.top)
        expect(alphaGeometry.target.right).toBeLessThanOrEqual(alphaGeometry.viewport.right)
        expect(alphaGeometry.target.bottom).toBeLessThanOrEqual(alphaGeometry.viewport.bottom)

        await page.waitForTimeout(350)
        expect(sceneWrites, `Unexpected scene writes after search: ${sceneWrites.join('\n')}`).toHaveLength(writesBeforeReveal)
        expect(boardReads).toEqual([])
        const afterReveal = await getBoard(request, boardId)
        expect(afterReveal.sceneRecord.revision).toBe(initialBoard.sceneRecord.revision)
        expect(afterReveal.sceneRecord.scene).toEqual(initialBoard.sceneRecord.scene)
        expect(await readCheckpoint(page, boardId)).toEqual(checkpointBeforeReveal)

        releaseSceneWrite?.()
        releaseSceneWrite = null
        await waitForBoardSaved(page)
        await page.unroute(`**/api/board/${boardId}/scene`)
        const savedDraft = await getBoard(request, boardId)
        expect(savedDraft.sceneRecord.revision).toBe(initialBoard.sceneRecord.revision + 1)
        expect((savedDraft.sceneRecord.scene.engineData as { elements: Array<Record<string, unknown>> }).elements)
          .toEqual(expect.arrayContaining([expect.objectContaining({ type: 'rectangle' })]))

        await drawRectangle(page)
        await waitForBoardSaved(page)
        const afterEdit = await getBoard(request, boardId)
        expect(afterEdit.sceneRecord.revision).toBe(initialBoard.sceneRecord.revision + 2)
        expect((afterEdit.sceneRecord.scene.engineData as { elements: Array<Record<string, unknown>> }).elements)
          .toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'rectangle' }),
            expect.objectContaining({ type: 'rectangle' }),
          ]))
        const savedViewport = afterEdit.sceneRecord.scene.persistentAppState
        expect(savedViewport.zoom ?? 1).toBe(initialViewport.zoom)
        expect(savedViewport.scrollX ?? 0).toBe(initialViewport.scrollX)
        expect(savedViewport.scrollY ?? 0).toBe(initialViewport.scrollY)

        // A deliberate fit after the search must replace the protected reference.
        await page.keyboard.press('Shift+Digit1')
        await expect.poll(async () => (await getBoard(request, boardId)).sceneRecord.revision)
          .toBe(afterEdit.sceneRecord.revision + 1)
        const fittedViewport = await readBoardRuntimeViewport(page)
        const fittedBoard = await getBoard(request, boardId)
        expect(fittedBoard.sceneRecord.scene.persistentAppState.viewport).toEqual(fittedViewport)
        expect(fittedViewport.zoom).toBeLessThan(1)
      } finally {
        releaseSceneWrite?.()
        await sceneWriteFinished
        await page.unroute(`**/api/board/${boardId}/scene`)
      }
    } finally {
      page.off('request', onRequest)
    }
  } finally {
    if (boardId) await deleteBoardIfExists(request, boardId)
  }
})
