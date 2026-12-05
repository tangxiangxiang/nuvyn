import { expect, test } from './fixtures/auth'
import {
  createBoardThroughUi,
  deleteBoardIfExists,
  drawRectangle,
  getBoard,
  goBackToBoardHome,
  readCheckpoint,
  uniqueBoardTitle,
  waitForBoardSaved,
  waitForEditorReady,
} from './helpers/board'
import { CURRENT_BOARD_SCENE_VERSION } from '../shared/boardProtocol'

interface RuntimeViewport {
  centerX: number
  centerY: number
  zoom: number
  viewportWidth: number
  viewportHeight: number
}

async function readRuntimeViewport(page: import('@playwright/test').Page): Promise<RuntimeViewport> {
  let viewport: RuntimeViewport | null = null
  await expect.poll(async () => {
    const value = await page.locator('[data-board-excalidraw-root]').getAttribute('data-board-viewport')
    if (!value) return null
    try {
      viewport = JSON.parse(value) as RuntimeViewport
      return viewport
    } catch {
      return null
    }
  }).not.toBeNull()
  if (!viewport) throw new Error('Board runtime viewport was not reported')
  return viewport
}

const viewports = [
  { label: 'large desktop', width: 1920, height: 1080 },
  { label: 'desktop', width: 1440, height: 900 },
  { label: 'MacBook', width: 1280, height: 800 },
  { label: 'tablet', width: 1024, height: 768 },
  { label: 'mobile portrait', width: 430, height: 932 },
  { label: 'small mobile', width: 390, height: 844 },
  { label: 'mobile landscape', width: 844, height: 390 },
]

test('Board restores the same scene-space viewport across device sizes without persisting adaptation', async ({ page, request }) => {
  const title = uniqueBoardTitle('responsive viewport')
  let boardId = ''

  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/board')
    boardId = await createBoardThroughUi(page)
    await waitForBoardSaved(page)
    const blankBoard = await getBoard(request, boardId)
    const initialViewport = await readRuntimeViewport(page)

    const elements = await page.evaluate(async () => {
      const excalidraw = await import('/node_modules/.vite/deps/@excalidraw_excalidraw.js')
      return excalidraw.convertToExcalidrawElements([
        { type: 'rectangle', id: 'responsive-focus-region', x: 15500, y: -12300, width: 1000, height: 600 },
        { type: 'ellipse', id: 'responsive-distant-region', x: -30000, y: 25000, width: 500, height: 400 },
      ])
    })

    await goBackToBoardHome(page)
    const seededResponse = await request.put(`/api/board/${encodeURIComponent(boardId)}/scene`, {
      data: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: blankBoard.sceneRecord.revision,
        scene: {
          engineData: { elements, fileMap: {} },
          persistentAppState: {
            viewport: {
              centerX: 16000,
              centerY: -12000,
              zoom: 1,
              viewportWidth: initialViewport.viewportWidth,
              viewportHeight: initialViewport.viewportHeight,
            },
          },
          assetRefs: [],
        },
      },
    })
    expect(seededResponse.status()).toBe(200)
    const seededBoard = await getBoard(request, boardId)
    const savedScene = seededBoard.sceneRecord.scene
    const savedViewport = savedScene.persistentAppState.viewport
    expect(savedViewport).toMatchObject({ centerX: 16000, centerY: -12000, zoom: 1 })

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/board/${encodeURIComponent(boardId)}`)
    await waitForEditorReady(page)
    await waitForBoardSaved(page)
    const desktopReference = await readRuntimeViewport(page)
    expect(Math.abs(desktopReference.centerX - 16000)).toBeLessThan(10)
    expect(Math.abs(desktopReference.centerY + 12000)).toBeLessThan(10)
    expect(Math.abs(desktopReference.zoom - savedViewport!.zoom)).toBeLessThan(0.025)

    const dynamicCheckpointBaseline = await readCheckpoint(page, boardId)
    const dynamicBoardBaseline = await getBoard(request, boardId)
    expect(dynamicBoardBaseline.sceneRecord.revision).toBe(seededBoard.sceneRecord.revision)
    expect(dynamicBoardBaseline.sceneRecord.scene).toEqual(savedScene)
    expect(dynamicBoardBaseline.metadata.thumbnailAssetId).toBe(seededBoard.metadata.thumbnailAssetId)

    await page.setViewportSize({ width: 430, height: 932 })
    await expect.poll(async () => {
      const current = await readRuntimeViewport(page)
      return Math.hypot(current.viewportWidth - desktopReference.viewportWidth, current.viewportHeight - desktopReference.viewportHeight)
    }).toBeGreaterThan(5)
    await expect.poll(async () => Math.abs((await readRuntimeViewport(page)).zoom - desktopReference.zoom))
      .toBeGreaterThan(0.025)

    await page.setViewportSize({ width: 1440, height: 900 })
    await expect.poll(async () => {
      const current = await readRuntimeViewport(page)
      return Math.hypot(current.viewportWidth - desktopReference.viewportWidth, current.viewportHeight - desktopReference.viewportHeight)
    }).toBeLessThan(2)
    const restoredDesktop = await readRuntimeViewport(page)
    expect(Math.abs(restoredDesktop.centerX - desktopReference.centerX), JSON.stringify({ desktopReference, restoredDesktop }))
      .toBeLessThan(10)
    expect(Math.abs(restoredDesktop.centerY - desktopReference.centerY), JSON.stringify({ desktopReference, restoredDesktop }))
      .toBeLessThan(10)
    expect(Math.abs(restoredDesktop.zoom - desktopReference.zoom), JSON.stringify({ desktopReference, restoredDesktop }))
      .toBeLessThan(0.025)

    let checkpointBaseline: Awaited<ReturnType<typeof readCheckpoint>> | undefined
    for (const size of viewports) {
      await page.setViewportSize({ width: size.width, height: size.height })
      await page.goto(`/board/${encodeURIComponent(boardId)}`)
      await waitForEditorReady(page)
      await waitForBoardSaved(page)

      await expect.poll(async () => {
        const current = await readRuntimeViewport(page)
        return Math.hypot(current.centerX - 16000, current.centerY + 12000)
      }, { message: `${size.label}: viewport should settle on the saved scene center` }).toBeLessThan(10)
      const current = await readRuntimeViewport(page)
      const expectedScale = Math.min(
        current.viewportWidth / savedViewport!.viewportWidth,
        current.viewportHeight / savedViewport!.viewportHeight,
      )
      const expectedZoom = Math.max(0.1, Math.min(30, savedViewport!.zoom * expectedScale))
      expect(Math.abs(current.centerX - 16000), `${size.label}: scene center X ${JSON.stringify(current)}`).toBeLessThan(10)
      expect(Math.abs(current.centerY + 12000), `${size.label}: scene center Y ${JSON.stringify(current)}`).toBeLessThan(10)
      expect(Math.abs(current.zoom - expectedZoom), `${size.label}: responsive zoom`).toBeLessThan(Math.max(0.025, expectedZoom * 0.04))

      const visible = {
        left: current.centerX - current.viewportWidth / current.zoom / 2,
        right: current.centerX + current.viewportWidth / current.zoom / 2,
        top: current.centerY - current.viewportHeight / current.zoom / 2,
        bottom: current.centerY + current.viewportHeight / current.zoom / 2,
      }
      const focus = { left: 15500, right: 16500, top: -12300, bottom: -11700 }
      expect(Math.min(visible.right, focus.right) - Math.max(visible.left, focus.left), `${size.label}: focus region visible`).toBeGreaterThan(950)
      expect(Math.min(visible.bottom, focus.bottom) - Math.max(visible.top, focus.top), `${size.label}: focus region visible`).toBeGreaterThan(550)

      const checkpoint = await readCheckpoint(page, boardId)
      if (checkpointBaseline === undefined) checkpointBaseline = checkpoint
      else expect(checkpoint, `${size.label}: checkpoint unchanged`).toEqual(checkpointBaseline)

      const latest = await getBoard(request, boardId)
      expect(latest.sceneRecord.revision, `${size.label}: no programmatic save`).toBe(seededBoard.sceneRecord.revision)
      expect(latest.sceneRecord.scene.persistentAppState.viewport, `${size.label}: reference viewport unchanged`).toEqual(savedViewport)
      expect(latest.sceneRecord.scene.engineData, `${size.label}: elements unchanged`).toEqual(savedScene.engineData)
      expect(latest.metadata.thumbnailAssetId, `${size.label}: thumbnail unchanged`).toBe(seededBoard.metadata.thumbnailAssetId)
    }

    let liveViewport = await readRuntimeViewport(page)
    for (const size of [
      { width: 430, height: 932 },
      { width: 844, height: 390 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(size)
      await expect.poll(async () => {
        const current = await readRuntimeViewport(page)
        return Math.hypot(current.viewportWidth - liveViewport.viewportWidth, current.viewportHeight - liveViewport.viewportHeight)
      }).toBeGreaterThan(5)
      await expect.poll(async () => {
        const current = await readRuntimeViewport(page)
        return Math.hypot(current.centerX - 16000, current.centerY + 12000)
      }).toBeLessThan(10)
      liveViewport = await readRuntimeViewport(page)
      const expectedZoom = Math.max(0.1, Math.min(30, Math.min(
        liveViewport.viewportWidth / savedViewport!.viewportWidth,
        liveViewport.viewportHeight / savedViewport!.viewportHeight,
      )))
      expect(Math.abs(liveViewport.zoom - expectedZoom)).toBeLessThan(Math.max(0.025, expectedZoom * 0.04))
    }

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/board/${encodeURIComponent(boardId)}`)
    await waitForEditorReady(page)
    await expect.poll(async () => {
      const viewport = await readRuntimeViewport(page)
      return Math.hypot(viewport.centerX - 16000, viewport.centerY + 12000)
    }).toBeLessThan(10)
    const returned = await readRuntimeViewport(page)
    expect(Math.abs(returned.centerX - 16000)).toBeLessThan(10)
    expect(Math.abs(returned.centerY + 12000)).toBeLessThan(10)
    expect(Math.abs(returned.zoom - savedViewport!.zoom)).toBeLessThan(0.025)

    await page.waitForTimeout(900)
    const finalBoard = await getBoard(request, boardId)
    expect(finalBoard.sceneRecord.revision).toBe(dynamicBoardBaseline.sceneRecord.revision)
    expect(finalBoard.sceneRecord.scene).toEqual(dynamicBoardBaseline.sceneRecord.scene)
    expect(finalBoard.metadata.thumbnailAssetId).toBe(dynamicBoardBaseline.metadata.thumbnailAssetId)
    expect(await readCheckpoint(page, boardId)).toEqual(dynamicCheckpointBaseline)

    const root = page.locator('[data-board-excalidraw-root]')
    await root.getByRole('button', { name: /Hand \(panning tool\)/ }).click()
    const beforePan = await readRuntimeViewport(page)
    const canvas = root.locator('canvas.excalidraw__canvas.interactive')
    const canvasBox = await canvas.boundingBox()
    if (!canvasBox) throw new Error('Excalidraw canvas has no layout box for the pan gesture')
    await page.mouse.move(canvasBox.x + 280, canvasBox.y + 220)
    await page.mouse.down()
    await page.mouse.move(canvasBox.x + 350, canvasBox.y + 270, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => {
      const viewport = await readRuntimeViewport(page)
      return Math.hypot(viewport.centerX - beforePan.centerX, viewport.centerY - beforePan.centerY)
    }).toBeGreaterThan(10)
    await expect.poll(async () => (await getBoard(request, boardId)).sceneRecord.revision)
      .toBeGreaterThan(seededBoard.sceneRecord.revision)
    const manuallyPannedBoard = await getBoard(request, boardId)
    expect(manuallyPannedBoard.sceneRecord.revision).toBeGreaterThan(seededBoard.sceneRecord.revision)
    const manuallySavedViewport = manuallyPannedBoard.sceneRecord.scene.persistentAppState.viewport
    expect(manuallySavedViewport).toBeTruthy()
    const afterPan = await readRuntimeViewport(page)
    expect(Math.hypot(manuallySavedViewport!.centerX - beforePan.centerX, manuallySavedViewport!.centerY - beforePan.centerY)).toBeGreaterThan(10)
    expect(Math.hypot(manuallySavedViewport!.centerX - afterPan.centerX, manuallySavedViewport!.centerY - afterPan.centerY), JSON.stringify({ beforePan, afterPan, manuallySavedViewport })).toBeLessThan(10)
  } finally {
    if (boardId) await deleteBoardIfExists(request, boardId)
  }
})

for (const { locale, hasTouch, viewport, scrollBackLabel } of [
  { locale: 'en-US', hasTouch: false, viewport: { width: 1440, height: 900 }, scrollBackLabel: 'Scroll back to content' },
  { locale: 'zh-CN', hasTouch: true, viewport: { width: 1024, height: 768 }, scrollBackLabel: '滚动回到内容' },
]) {
  test.describe(`native viewport controls on ${locale}`, () => {
    test.use({ locale, hasTouch })

    test('Board persists native scroll back to content when immediately leaving the editor', async ({ page, request }) => {
      let boardId = ''
      try {
        await page.setViewportSize(viewport)
        await page.goto('/board')
        boardId = await createBoardThroughUi(page)
        await drawRectangle(page)
        await waitForBoardSaved(page)

        const root = page.locator('[data-board-excalidraw-root]')
        const scrollBack = root.locator('button.scroll-back-to-content')
        await root.locator('button.zoom-in-button').click()
        await page.mouse.move(700, 400)
        await page.mouse.wheel(2400, 1600)
        await expect(scrollBack).toBeVisible()
        const offscreen = await readRuntimeViewport(page)
        await expect.poll(async () => {
          const { scene } = (await getBoard(request, boardId)).sceneRecord
          return scene.persistentAppState.viewport
        }).toEqual(offscreen)

        await goBackToBoardHome(page)
        await page.goto(`/board/${encodeURIComponent(boardId)}`)
        await waitForEditorReady(page)
        await expect(scrollBack).toBeVisible()
        const before = (await getBoard(request, boardId)).sceneRecord

        await expect(scrollBack).toHaveAccessibleName(scrollBackLabel)
        if (hasTouch) await scrollBack.tap()
        else await scrollBack.click()
        await page.keyboard.press('g')
        await page.keyboard.press('b')
        await expect(page).toHaveURL(/\/board$/)

        const after = (await getBoard(request, boardId)).sceneRecord
        const readElements = (engineData: unknown) => {
          const { elements } = engineData as {
            elements: Array<{ x: number; y: number; width: number; height: number; boundElements: unknown }>
          }
          // Excalidraw's restore normalizes an unbound element from null to [].
          return elements.map((element) => ({ ...element, boundElements: element.boundElements ?? [] }))
        }
        expect(readElements(after.scene.engineData)).toEqual(readElements(before.scene.engineData))
        expect(after.revision).toBe(before.revision + 1)
        expect(after.scene.persistentAppState.viewport?.zoom).toBeCloseTo(offscreen.zoom, 5)

        await page.goto(`/board/${encodeURIComponent(boardId)}`)
        await waitForEditorReady(page)
        const restored = await readRuntimeViewport(page)
        const [rectangle] = readElements(after.scene.engineData)
        expect(rectangle).toBeDefined()
        expect(Math.abs(restored.centerX - rectangle.x - rectangle.width / 2) + rectangle.width / 2)
          .toBeLessThan(restored.viewportWidth / restored.zoom / 2)
        expect(Math.abs(restored.centerY - rectangle.y - rectangle.height / 2) + rectangle.height / 2)
          .toBeLessThan(restored.viewportHeight / restored.zoom / 2)
        await expect(scrollBack).toBeHidden()
        await page.reload()
        await waitForEditorReady(page)
        expect(await readRuntimeViewport(page)).toEqual(restored)
        await page.setViewportSize({ width: 900, height: 800 })
        await expect.poll(async () => (await readRuntimeViewport(page)).viewportWidth)
          .not.toBe(restored.viewportWidth)
        const resized = await readRuntimeViewport(page)
        expect(Math.hypot(resized.centerX - restored.centerX, resized.centerY - restored.centerY)).toBeLessThan(10)
        expect((await getBoard(request, boardId)).sceneRecord.revision).toBe(after.revision)
      } finally {
        if (boardId) await deleteBoardIfExists(request, boardId)
      }
    })
  })
}
