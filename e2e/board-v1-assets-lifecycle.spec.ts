import { promises as fs } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { expect, test } from './fixtures/auth'
import { CURRENT_BOARD_SCENE_VERSION } from '../shared/boardProtocol'
import {
  attachBrowserDiagnostics,
  boardCard,
  clearBoardRecovery,
  createBoardThroughUi,
  deleteBoardIfExists,
  drawRectangle,
  getBoard,
  goBackToBoardHome,
  insertImageThroughBrowserDrop,
  listPendingAssetIds,
  openEditorMenuItem,
  openGlobalSearchAndBoard,
  renameBoardThroughUi,
  uniqueBoardTitle,
  waitForBoardSaved,
  waitForEditorReady,
  waitForLocalRevision,
  waitForServerRevision,
  waitForThumbnail,
} from './helpers/board'

const SMALL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const SMALL_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#6c63ff" /></svg>')

test.setTimeout(60_000)

test('Board V1 exposes the native Excalidraw preference controls', async ({ page, request }) => {
  let boardId = ''
  try {
    await page.goto('/board')
    boardId = await createBoardThroughUi(page)

    await page.getByTestId('main-menu-trigger').click()
    const preferences = page.getByText(/^(偏好设置|Preferences)$/, { exact: true }).last()
    await expect(preferences).toBeVisible()
    await preferences.click()

    const submenu = page.locator('.excalidraw-main-menu-preferences-submenu')
    await expect(submenu).toBeVisible()
    for (const label of [
      /Select on|选择时/, /Wrap|包含/, /Overlap|重叠/, /Tool lock|工具锁/, /Snap to objects|吸附至对象/,
      /Toggle grid|切换网格显示/, /Zen mode|禅模式/, /View mode|查看模式/, /Shape properties|画布与形状属性/,
      /Arrow binding|箭头绑定/, /Snap to midpoints|吸附到中点/,
    ]) {
      await expect(submenu).toContainText(label)
    }
  } finally {
    if (boardId) {
      await clearBoardRecovery(page, boardId).catch(() => {})
      await deleteBoardIfExists(request, boardId).catch(() => {})
    }
  }
})
test('Board V1 persists a drawn scene across reload and exposes it in Gallery/Search', async ({ page, request }) => {
  const diagnostics = attachBrowserDiagnostics(page)
  let boardId = ''
  try {
    await page.goto('/board')
    await expect(page.getByTestId('board-home')).toBeVisible()
    await expect(page.locator('text=FileTree')).toHaveCount(0)

    boardId = await createBoardThroughUi(page)
    const initial = await getBoard(request, boardId)
    expect(initial.sceneRecord).toMatchObject({
      boardId,
      engine: 'excalidraw',
      sceneVersion: CURRENT_BOARD_SCENE_VERSION,
      revision: 0,
      scene: {
        engineData: { elements: [], fileMap: {} },
        persistentAppState: {},
        assetRefs: [],
      },
    })

    await drawRectangle(page)
    const localRevision = await waitForLocalRevision(page, 1)
    expect(localRevision).toBeGreaterThan(0)
    await waitForBoardSaved(page)
    const saved = await waitForServerRevision(request, boardId, initial.sceneRecord.revision + 1)
    const savedElements = (saved.sceneRecord.scene.engineData as { elements: Array<Record<string, unknown>> }).elements
    expect(savedElements.length).toBeGreaterThan(0)
    expect(savedElements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'rectangle', isDeleted: false }),
    ]))
    const sceneUpdatedAt = saved.metadata.updatedAt

    const thumbnailed = await waitForThumbnail(request, boardId)
    const thumbnailAssetId = thumbnailed.metadata.thumbnailAssetId
    expect(thumbnailAssetId).toEqual(expect.any(String))
    const thumbnailResponse = await request.get(`/api/assets/${thumbnailAssetId}`)
    expect(thumbnailResponse.status()).toBe(200)
    expect(thumbnailResponse.headers()['content-type']).toContain('image/png')
    expect((await thumbnailResponse.body()).byteLength).toBeGreaterThan(0)
    const afterThumbnail = await getBoard(request, boardId)
    expect(afterThumbnail.metadata.updatedAt).toBe(sceneUpdatedAt)

    await page.reload()
    await waitForEditorReady(page)
    await expect(page.getByTestId('board-editor-recovery')).toHaveCount(0)
    await expect(page.getByTestId('board-editor-error')).toHaveCount(0)
    const restored = await getBoard(request, boardId)
    expect(restored.sceneRecord.scene.engineData.elements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'rectangle', isDeleted: false }),
    ]))

    await goBackToBoardHome(page)
    const galleryCard = boardCard(page, boardId)
    const thumbnail = galleryCard.locator('img')
    await expect(thumbnail).toHaveCount(1)
    await expect.poll(async () => await thumbnail.evaluate((image) => image.complete && image.naturalWidth > 0))
      .toBe(true)

    const renamedTitle = uniqueBoardTitle('Lifecycle')
    await renameBoardThroughUi(page, boardId, renamedTitle)
    expect((await getBoard(request, boardId)).metadata.title).toBe(renamedTitle)

    let boardListRequests = 0
    const onBoardListRequest = (requestEvent: import('@playwright/test').Request) => {
      if (requestEvent.method() === 'GET' && new URL(requestEvent.url()).pathname === '/api/board') boardListRequests += 1
    }
    page.on('request', onBoardListRequest)
    await openGlobalSearchAndBoard(page, renamedTitle, boardId)
    page.off('request', onBoardListRequest)
    expect(boardListRequests).toBeLessThanOrEqual(1)
    await expect(page.getByTestId('board-editor-status')).toHaveAttribute('data-status', 'ready')
    expect(diagnostics.pageErrors).toEqual([])
    expect(diagnostics.serverErrors).toEqual([])
  } finally {
    if (boardId) {
      await clearBoardRecovery(page, boardId).catch(() => {})
      await deleteBoardIfExists(request, boardId).catch(() => {})
    }
  }
})
test('Board V1 persists image assets and exports the restored runtime', async ({ page, request }) => {
  const diagnostics = attachBrowserDiagnostics(page)
  let boardId = ''
  try {
    await page.goto('/board')
    boardId = await createBoardThroughUi(page)
    await drawRectangle(page)
    await waitForLocalRevision(page, 1)
    await insertImageThroughBrowserDrop(page, SMALL_PNG)

    await waitForLocalRevision(page, 2)
    await page.waitForTimeout(500)
    expect(await page.locator('.n-message').filter({ hasText: /图片无法保存到本地恢复缓存|local recovery cache/ }).count()).toBe(0)
    await waitForBoardSaved(page)
    const saved = await getBoard(request, boardId)
    const engineData = saved.sceneRecord.scene.engineData as { elements: Array<Record<string, unknown>>; fileMap: Record<string, string> }
    expect(engineData.elements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'rectangle', isDeleted: false }),
    ]))
    const image = engineData.elements.find((element) => element.type === 'image' && element.isDeleted !== true)
    expect(image).toBeTruthy()
    const assetIds = [...new Set(Object.values(engineData.fileMap))]
    expect(assetIds.length).toBeGreaterThan(0)
    expect(saved.sceneRecord.scene.assetRefs).toEqual(assetIds)
    expect(Object.keys(engineData.fileMap)).toContain(image!.fileId)
    for (const assetId of assetIds) {
      const assetResponse = await request.get(`/api/assets/${assetId}`)
      expect(assetResponse.status()).toBe(200)
      expect(assetResponse.headers()['content-type']).toContain('image/')
      expect((await assetResponse.body()).byteLength).toBeGreaterThan(0)
    }
    await expect.poll(() => listPendingAssetIds(page, boardId), { timeout: 15_000 }).toEqual([])

    const assetId = assetIds[0]
    const assetResponsePromise = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/assets/${assetId}`
      && response.request().method() === 'GET'
      && response.status() === 200
    ))
    await page.reload()
    const restoredAssetResponse = await assetResponsePromise
    expect(restoredAssetResponse.status()).toBe(200)
    await waitForEditorReady(page)
    expect((await getBoard(request, boardId)).sceneRecord.scene.assetRefs).toContain(assetId)
    await expect(page.locator('[data-board-excalidraw-root] .excalidraw')).toBeVisible()

    await goBackToBoardHome(page)
    const theme = page.locator('.theme-toggle')
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await theme.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await boardCard(page, boardId).getByRole('button', { name: /打开白板|Open Board/ }).click()
    await waitForEditorReady(page)
    await expect(page.locator('[data-board-excalidraw-root] .excalidraw.theme--dark')).toBeVisible()

    const beforeExport = await getBoard(request, boardId)
    const localRevisionBeforeExport = await page.getByTestId('board-local-revision').getAttribute('data-local-revision')
    const persistenceRequests: string[] = []
    const onPersistenceRequest = (requestEvent: import('@playwright/test').Request) => {
      const pathname = new URL(requestEvent.url()).pathname
      if (requestEvent.method() === 'PUT' && (pathname.endsWith('/scene') || pathname.endsWith('/thumbnail') || pathname.includes('/api/assets/'))) {
        persistenceRequests.push(`${requestEvent.method()} ${pathname}`)
      }
    }
    page.on('request', onPersistenceRequest)

    const pngDownloadPromise = page.waitForEvent('download')
    await openEditorMenuItem(page, /导出 PNG|Export PNG/)
    const pngDownload = await pngDownloadPromise
    expect(pngDownload.suggestedFilename()).toBe('Untitled Board.png')
    const pngPath = await pngDownload.path()
    expect(pngPath).toBeTruthy()
    expect((await readFile(pngPath!)).byteLength).toBeGreaterThan(0)

    const svgDownloadPromise = page.waitForEvent('download')
    await openEditorMenuItem(page, /导出 SVG|Export SVG/)
    const svgDownload = await svgDownloadPromise
    expect(svgDownload.suggestedFilename()).toBe('Untitled Board.svg')
    const svgPath = await svgDownload.path()
    expect(svgPath).toBeTruthy()
    const svg = (await readFile(svgPath!, 'utf8')).trim()
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain('<image')

    await page.evaluate(() => {
      const target = window as unknown as Record<string, unknown>
      target.showSaveFilePicker = async (options: unknown) => {
        target.__nuvynSavePickerOptions = options
        return {
          createWritable: async () => ({
            write: async (blob: Blob) => { target.__nuvynNativeExport = await blob.text() },
            close: async () => {},
          }),
        }
      }
    })
    await openEditorMenuItem(page, /导出 Excalidraw|Export Excalidraw/)
    await expect.poll(() => page.evaluate(() => Boolean(
      (window as unknown as Record<string, unknown>).__nuvynNativeExport,
    ))).toBe(true)
    const nativeOutput = await page.evaluate(() => {
      const target = window as unknown as Record<string, unknown>
      return {
        picker: target.__nuvynSavePickerOptions,
        raw: String(target.__nuvynNativeExport),
        data: JSON.parse(String(target.__nuvynNativeExport)),
      }
    })
    expect(nativeOutput.picker).toMatchObject({
      suggestedName: 'Untitled Board.excalidraw',
      types: [{ accept: { 'application/vnd.excalidraw+json': ['.excalidraw'] } }],
    })
    expect(nativeOutput.data).toMatchObject({
      type: 'excalidraw',
      version: expect.any(Number),
      source: expect.any(String),
      elements: expect.any(Array),
      appState: expect.any(Object),
      files: expect.any(Object),
    })
    expect(nativeOutput.data.elements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'rectangle' }),
    ]))
    const exportedImage = nativeOutput.data.elements.find((element: { type?: string; isDeleted?: boolean }) => (
      element.type === 'image' && element.isDeleted !== true
    ))
    expect(exportedImage).toBeTruthy()
    const exportedFile = nativeOutput.data.files[exportedImage.fileId]
    expect(exportedFile).toMatchObject({
      id: exportedImage.fileId,
      mimeType: 'image/png',
    })
    expect(exportedFile.dataURL).toMatch(/^data:image\/png;base64,/)
    expect(nativeOutput.data).not.toHaveProperty('assetRefs')
    expect(nativeOutput.data).not.toHaveProperty('engineData')

    const restoredNativeFile = await page.evaluate(async (raw) => {
      const excalidraw = await import('/node_modules/.vite/deps/@excalidraw_excalidraw.js')
      const restored = await excalidraw.loadFromBlob(
        new Blob([raw], { type: 'application/vnd.excalidraw+json' }),
        null,
        null,
      )
      return {
        elementIds: restored.elements.map((element: { id: string }) => element.id),
        elementTypes: restored.elements.map((element: { type: string }) => element.type),
        files: Object.fromEntries(Object.entries(restored.files).map(([id, file]) => [id, {
          id: file.id,
          mimeType: file.mimeType,
          dataURL: file.dataURL,
        }])),
      }
    }, nativeOutput.raw)
    expect(restoredNativeFile.elementIds).toContain(exportedImage.id)
    expect(restoredNativeFile.elementTypes).toContain('rectangle')
    expect(restoredNativeFile.files[exportedImage.fileId]).toMatchObject({
      id: exportedImage.fileId,
      mimeType: 'image/png',
      dataURL: expect.stringMatching(/^data:image\/png;base64,/),
    })

    page.off('request', onPersistenceRequest)
    expect(persistenceRequests).toEqual([])
    const afterExport = await getBoard(request, boardId)
    expect(afterExport.sceneRecord.revision).toBe(beforeExport.sceneRecord.revision)
    expect(await page.getByTestId('board-local-revision').getAttribute('data-local-revision')).toBe(localRevisionBeforeExport)
    expect(diagnostics.pageErrors).toEqual([])
    expect(diagnostics.serverErrors).toEqual([])
  } finally {
    if (boardId) {
      await clearBoardRecovery(page, boardId).catch(() => {})
      await deleteBoardIfExists(request, boardId).catch(() => {})
    }
  }
})

test('Board native Excalidraw export supports an empty scene', async ({ page, request }) => {
  let boardId = ''
  const persistenceRequests: string[] = []
  const onPersistenceRequest = (requestEvent: import('@playwright/test').Request) => {
    const pathname = new URL(requestEvent.url()).pathname
    if (requestEvent.method() === 'PUT' && (pathname.endsWith('/scene') || pathname.endsWith('/thumbnail') || pathname.includes('/api/assets/'))) {
      persistenceRequests.push(`${requestEvent.method()} ${pathname}`)
    }
  }
  try {
    await page.goto('/board')
    boardId = await createBoardThroughUi(page)
    const before = await getBoard(request, boardId)
    page.on('request', onPersistenceRequest)
    await page.evaluate(() => {
      const target = window as unknown as Record<string, unknown>
      target.showSaveFilePicker = async () => ({
        createWritable: async () => ({
          write: async (blob: Blob) => { target.__nuvynEmptyNativeExport = await blob.text() },
          close: async () => {},
        }),
      })
    })
    await openEditorMenuItem(page, /导出 Excalidraw|Export Excalidraw/)
    await expect.poll(() => page.evaluate(() => Boolean(
      (window as unknown as Record<string, unknown>).__nuvynEmptyNativeExport,
    ))).toBe(true)
    const loaded = await page.evaluate(async () => {
      const target = window as unknown as Record<string, unknown>
      const modulePath = '/node_modules/.vite/deps/@excalidraw_excalidraw.js'
      const excalidraw = await import(modulePath)
      const file = new Blob([String(target.__nuvynEmptyNativeExport)], {
        type: 'application/vnd.excalidraw+json',
      })
      const restored = await excalidraw.loadFromBlob(file, null, null)
      return {
        elementCount: restored.elements.length,
        fileCount: Object.keys(restored.files).length,
      }
    })

    expect(loaded).toEqual({ elementCount: 0, fileCount: 0 })
    page.off('request', onPersistenceRequest)
    expect(persistenceRequests).toEqual([])
    const after = await getBoard(request, boardId)
    expect(after.sceneRecord.revision).toBe(before.sceneRecord.revision)
  } finally {
    page.off('request', onPersistenceRequest)
    if (boardId) {
      await clearBoardRecovery(page, boardId).catch(() => {})
      await deleteBoardIfExists(request, boardId).catch(() => {})
    }
  }
})
test('Board attachment picker preserves shared Asset identity and imports Vault images through Asset Session', async ({ page, request }) => {
  const sharedAssetId = randomUUID()
  let boardA = ''
  let boardB = ''
  let vaultImagePath = ''

  try {
    const assetUpload = await request.put(`/api/assets/${sharedAssetId}`, {
      headers: { Origin: process.env.NUVYN_PUBLIC_ORIGIN, 'Content-Type': 'image/png' },
      data: SMALL_PNG,
    })
    expect(assetUpload.status(), await assetUpload.text()).toBe(200)
    await request.post('/api/attachments/refresh')

    await page.goto('/board')
    boardA = await createBoardThroughUi(page)
    await openEditorMenuItem(page, /从附件库插入图片|Insert image from attachments/)
    const picker = page.locator('.attachment-picker-modal')
    await expect(picker).toBeVisible()
    await picker.getByPlaceholder(/搜索名称、路径或 ID|Search names, paths, or IDs/).fill(sharedAssetId)
    const sharedOption = picker.getByRole('option').filter({ hasText: sharedAssetId.slice(0, 8) })
    await expect(sharedOption).toHaveCount(1)
    await expect(sharedOption).toContainText(/复用原资源|Reuse existing Asset/)
    await sharedOption.click()
    const firstAssetWrite = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/assets/${sharedAssetId}`
      && response.request().method() === 'PUT'
    ))
    await picker.getByRole('button', { name: /插入图片|Insert image/ }).click()
    expect((await firstAssetWrite).status()).toBe(200)
    await waitForLocalRevision(page, 1)
    await waitForBoardSaved(page)
    const firstSaved = await waitForServerRevision(request, boardA, 1)
    expect(firstSaved.sceneRecord.scene.assetRefs).toContain(sharedAssetId)

    await goBackToBoardHome(page)
    boardB = await createBoardThroughUi(page)
    await openEditorMenuItem(page, /从附件库插入图片|Insert image from attachments/)
    const secondPicker = page.locator('.attachment-picker-modal')
    await expect(secondPicker).toBeVisible()
    await secondPicker.getByPlaceholder(/搜索名称、路径或 ID|Search names, paths, or IDs/).fill(sharedAssetId)
    const secondOption = secondPicker.getByRole('option').filter({ hasText: sharedAssetId.slice(0, 8) })
    await expect(secondOption).toHaveCount(1)
    await expect(secondOption).toContainText(/复用原资源|Reuse existing Asset/)
    await secondOption.click()
    const secondAssetWrite = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/assets/${sharedAssetId}`
      && response.request().method() === 'PUT'
    ))
    await secondPicker.getByRole('button', { name: /插入图片|Insert image/ }).click()
    expect((await secondAssetWrite).status()).toBe(200)
    await waitForLocalRevision(page, 1)
    await waitForBoardSaved(page)
    const secondSaved = await waitForServerRevision(request, boardB, 1)
    expect(secondSaved.sceneRecord.scene.assetRefs).toContain(sharedAssetId)

    const vaultUpload = await request.post('/api/note/images', {
      headers: { Origin: process.env.NUVYN_PUBLIC_ORIGIN },
      multipart: { image: { name: 'vault-source.png', mimeType: 'image/png', buffer: SMALL_PNG } },
    })
    expect(vaultUpload.status(), await vaultUpload.text()).toBe(201)
    vaultImagePath = (await vaultUpload.json() as { path: string }).path
    await request.post('/api/attachments/refresh')

    await openEditorMenuItem(page, /从附件库插入图片|Insert image from attachments/)
    const vaultPicker = page.locator('.attachment-picker-modal')
    await expect(vaultPicker).toBeVisible()
    await vaultPicker.getByPlaceholder(/搜索名称、路径或 ID|Search names, paths, or IDs/).fill(vaultImagePath.split('/').at(-1)!)
    const vaultOption = vaultPicker.getByRole('option').filter({ hasText: vaultImagePath.split('/').at(-1)! })
    await expect(vaultOption).toHaveCount(1)
    await expect(vaultOption).toContainText(/导入副本|Import a copy/)
    await vaultOption.click()
    await vaultPicker.getByRole('button', { name: /插入图片|Insert image/ }).click()
    await waitForLocalRevision(page, 2)
    await waitForBoardSaved(page)
    const withVaultImport = await waitForServerRevision(request, boardB, secondSaved.sceneRecord.revision + 1)
    const importedAssetIds = withVaultImport.sceneRecord.scene.assetRefs
    expect(importedAssetIds).toContain(sharedAssetId)
    expect(importedAssetIds).toHaveLength(2)
    const importedAssetId = importedAssetIds.find((assetId) => assetId !== sharedAssetId)
    expect(importedAssetId).toBeTruthy()
    const importedAsset = await request.get(`/api/assets/${importedAssetId}`)
    expect(importedAsset.status()).toBe(200)
    expect(await importedAsset.body()).toEqual(SMALL_PNG)

    await deleteBoardIfExists(request, boardA)
    boardA = ''
    const survivingAsset = await request.get(`/api/assets/${sharedAssetId}`)
    expect(survivingAsset.status()).toBe(200)
    expect((await getBoard(request, boardB)).sceneRecord.scene.assetRefs).toContain(sharedAssetId)
  } finally {
    if (boardA) {
      await clearBoardRecovery(page, boardA).catch(() => {})
      await deleteBoardIfExists(request, boardA).catch(() => {})
    }
    if (boardB) {
      await clearBoardRecovery(page, boardB).catch(() => {})
      await deleteBoardIfExists(request, boardB).catch(() => {})
    }
    if (vaultImagePath) {
      const root = process.env.NUVYN_DRAFT_E2E_VAULT
      if (root) {
        await fs.rm(path.join(root, ...vaultImagePath.split('/')), { force: true }).catch(() => {})
        await request.post('/api/attachments/refresh').catch(() => {})
      }
    }
    await request.delete(`/api/assets/${sharedAssetId}/unreferenced`).catch(() => {})
  }
})
test('Board V1 persists and reloads an SVG asset without rasterizing it', async ({ page, request }) => {
  const diagnostics = attachBrowserDiagnostics(page)
  let boardId = ''
  try {
    await page.goto('/board')
    boardId = await createBoardThroughUi(page)
    await insertImageThroughBrowserDrop(page, SMALL_SVG, 'image/svg+xml', 'board-b9.svg')

    await waitForLocalRevision(page, 1)
    const saved = await waitForServerRevision(request, boardId, 1)
    await waitForBoardSaved(page)
    const engineData = saved.sceneRecord.scene.engineData as { elements: Array<Record<string, unknown>>; fileMap: Record<string, string> }
    const image = engineData.elements.find((element) => element.type === 'image' && element.isDeleted !== true)
    expect(image).toBeTruthy()
    const assetIds = [...new Set(Object.values(engineData.fileMap))]
    expect(assetIds).toHaveLength(1)
    expect(saved.sceneRecord.scene.assetRefs).toEqual(assetIds)

    const assetResponse = await request.get(`/api/assets/${assetIds[0]}`)
    expect(assetResponse.status()).toBe(200)
    expect(assetResponse.headers()['content-type']).toBe('image/svg+xml')
    const storedSvg = (await assetResponse.body()).toString('utf8')
    expect(storedSvg).toContain('<svg')
    expect(storedSvg).toContain('<rect')
    expect(storedSvg).not.toContain('\x89PNG')

    const assetResponsePromise = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/assets/${assetIds[0]}`
      && response.request().method() === 'GET'
      && response.status() === 200
    ))
    await page.reload()
    await assetResponsePromise
    await waitForEditorReady(page)
    await expect(page.locator('[data-board-excalidraw-root] .excalidraw')).toBeVisible()

    const svgDownloadPromise = page.waitForEvent('download')
    await openEditorMenuItem(page, /导出 SVG|Export SVG/)
    const svgDownload = await svgDownloadPromise
    const svgPath = await svgDownload.path()
    expect(svgPath).toBeTruthy()
    const exportedSvg = (await readFile(svgPath!, 'utf8')).trim()
    expect(exportedSvg.startsWith('<svg')).toBe(true)
    expect(exportedSvg).toContain('<image')
    expect(diagnostics.pageErrors).toEqual([])
    expect(diagnostics.serverErrors).toEqual([])
  } finally {
    if (boardId) {
      await clearBoardRecovery(page, boardId).catch(() => {})
      await deleteBoardIfExists(request, boardId).catch(() => {})
    }
  }
})
test('Board V1 material insertion owns an independent SVG Asset lifecycle', async ({ page, request }) => {
  const diagnostics = attachBrowserDiagnostics(page)
  let boardId = ''
  let materialId = ''
  try {
    await page.goto('/board')
    boardId = await createBoardThroughUi(page)

    await openEditorMenuItem(page, /我的素材|My materials/)
    const panel = page.getByTestId('board-material-panel')
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: /添加素材|Add material/ }).click()

    const modal = page.getByRole('dialog', { name: /添加 SVG 素材|Add SVG material/ })
    await expect(modal).toBeVisible()
    await modal.locator('input[type="file"]').setInputFiles({
      name: 'mysql.svg',
      mimeType: 'image/svg+xml',
      buffer: SMALL_SVG,
    })
    const materialName = `MySQL ${Date.now()}`
    await modal.locator('input[type="text"]').fill(materialName)
    await modal.getByRole('button', { name: /上传素材|Upload material/ }).click()
    await expect(modal).toBeHidden()

    const materialCard = panel.locator('.board-material-card').filter({ hasText: materialName })
    await expect(materialCard).toBeVisible()
    await materialCard.locator('.board-material-card-open').click()
    await expect(panel).toBeHidden()

    await waitForLocalRevision(page, 1)
    await waitForBoardSaved(page)
    const saved = await waitForServerRevision(request, boardId, 1)
    const engineData = saved.sceneRecord.scene.engineData as { elements: Array<Record<string, unknown>>; fileMap: Record<string, string> }
    const image = engineData.elements.find((element) => element.type === 'image' && element.isDeleted !== true)
    expect(image).toBeTruthy()
    const assetId = image?.fileId && typeof image.fileId === 'string' ? engineData.fileMap[image.fileId] : undefined
    expect(assetId).toBeTruthy()
    if (!assetId) throw new Error('Material insertion did not persist a Board Asset reference')
    expect(saved.sceneRecord.scene.assetRefs).toContain(assetId)

    const materialsResponse = await request.get('/api/board-materials')
    expect(materialsResponse.status()).toBe(200)
    const materials = await materialsResponse.json() as Array<{ id: string; name: string }>
    materialId = materials.find((material) => material.name === materialName)?.id ?? ''
    expect(materialId).toMatch(/^[0-9a-f-]{36}$/)

    const persistedSceneJson = JSON.stringify(saved.sceneRecord.scene)
    expect(persistedSceneJson).not.toContain(materialId)
    expect(persistedSceneJson).not.toMatch(/materialId|boardMaterialId|sourceMaterialId/)

    const assetResponse = await request.get(`/api/assets/${assetId}`)
    expect(assetResponse.status()).toBe(200)
    expect(assetResponse.headers()['content-type']).toBe('image/svg+xml')
    const storedSvg = (await assetResponse.body()).toString('utf8')
    expect(storedSvg).toContain('<svg')
    expect(storedSvg).toContain('<rect')
    expect(storedSvg).not.toContain('\x89PNG')

    const archive = await request.post(`/api/board-materials/${encodeURIComponent(materialId)}/archive`)
    expect(archive.status()).toBe(200)
    const deleted = await request.delete(`/api/board-materials/${encodeURIComponent(materialId)}`)
    expect(deleted.status()).toBe(204)

    const assetResponsePromise = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/assets/${assetId}`
      && response.request().method() === 'GET'
      && response.status() === 200
    ))
    await page.reload()
    await assetResponsePromise
    await waitForEditorReady(page)
    const restored = await getBoard(request, boardId)
    expect(restored.sceneRecord.scene.engineData.elements)
      .toEqual(expect.arrayContaining([expect.objectContaining({ type: 'image', fileId: image?.fileId })]))
    expect(restored.sceneRecord.scene.assetRefs).toContain(assetId)
    expect((await request.get(`/api/assets/${assetId}`)).headers()['content-type']).toBe('image/svg+xml')
    expect(diagnostics.pageErrors).toEqual([])
    expect(diagnostics.serverErrors).toEqual([])
  } finally {
    if (materialId) {
      await request.post(`/api/board-materials/${encodeURIComponent(materialId)}/archive`).catch(() => {})
      await request.delete(`/api/board-materials/${encodeURIComponent(materialId)}`).catch(() => {})
    }
    if (boardId) {
      await clearBoardRecovery(page, boardId).catch(() => {})
      await deleteBoardIfExists(request, boardId).catch(() => {})
    }
  }
})
