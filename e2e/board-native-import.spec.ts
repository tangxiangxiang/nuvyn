import { expect, test } from './fixtures/auth'
import {
  clearBoardRecovery,
  deleteBoardIfExists,
  drawRectangle,
  getBoard,
  listBoards,
  openEditorMenuItem,
  waitForBoardSaved,
  waitForEditorReady,
  waitForLocalRevision,
  waitForServerRevision,
} from './helpers/board'

const IMAGE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

test.setTimeout(60_000)

async function createExternalNativeFile(page: import('@playwright/test').Page): Promise<string> {
  return await page.evaluate(async (pngBase64) => {
    const excalidraw = await import('/node_modules/.vite/deps/@excalidraw_excalidraw.js')
    const elements = excalidraw.convertToExcalidrawElements([
      {
        type: 'rectangle',
        id: 'external-rectangle',
        x: 40,
        y: 40,
        width: 220,
        height: 120,
        label: { text: 'Externally created bound label', fontSize: 20 },
      },
      {
        type: 'arrow',
        id: 'external-arrow',
        x: 0,
        y: 220,
        points: [[0, 0], [100, 0]],
        end: { type: 'rectangle', id: 'external-rectangle' },
      },
      {
        type: 'text',
        id: 'external-text',
        x: 300,
        y: 40,
        text: 'External Excalidraw import',
      },
      { type: 'image', x: 300, y: 150, width: 24, height: 24, fileId: 'shared-external-image' },
      { type: 'image', x: 340, y: 150, width: 24, height: 24, fileId: 'shared-external-image' },
      {
        type: 'frame',
        name: 'External frame',
        children: ['external-rectangle', 'external-text'],
      },
    ])
    const rectangle = elements.find((element) => element.type === 'rectangle')!
    const freeText = elements.find((element) => element.type === 'text' && element.text === 'External Excalidraw import')!
    rectangle.groupIds = ['external-group']
    freeText.groupIds = ['external-group']
    const files = {
      'shared-external-image': {
        id: 'shared-external-image',
        mimeType: 'image/png',
        created: Date.now(),
        lastRetrieved: Date.now(),
        dataURL: `data:image/png;base64,${pngBase64}`,
      },
    }
    return excalidraw.serializeAsJSON(
      elements,
      { viewBackgroundColor: '#f4f4f4', gridSize: null },
      files,
      'local',
    )
  }, IMAGE_PNG.toString('base64'))
}

test('imports an independent native scene with images, edits it, reloads, and exports it again', async ({ page, request }) => {
  let boardId = ''
  let roundTripBoardId = ''
  try {
    await page.goto('/board')
    const nativeJson = await createExternalNativeFile(page)
    const beforeIds = new Set((await listBoards(request)).map((board) => board.id))
    const chooser = page.getByTestId('board-import-input')
    await page.getByRole('button', { name: /导入白板|Import Board/ }).click()
    await chooser.setInputFiles({
      name: '独立原生文件.excalidraw',
      mimeType: 'application/vnd.excalidraw+json',
      buffer: Buffer.from(nativeJson),
    })

    await expect(page).toHaveURL(/\/board\/[^/]+$/)
    boardId = new URL(page.url()).pathname.split('/').at(-1) ?? ''
    expect(boardId).not.toBe('')
    expect(beforeIds.has(boardId)).toBe(false)
    await waitForEditorReady(page)

    const imported = await getBoard(request, boardId)
    expect(imported.metadata.title).toBe('独立原生文件')
    expect(imported.sceneRecord.revision).toBe(0)
    const engineData = imported.sceneRecord.scene.engineData as {
      elements: Array<Record<string, any>>
      fileMap: Record<string, string>
    }
    const rectangle = engineData.elements.find((element) => element.type === 'rectangle')!
    const boundLabel = engineData.elements.find((element) => element.type === 'text' && element.containerId === rectangle.id)
    const freeText = engineData.elements.find((element) => element.type === 'text' && element.text === 'External Excalidraw import')
    const arrow = engineData.elements.find((element) => element.type === 'arrow')
    const frame = engineData.elements.find((element) => element.type === 'frame')
    expect(rectangle.groupIds).toEqual(['external-group'])
    expect(rectangle.boundElements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', id: boundLabel?.id }),
      expect.objectContaining({ type: 'arrow', id: arrow?.id }),
    ]))
    expect(boundLabel).toMatchObject({ originalText: 'Externally created bound label', containerId: rectangle.id })
    expect(freeText).toMatchObject({ groupIds: ['external-group'] })
    expect(arrow).toMatchObject({ endBinding: { elementId: rectangle.id } })
    expect(frame).toMatchObject({ name: 'External frame' })
    expect(rectangle.frameId).toBe(frame?.id)
    const activeImages = engineData.elements.filter((element) => element.type === 'image' && element.isDeleted !== true)
    expect(activeImages).toHaveLength(2)
    expect(activeImages[0]!.fileId).toBe(activeImages[1]!.fileId)
    expect(imported.sceneRecord.scene.assetRefs).toHaveLength(1)
    const imageAssetId = Object.values(engineData.fileMap)[0]!
    const imageResponse = await request.get(`/api/assets/${imageAssetId}`)
    expect(imageResponse.status()).toBe(200)
    expect((await imageResponse.body()).byteLength).toBe(IMAGE_PNG.byteLength)

    const search = await request.post('/api/board/search', { data: { query: 'External Excalidraw import' } })
    expect(search.status()).toBe(200)
    expect((await search.json() as { items: Array<{ boardId: string }> }).items)
      .toEqual(expect.arrayContaining([expect.objectContaining({ boardId })]))

    const previousRevision = imported.sceneRecord.revision
    const localBefore = Number(await page.getByTestId('board-local-revision').getAttribute('data-local-revision'))
    await drawRectangle(page)
    await waitForLocalRevision(page, localBefore + 1)
    await waitForBoardSaved(page)
    const edited = await waitForServerRevision(request, boardId, previousRevision + 1)
    expect(edited.sceneRecord.scene.engineData.elements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'rectangle' }),
      expect.objectContaining({ type: 'text', text: 'External Excalidraw import' }),
    ]))

    await page.reload()
    await waitForEditorReady(page)
    expect((await getBoard(request, boardId)).sceneRecord.scene.assetRefs).toContain(imageAssetId)
    await expect(page.locator('[data-board-excalidraw-root] .excalidraw')).toBeVisible()

    await page.evaluate(() => {
      const target = window as unknown as Record<string, unknown>
      target.showSaveFilePicker = async () => ({
        createWritable: async () => ({
          write: async (blob: Blob) => { target.__importRoundTripExport = await blob.text() },
          close: async () => {},
        }),
      })
    })
    await openEditorMenuItem(page, /导出 Excalidraw|Export Excalidraw/)
    await expect.poll(() => page.evaluate(() => Boolean(
      (window as unknown as Record<string, unknown>).__importRoundTripExport,
    ))).toBe(true)
    const reexport = await page.evaluate(async () => {
      const target = window as unknown as Record<string, unknown>
      const raw = String(target.__importRoundTripExport)
      const excalidraw = await import('/node_modules/.vite/deps/@excalidraw_excalidraw.js')
      const restored = await excalidraw.loadFromBlob(
        new Blob([raw], { type: 'application/vnd.excalidraw+json' }), null, null,
      )
      return {
        nativeRaw: raw,
        raw: JSON.parse(raw) as { type: string; files: Record<string, unknown> },
        elements: restored.elements.map((element: { id: string; type: string }) => ({ id: element.id, type: element.type })),
        fileCount: Object.keys(restored.files).length,
      }
    })
    expect(reexport.raw.type).toBe('excalidraw')
    expect(reexport.elements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'rectangle' }),
      expect.objectContaining({ type: 'text' }),
    ]))
    expect(reexport.fileCount).toBeGreaterThan(0)
    expect(Object.keys(reexport.raw.files)).toHaveLength(1)

    const originalAfterExport = await getBoard(request, boardId)
    await page.goto('/board')
    await page.getByTestId('board-import-input').setInputFiles({
      name: 'Native round trip.excalidraw',
      mimeType: 'application/vnd.excalidraw+json',
      buffer: Buffer.from(reexport.nativeRaw),
    })
    await expect(page).toHaveURL(/\/board\/[^/]+$/)
    roundTripBoardId = new URL(page.url()).pathname.split('/').at(-1) ?? ''
    expect(roundTripBoardId).not.toBe(boardId)
    await waitForEditorReady(page)
    const roundTrip = await getBoard(request, roundTripBoardId)
    const roundTripElements = (roundTrip.sceneRecord.scene.engineData as { elements: Array<Record<string, any>> }).elements
    expect(roundTrip.metadata.title).toBe('Native round trip')
    expect(roundTripElements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'rectangle' }),
      expect.objectContaining({ type: 'text', text: 'External Excalidraw import' }),
    ]))
    expect(roundTrip.sceneRecord.scene.assetRefs).toHaveLength(1)
    expect((await getBoard(request, boardId)).sceneRecord).toEqual(originalAfterExport.sceneRecord)
  } finally {
    for (const id of [boardId, roundTripBoardId]) {
      if (!id) continue
      await clearBoardRecovery(page, id).catch(() => {})
      await deleteBoardIfExists(request, id).catch(() => {})
    }
  }
})

test('imports into the current folder, keeps duplicate titles independent, and treats picker cancellation as a no-op', async ({ page, request }) => {
  let folderId = ''
  const boardIds: string[] = []
  try {
    await page.goto('/board')
    const before = await listBoards(request)
    const cancelledInput = page.getByTestId('board-import-input')
    await cancelledInput.evaluate((input) => input.dispatchEvent(new Event('cancel', { bubbles: true })))
    await expect(page).toHaveURL(/\/board\/?$/)
    await expect(page.locator('.n-message')).toHaveCount(0)
    expect((await listBoards(request)).map((board) => board.id)).toEqual(before.map((board) => board.id))

    await cancelledInput.setInputFiles({
      name: 'damaged.excalidraw',
      mimeType: 'application/vnd.excalidraw+json',
      buffer: Buffer.from('{ damaged json'),
    })
    await expect(page.locator('.n-message').last()).toContainText(/有效的 Excalidraw|valid Excalidraw/)
    expect((await listBoards(request)).map((board) => board.id)).toEqual(before.map((board) => board.id))

    const folderResponse = await request.post('/api/board-folders', { data: { name: `Import ${Date.now()}` } })
    expect(folderResponse.status()).toBe(201)
    folderId = (await folderResponse.json() as { id: string }).id
    await page.goto(`/board/folder/${folderId}`)
    const emptyScene = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      source: 'https://excalidraw.com',
      elements: [],
      appState: { viewBackgroundColor: '#ffffff' },
      files: {},
    })
    await page.getByTestId('board-import-input').setInputFiles({
      name: 'Duplicate name.excalidraw',
      mimeType: 'application/vnd.excalidraw+json',
      buffer: Buffer.from(emptyScene),
    })
    await expect(page).toHaveURL(/\/board\/[^/]+$/)
    const firstId = new URL(page.url()).pathname.split('/').at(-1)!
    boardIds.push(firstId)
    await waitForEditorReady(page)
    const first = await getBoard(request, firstId)
    expect(first.metadata).toMatchObject({ title: 'Duplicate name', folderId })

    await page.goto(`/board/folder/${folderId}`)
    await page.getByTestId('board-import-input').setInputFiles({
      name: 'Duplicate name.excalidraw',
      mimeType: 'application/vnd.excalidraw+json',
      buffer: Buffer.from(emptyScene),
    })
    await expect(page).toHaveURL(/\/board\/[^/]+$/)
    const secondId = new URL(page.url()).pathname.split('/').at(-1)!
    boardIds.push(secondId)
    await waitForEditorReady(page)
    const second = await getBoard(request, secondId)
    expect(second.metadata).toMatchObject({ title: first.metadata.title, folderId })
    expect(secondId).not.toBe(firstId)

    const folders = await request.get('/api/board-folders')
    expect((await folders.json() as Array<{ id: string; boardCount: number }>).find((folder) => folder.id === folderId)?.boardCount).toBe(2)
  } finally {
    for (const boardId of boardIds) {
      await clearBoardRecovery(page, boardId).catch(() => {})
      await deleteBoardIfExists(request, boardId).catch(() => {})
    }
    if (folderId) await request.delete(`/api/board-folders/${folderId}`).catch(() => {})
  }
})
