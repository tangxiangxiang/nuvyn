import { gotoVaultReady, openDoc } from './helpers/edit-program'
import { openAttachmentSettings } from './helpers/settings'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, test } from './fixtures/auth'
import { CURRENT_BOARD_SCENE_VERSION } from '../shared/boardProtocol'
import { NUVYN_BROWSER_STORAGE_KEYS } from '../src/technicalNamespace'

const PREVIEW_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

test('Attachment Manager lists real sources, filters, refreshes, and preserves the open editor', async ({ page, request }, testInfo) => {
  const runId = randomUUID()
  const notePath = `inbox/attachment-manager-note-${runId}`
  const assetId = randomUUID()
  const thumbnailOnlyAssetId = randomUUID()
  const boardTitle = `Attachment reference board ${runId.slice(0, 8)}`
  const consumerNotePath = `inbox/attachment-reference-consumer-${runId}`
  const sourceNotePath = `inbox/attachment-reference-source-${runId}`
  const materialName = `Attachment Manager Material ${runId.slice(0, 8)}`
  const initialFileName = `attachment-manager-initial-${runId.slice(0, 8)}.txt`
  const refreshedFileName = `attachment-manager-refreshed-${runId.slice(0, 8)}.txt`
  const diagramFileName = `attachment-manager-diagram-${runId.slice(0, 8)}.png`
  const vaultRoot = process.env.NUVYN_DRAFT_E2E_VAULT
  if (!vaultRoot) throw new Error('NUVYN_DRAFT_E2E_VAULT is required for Attachment Manager E2E')
  const initialFilePath = path.join(vaultRoot, 'inbox', initialFileName)
  const refreshedFilePath = path.join(vaultRoot, 'inbox', refreshedFileName)
  const diagramFilePath = path.join(vaultRoot, 'inbox', diagramFileName)
  let materialId: string | null = null
  let boardId: string | null = null
  let boardCreated = false
  let thumbnailOnlyBoardId: string | null = null
  let noteCreated = false
  let consumerNoteCreated = false
  let sourceNoteCreated = false
  let assetCreated = false
  let assetPreviewRequests = 0
  let auditRequests = 0
  const countAssetPreviewRequests = (requestEvent: import('@playwright/test').Request) => {
    if (new URL(requestEvent.url()).pathname === '/api/attachments/audit') auditRequests++
    if (new URL(requestEvent.url()).pathname === `/api/assets/${assetId}/preview`) assetPreviewRequests += 1
  }

  try {
    page.on('request', countAssetPreviewRequests)
    const note = await request.post('/api/posts', { data: { path: notePath, title: 'Attachment manager editor state' } })
    expect(note.status(), await note.text()).toBe(201)
    noteCreated = true
    await fs.writeFile(initialFilePath, 'catalog fixture')
    await fs.writeFile(diagramFilePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))

    const consumer = await request.post('/api/posts', { data: { path: consumerNotePath, title: 'Attachment reference consumer' } })
    expect(consumer.status(), await consumer.text()).toBe(201)
    consumerNoteCreated = true
    const source = await request.post('/api/posts', { data: { path: sourceNotePath, title: 'Attachment reference source' } })
    expect(source.status(), await source.text()).toBe(201)
    sourceNoteCreated = true
    const sourceInitial = await (await request.get(`/api/posts/${sourceNotePath}`)).json() as { raw: string }
    const sourceSave = await request.put(`/api/posts/${sourceNotePath}`, {
      data: {
        baseRaw: sourceInitial.raw,
        raw: `${sourceInitial.raw}\n\n![Diagram](./${diagramFileName})`,
      },
    })
    expect(sourceSave.ok(), await sourceSave.text()).toBe(true)
    const consumerInitial = await (await request.get(`/api/posts/${consumerNotePath}`)).json() as { raw: string }
    const consumerSave = await request.put(`/api/posts/${consumerNotePath}`, {
      data: {
        baseRaw: consumerInitial.raw,
        raw: `${consumerInitial.raw}\n\n<!--@include: ./attachment-reference-source-${runId}.md-->`,
      },
    })
    expect(consumerSave.ok(), await consumerSave.text()).toBe(true)

    const asset = await request.put(`/api/assets/${assetId}`, {
      headers: { 'Content-Type': 'image/png' },
      data: PREVIEW_PNG,
    })
    expect(asset.status(), await asset.text()).toBe(200)
    assetCreated = true

    const boardResponse = await request.post('/api/board', { data: { title: boardTitle } })
    expect(boardResponse.status(), await boardResponse.text()).toBe(201)
    boardId = (await boardResponse.json() as { metadata: { id: string } }).metadata.id
    boardCreated = true
    const scene = await request.put(`/api/board/${boardId}/scene`, {
      data: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 0,
        scene: {
          engineData: {
            elements: [{ id: 'attachment-manager-image', type: 'image', fileId: 'attachment-manager-image-file', isDeleted: false }],
            fileMap: { 'attachment-manager-image-file': assetId },
          },
          persistentAppState: {},
          assetRefs: [assetId],
        },
      },
    })
    expect(scene.status(), await scene.text()).toBe(200)
    const thumbnail = await request.put(`/api/board/${boardId}/thumbnail`, { data: { assetId } })
    expect(thumbnail.status(), await thumbnail.text()).toBe(200)
    const thumbnailOnlyAsset = await request.put(`/api/assets/${thumbnailOnlyAssetId}`, {
      headers: { 'Content-Type': 'image/png' },
      data: PREVIEW_PNG,
    })
    expect(thumbnailOnlyAsset.status(), await thumbnailOnlyAsset.text()).toBe(200)
    const thumbnailOnlyBoard = await request.post('/api/board', { data: { title: `Thumbnail-only ${runId}` } })
    expect(thumbnailOnlyBoard.status(), await thumbnailOnlyBoard.text()).toBe(201)
    thumbnailOnlyBoardId = (await thumbnailOnlyBoard.json() as { metadata: { id: string } }).metadata.id
    const setThumbnail = await request.put(`/api/board/${thumbnailOnlyBoardId}/thumbnail`, { data: { assetId: thumbnailOnlyAssetId } })
    expect(setThumbnail.status(), await setThumbnail.text()).toBe(200)
    const thumbnailRead = await request.get(`/api/assets/${thumbnailOnlyAssetId}/preview`)
    expect(thumbnailRead.status(), await thumbnailRead.text()).toBe(200)
    const consumerAfterImage = await (await request.get(`/api/posts/${consumerNotePath}`)).json() as { raw: string }
    const consumerBoardSave = await request.put(`/api/posts/${consumerNotePath}`, {
      data: {
        baseRaw: consumerAfterImage.raw,
        raw: `${consumerAfterImage.raw}\n![Board](board:${boardId})\n![Thumbnail-only Board](board:${thumbnailOnlyBoardId})`,
      },
    })
    expect(consumerBoardSave.ok(), await consumerBoardSave.text()).toBe(true)

    const material = await request.post('/api/board-materials', {
      data: {
        name: materialName,
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="2" /></svg>',
      },
    })
    expect(material.status(), await material.text()).toBe(201)
    materialId = (await material.json() as { id: string }).id

    await gotoVaultReady(page)
    await openDoc(page, notePath)
    const editor = page.locator('.editor-pane .monaco-editor').first()
    await expect(editor).toBeVisible()
    await expect(page.locator('.editor-pane .monaco-editor .view-lines')).toContainText('Attachment manager editor state')
    await page.evaluate(() => {
      ;(window as typeof window & { __attachmentManagerEditor?: Element | null }).__attachmentManagerEditor = document.querySelector('.editor-pane .monaco-editor')
    })
    const initialUrl = page.url()

    await page.locator('[data-testid="account-button"]').click()
    await page.locator('[data-testid="account-settings"]').click()
    const settings = page.locator('.settings-modal')
    await openAttachmentSettings(settings)
    await expect(settings.locator('#attachment-manager-title')).toBeVisible()
    await expect(settings.locator('.attachment-resource-row').filter({ hasText: initialFileName })).toBeVisible()
    await expect(settings.locator('.attachment-resource-row').filter({ hasText: materialName })).toHaveCount(0)
    // This shard also uploads other UUID-named images. Assert the exact
    // Board fixture instead of assuming the catalog contains one PNG.
    const catalogSearch = settings.locator('.attachment-toolbar input')
    await catalogSearch.fill(assetId)
    const unnamed = settings.getByRole('button', { name: /^(?:未命名图片|Unnamed image)$/ })
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(1)
    await expect(unnamed).toBeVisible()
    await expect(unnamed).not.toContainText(/未命名图片|Unnamed image/)
    await expect(settings.locator('.attachment-resource-list')).toHaveClass(/is-grid/)
    await expect(unnamed.locator('img')).toBeVisible()
    if (process.env.NUVYN_CAPTURE_ATTACHMENT_SCREENSHOTS === '1') await settings.screenshot({ path: testInfo.outputPath('attachment-library-grid.png') })
    await catalogSearch.fill('')
    await expect(settings.locator('.attachment-resource-row').filter({ hasText: initialFileName })).toBeVisible()
    await expect(page.locator('.attachment-preview-dialog .attachment-detail-panel')).toHaveCount(0)
    await expect(settings.getByRole('button', { name: /删除|Delete/ })).toHaveCount(0)
    await expect(settings.getByRole('button', { name: /^(上传图片|Upload image)$/ })).toBeVisible()

    await settings.locator('.attachment-resource-row').filter({ hasText: initialFileName }).click()
    const preview = page.locator('.attachment-preview-dialog')
    // Naive UI can mount the button before the enter transition starts.
    // The dialog focuses its panel in after-enter, once mouse coordinates are stable.
    await expect(preview.locator('.attachment-detail-panel')).toBeFocused()
    const detailToggle = preview.locator('.attachment-technical-toggle')
    await detailToggle.hover()
    const tooltip = page.locator('.n-tooltip').filter({ hasText: /附件详情|Attachment details/ })
    await expect(tooltip).toBeVisible()
    const tooltipZ = await tooltip.evaluate(element => {
      let max = 0
      for (let el: HTMLElement | null = element as HTMLElement; el; el = el.parentElement) {
        max = Math.max(max, Number(getComputedStyle(el).zIndex) || 0)
      }
      return max
    })
    expect(tooltipZ).toBeGreaterThan(10000)
    await detailToggle.click()
    await expect(preview.locator('#attachment-preview-details')).toContainText(`inbox/${initialFileName}`)
    await expect(preview.getByRole('button', { name: /复制 ID \/ 路径|Copy ID \/ path/ })).toBeVisible()
    await preview.locator('.attachment-references-toggle').click()
    await expect(preview.locator('#attachment-preview-details')).toHaveCount(0)
    await expect(preview.locator('#attachment-preview-references')).toContainText(/当前已检查范围内没有发现引用|No references were found in the checked current scope/)

    // The catalog is a snapshot: a subsequent on-disk file appears after the
    // explicit refresh, not during ordinary pagination/search.
    await page.keyboard.press('Escape')
    await expect(preview).toBeHidden()
    await expect(settings.locator('.attachment-audit')).toHaveCount(0)
    await fs.writeFile(refreshedFilePath, 'new file after initial snapshot')
    const refreshCatalog = page.waitForResponse(response => response.url().endsWith('/api/attachments/refresh') && response.ok())
    const refreshReferences = page.waitForResponse(response => response.url().endsWith('/api/attachments/references/refresh') && response.ok())
    await settings.getByRole('button', { name: /刷新附件库|Refresh attachment library/ }).click()
    await Promise.all([refreshCatalog, refreshReferences])
    expect(auditRequests).toBe(0)
    await expect(settings.locator('.attachment-resource-row').filter({ hasText: refreshedFileName })).toBeVisible()

    const materialSearchResult = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === '/api/attachments' && url.searchParams.get('search') === materialName
    })
    await settings.locator('.attachment-toolbar input').fill(materialName)
    const materialResult = await materialSearchResult
    expect(materialResult.ok()).toBe(true)
    expect(await materialResult.json()).toMatchObject({ items: [], total: 0 })
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(0)

    const thumbnailSearch = thumbnailOnlyAssetId.slice(0, 12)
    const thumbnailSearchResult = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === '/api/attachments' && url.searchParams.get('search') === thumbnailSearch
    })
    await settings.locator('.attachment-toolbar input').fill(thumbnailSearch)
    const thumbnailResult = await thumbnailSearchResult
    expect(thumbnailResult.ok()).toBe(true)
    expect(await thumbnailResult.json()).toMatchObject({ items: [], total: 0 })
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(0)

    await settings.locator('.attachment-toolbar input').fill(assetId.slice(0, 12))
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(1)
    await settings.locator('.attachment-resource-row').click()
    await preview.locator('.attachment-technical-toggle').click()
    await expect(page.locator('.attachment-preview-dialog .attachment-detail-panel')).toContainText(assetId)
    await expect(page.locator('.attachment-preview-dialog .attachment-detail-panel img')).toBeVisible()
    await expect.poll(() => page.locator('.attachment-preview-dialog .attachment-detail-panel img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect.poll(() => assetPreviewRequests).toBeGreaterThan(0)
    if (process.env.NUVYN_CAPTURE_ATTACHMENT_SCREENSHOTS === '1') await preview.screenshot({ path: testInfo.outputPath('attachment-library-preview.png') })
    await preview.locator('.attachment-references-toggle').click()
    await expect(page.locator('.attachment-preview-dialog .attachment-reference-row')).toHaveCount(3)
    const boardSceneReference = page.locator('.attachment-preview-dialog .attachment-reference-row').filter({ hasText: /画布资源|canvas asset/ })
    const boardThumbnailReference = page.locator('.attachment-preview-dialog .attachment-reference-row').filter({ hasText: /缩略图|thumbnail/ })
    await expect(boardSceneReference).toHaveCount(1)
    await expect(boardSceneReference).toContainText(boardTitle)
    await expect(boardThumbnailReference).toHaveCount(1)
    await expect(boardThumbnailReference).toContainText(boardTitle)
    const embeddedNote = page.locator('.attachment-preview-dialog .attachment-reference-row').filter({ hasText: 'Attachment reference consumer' })
    await expect(embeddedNote).toContainText(/白板嵌入|Board embed/)
    await expect(embeddedNote).toContainText(/间接使用|indirect/)

    await page.keyboard.press('Escape')
    await expect(preview).toBeHidden()
    await expect(settings.locator('.settings-nav')).toBeVisible()
    const maintenance = settings.getByRole('button', { name: /^(数据与维护|Data & maintenance)$/ })
    await maintenance.click()
    await expect(maintenance).toBeFocused()
    await expect(settings.locator('.attachment-manager')).toHaveCount(0)
    await expect(settings.locator('.settings-subnav button')).toHaveText([
      /^(文档元数据|Document metadata)$/,
      /^(数据完整性|Data Integrity)$/,
      /^(实例迁移|Instance migration)$/,
      /^(实例重置|Instance Reset)$/,
    ])
    await expect(settings.getByRole('button', { name: /^(存储与附件|Storage & attachments)$/ })).toHaveCount(0)
    await settings.getByRole('button', { name: /关闭|Close/ }).click()
    await expect(settings).toHaveCount(0)
    await expect(editor).toBeVisible()
    expect(await page.evaluate(() => (
      (window as typeof window & { __attachmentManagerEditor?: Element | null }).__attachmentManagerEditor
        === document.querySelector('.editor-pane .monaco-editor')
    ))).toBe(true)
    expect(page.url()).toBe(initialUrl)

    // Reopen the manager and verify the real Note → local image relationship,
    // its read-only risk report, and navigation through the existing SPA route.
    await page.locator('[data-testid="account-button"]').click()
    await page.locator('[data-testid="account-settings"]').click()
    await openAttachmentSettings(page.locator('.settings-modal'))
    await expect(settings.locator('#attachment-manager-title')).toBeVisible()
    await settings.locator('.attachment-toolbar input').fill(diagramFileName)
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(1)
    await settings.locator('.attachment-resource-row').click()
    await preview.locator('.attachment-references-toggle').click()
    const referenceRow = page.locator('.attachment-preview-dialog .attachment-reference-row').filter({ hasText: 'Attachment reference consumer' })
    await expect(referenceRow).toBeVisible()
    await expect(referenceRow).toContainText(/间接|indirect/)
    const sourceLink = page.locator('.attachment-preview-dialog .attachment-reference-source').filter({ hasText: 'Attachment reference source' })
    await expect(sourceLink).toBeVisible()
    await preview.getByRole('button', { name: /检查引用风险|Check reference risk/ }).click()
    const riskReport = preview.locator('.attachment-risk-result')
    await expect(riskReport).toContainText(/引用|use/i)
    await expect(riskReport).toContainText(/历史版本未检查|Git history was not checked/)
    await sourceLink.click()
    await expect(settings).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/vault/${sourceNotePath}$`))
    await expect(page.locator('.editor-pane .monaco-editor').first()).toBeVisible()

    await page.locator('[data-testid="account-button"]').click()
    await page.locator('[data-testid="account-settings"]').click()
    await openAttachmentSettings(page.locator('.settings-modal'))
    await expect(settings.locator('#attachment-manager-title')).toBeVisible()
    await settings.locator('.attachment-toolbar input').fill(diagramFileName)
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(1)
    await settings.locator('.attachment-resource-row').click()
    await preview.locator('.attachment-references-toggle').click()
    const ownerReference = page.locator('.attachment-preview-dialog .attachment-reference-row').filter({ hasText: 'Attachment reference consumer' })
    await ownerReference.click()
    await expect(settings).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/vault/${consumerNotePath}$`))
    await expect(page.locator('.editor-pane .monaco-editor').first()).toBeVisible()
  } finally {
    page.off('request', countAssetPreviewRequests)
    if (boardCreated && boardId) await request.delete(`/api/board/${boardId}`).catch(() => {})
    if (thumbnailOnlyBoardId) await request.delete(`/api/board/${thumbnailOnlyBoardId}`).catch(() => {})
    await request.delete(`/api/assets/${thumbnailOnlyAssetId}/unreferenced`).catch(() => {})
    if (materialId) {
      await request.post(`/api/board-materials/${materialId}/archive`).catch(() => {})
      await request.delete(`/api/board-materials/${materialId}`).catch(() => {})
    }
    if (assetCreated) await request.delete(`/api/assets/${assetId}/unreferenced`).catch(() => {})
    if (consumerNoteCreated) await request.delete(`/api/posts/${consumerNotePath}`).catch(() => {})
    if (sourceNoteCreated) await request.delete(`/api/posts/${sourceNotePath}`).catch(() => {})
    if (noteCreated) await request.delete(`/api/posts/${notePath}`).catch(() => {})
    await fs.rm(initialFilePath, { force: true })
    await fs.rm(refreshedFilePath, { force: true })
    await fs.rm(diagramFilePath, { force: true })
    await request.post('/api/attachments/refresh').catch(() => {})
  }
})

for (const viewport of [
  { width: 1440, height: 900, label: 'desktop' },
  { width: 768, height: 1024, label: 'tablet' },
  { width: 390, height: 844, label: 'mobile' },
  { width: 375, height: 667, label: 'short mobile' },
  { width: 375, height: 600, label: 'very short mobile' },
]) {
  test(`Attachment Manager remains reachable: ${viewport.label}`, async ({ page, request }, testInfo) => {
    const capture = process.env.NUVYN_CAPTURE_ATTACHMENT_SCREENSHOTS === '1'
    const geometry: unknown[] = []
    async function recordGeometry(stage: string) {
      if (!capture) return
      const snapshot = await page.evaluate(() => {
        const selectors = ['.vault', '.editor-area', '.monaco-host', '.monaco-editor', '.settings-backdrop', '.settings-modal', '.settings-detail', '.tabs']
        return {
          innerWidth: window.innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth, scrollX: window.scrollX,
          elements: Object.fromEntries(selectors.map((selector) => {
            const element = document.querySelector<HTMLElement>(selector)
            if (!element) return [selector, null]
            const rect = element.getBoundingClientRect()
            const style = getComputedStyle(element)
            return [selector, { x: rect.x, y: rect.y, width: rect.width, right: rect.right, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, overflowX: style.overflowX, position: style.position, gridTemplateColumns: style.gridTemplateColumns }]
          })),
        }
      })
      geometry.push({ stage, ...snapshot })
    }
    const runId = randomUUID()
    const notePath = `inbox/attachment-layout-${runId}`
    const prefix = `attachment-layout-${runId.slice(0, 8)}-`
    const filenames = Array.from({ length: 35 }, (_, index) => `${prefix}${String(index + 1).padStart(2, '0')}.txt`)
    const vaultRoot = process.env.NUVYN_DRAFT_E2E_VAULT
    if (!vaultRoot) throw new Error('NUVYN_DRAFT_E2E_VAULT is required for Attachment Manager E2E')
    const absolutePaths = filenames.map((filename) => path.join(vaultRoot, 'inbox', filename))
    let noteCreated = false

    try {
      const note = await request.post('/api/posts', { data: { path: notePath, title: 'Attachment manager responsive layout' } })
      expect(note.status(), await note.text()).toBe(201)
      noteCreated = true
      await fs.mkdir(path.join(vaultRoot, 'inbox'), { recursive: true })
      await Promise.all(absolutePaths.map((filePath) => fs.writeFile(filePath, 'layout fixture')))
      const refreshed = await request.post('/api/attachments/refresh')
      expect(refreshed.status(), await refreshed.text()).toBe(200)

      await page.setViewportSize({ width: 1440, height: 900 })
      await gotoVaultReady(page)
      // This layout fixture asserts the named final file, not filesystem birthtime.
      await page.evaluate(key => localStorage.setItem(key, 'name'), NUVYN_BROWSER_STORAGE_KEYS.attachmentLibrarySort)
      await openDoc(page, notePath)
      if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
      const settings = page.locator('.settings-modal')
      await expect(settings).toHaveCount(0)
      await recordGeometry(`${viewport.label}: closed before resize`)
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      await recordGeometry(`${viewport.label}: closed after resize`)
      // setViewportSize can resolve before matchMedia's change event updates
      // the Vue layout and Monaco's ResizeObserver. Compare the modal with
      // the settled closed workspace, not the previous tablet presentation.
      if (viewport.width < 1200) {
        await expect(page.locator('.vault')).toHaveClass(/note-tablet-mode/)
      } else {
        await expect(page.locator('.vault')).not.toHaveClass(/note-tablet-mode/)
      }
      await expect.poll(() => page.locator('.monaco-host').evaluate((host) => {
        const editor = host.querySelector('.monaco-editor')!
        // Monaco's ElementSizeObserver clamps both dimensions to at least 5px.
        return Math.abs(editor.getBoundingClientRect().width - Math.max(5, host.getBoundingClientRect().width))
      })).toBeLessThanOrEqual(1)
      await recordGeometry(`${viewport.label}: closed layout settled`)
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      const baselineDocumentOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      await page.locator('[data-testid="account-button"]').click()
      await page.locator('[data-testid="account-settings"]').click()
      await recordGeometry(`${viewport.label}: settings opened`)
      await openAttachmentSettings(page.locator('.settings-modal'))
      const searchInput = settings.locator('.attachment-toolbar input')
      const rows = settings.locator('.attachment-resource-row')
      const lastRow = rows.last()
      async function waitForCurrentFirstPage() {
        await expect(rows).toHaveCount(30)
        await expect(lastRow).toHaveAccessibleName(filenames[29]!)
        // The library keeps the previous page rendered but disables its rows
        // until the new query commits. A full page can still contain 30 rows.
        await expect(lastRow).toBeEnabled()
      }
      await searchInput.fill(prefix)
      await waitForCurrentFirstPage()
      if (capture && viewport.label === 'desktop') await settings.screenshot({ path: testInfo.outputPath('attachment-library-dark.png') })
      if (capture && viewport.width === 375 && viewport.height === 600) {
        await settings.screenshot({ path: testInfo.outputPath('attachment-library-narrow.png') })
      }
      await recordGeometry(`${viewport.label}: manager opened`)
      const detailScroller = settings.locator('.settings-detail')
      await detailScroller.evaluate((element) => { element.scrollTop = 0 })

      const topContentLayout = await settings.evaluate((dialog) => {
        const withinViewport = (selector: string) => {
          const element = dialog.querySelector(selector)
          if (!element) return { visible: false, missing: true }
          const rect = element.getBoundingClientRect()
          const bounds = dialog.getBoundingClientRect()
          return {
            visible: rect.top >= Math.max(0, bounds.top)
              && rect.bottom <= Math.min(window.innerHeight, bounds.bottom)
              && rect.left >= Math.max(0, bounds.left)
              && rect.right <= Math.min(window.innerWidth, bounds.right),
            rect: { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left },
            bounds: { top: bounds.top, right: bounds.right, bottom: bounds.bottom, left: bounds.left },
          }
        }
        const selectors = ['#attachment-manager-title', '.settings-nav', '.attachment-upload', '.attachment-workspaces', '.attachment-toolbar']
        return Object.fromEntries(selectors.map((selector) => [selector, withinViewport(selector)]))
      })
      expect(Object.values(topContentLayout).every((layout) => layout.visible), `${viewport.label}: title, Settings navigation, upload, workspace tabs and toolbar fit in the viewport: ${JSON.stringify(topContentLayout)}`).toBe(true)

      if (viewport.width === 375 && viewport.height === 600) {
        await searchInput.fill(filenames[0]!)
        await expect(rows).toHaveCount(1)
        await searchInput.fill(prefix)
        await waitForCurrentFirstPage()
        await settings.getByRole('button', { name: /^(筛选|Filters)$/ }).click()
        await settings.locator('.attachment-toolbar').nth(1).locator('.n-select').first().click()
        const fileTypeOption = page.getByText(/^(?:文件|File)$/)
        await expect(fileTypeOption).toBeVisible()
        await fileTypeOption.click()
        await waitForCurrentFirstPage()
      }

      await lastRow.scrollIntoViewIfNeeded()
      await expect(lastRow).toBeVisible()
      const lastRowReachable = await lastRow.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return rect.top >= 0 && rect.bottom <= window.innerHeight
      })
      expect(lastRowReachable, `${viewport.label}: last item on the current page can be brought into view`).toBe(true)
      await recordGeometry(`${viewport.label}: list scrolled`)

      const nextPage = settings.getByRole('button', { name: /下一页附件|Next attachment page/ })
      await expect(nextPage).toBeEnabled()
      await nextPage.scrollIntoViewIfNeeded()
      await nextPage.click()
      await expect(settings.locator('.attachment-resource-row')).toHaveCount(5)
      const finalItem = settings.locator('.attachment-resource-row').last()
      await finalItem.scrollIntoViewIfNeeded()
      await finalItem.click()
      const preview = page.locator('.attachment-preview-dialog')
      await expect(preview.locator('.attachment-preview-heading')).toContainText(filenames[34]!)
      await preview.locator('.attachment-technical-toggle').click()
      const details = preview.locator('#attachment-preview-details')
      await expect(details).toContainText(filenames[34]!)
      await details.scrollIntoViewIfNeeded()
      await recordGeometry(`${viewport.label}: detail selected`)
      const detailReachable = await details.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return rect.top >= 0 && rect.bottom <= window.innerHeight
      })
      expect(detailReachable, `${viewport.label}: selected resource details can be brought into view`).toBe(true)

      await page.keyboard.press('Escape')
      await expect(details).toBeHidden()
      await expect(settings.locator('.attachment-audit')).toHaveCount(0)
      const headerActions = await settings.locator('.attachment-header-actions').evaluate(group => {
        const [refresh, upload] = group.querySelectorAll('button')
        const refreshRect = refresh!.getBoundingClientRect()
        const uploadRect = upload!.getBoundingClientRect()
        return { separated: refreshRect.right <= uploadRect.left, aligned: Math.abs(refreshRect.top - uploadRect.top) <= 1 }
      })
      expect(headerActions).toEqual({ separated: true, aligned: true })
      const layout = await settings.evaluate((dialog) => {
        const detail = dialog.querySelector<HTMLElement>('.settings-detail')!
        const content = dialog.querySelector<HTMLElement>('.attachment-manager-content')!
        const list = dialog.querySelector<HTMLElement>('.attachment-resource-list')!
        return {
          dialogOverflowX: dialog.scrollWidth - dialog.clientWidth,
          detailOverflowX: detail.scrollWidth - detail.clientWidth,
          viewportOverflowX: document.documentElement.scrollWidth - window.innerWidth,
          detailOverflowY: getComputedStyle(detail).overflowY,
          contentOverflowY: getComputedStyle(content).overflowY,
          listOverflowY: getComputedStyle(list).overflowY,
          contentIsInternallyScrollable: content.scrollHeight > content.clientHeight + 1,
          listIsInternallyScrollable: list.scrollHeight > list.clientHeight + 1,
          overflowingElements: Array.from(document.querySelectorAll<HTMLElement>('*'))
            .filter((element) => {
              const rect = element.getBoundingClientRect()
              return rect.width > 0 && (rect.left < -1 || rect.right > window.innerWidth + 1)
            })
            .slice(0, 8)
            .map((element) => ({ tag: element.tagName, id: element.id, className: element.className.toString().slice(0, 80), right: Math.round(element.getBoundingClientRect().right) })),
        }
      })
      expect(layout.dialogOverflowX, `${viewport.label}: no horizontal dialog overflow`).toBeLessThanOrEqual(1)
      expect(layout.detailOverflowX, `${viewport.label}: no horizontal settings content overflow`).toBeLessThanOrEqual(1)
      expect(layout.viewportOverflowX, `${viewport.label}: manager does not add horizontal overflow beyond the closed-workspace baseline (${baselineDocumentOverflow}px); ${JSON.stringify(layout.overflowingElements)}`).toBeLessThanOrEqual(baselineDocumentOverflow + 1)
      if (viewport.width <= 900) {
        expect(layout.detailOverflowY, `${viewport.label}: settings detail owns vertical scrolling`).toBe('auto')
        expect(layout.contentOverflowY, `${viewport.label}: no nested manager scroll region`).toBe('visible')
        expect(layout.listOverflowY, `${viewport.label}: list flows with the page`).toBe('visible')
        expect(layout.contentIsInternallyScrollable, `${viewport.label}: no nested content scroll`).toBe(false)
        expect(layout.listIsInternallyScrollable, `${viewport.label}: no nested list scroll`).toBe(false)
      }

      const previousPage = settings.getByRole('button', { name: /上一页附件|Previous attachment page/ })
      await previousPage.scrollIntoViewIfNeeded()
      await previousPage.click()
      await expect(settings.locator('.attachment-resource-row')).toHaveCount(30)
      await settings.getByRole('button', { name: /关闭|Close/ }).click()
      await expect(settings).toHaveCount(0)
      await recordGeometry('final settings closed')
    } finally {
      await testInfo.attach('attachment-layout-geometry', { body: JSON.stringify(geometry, null, 2), contentType: 'application/json' })
      if (noteCreated) await request.delete(`/api/posts/${notePath}`).catch(() => {})
      await Promise.all(absolutePaths.map((filePath) => fs.rm(filePath, { force: true })))
      await request.post('/api/attachments/refresh').catch(() => {})
    }
  })
}

test('Attachment Library creates a real large-image thumbnail and previews across a server page', async ({ page, request }, testInfo) => {
  const vaultRoot = process.env.NUVYN_DRAFT_E2E_VAULT
  if (!vaultRoot) throw new Error('Isolated Vault fixture required')
  const name = `thumbnail-${randomUUID().slice(0, 8)}`
  const folder = path.join(vaultRoot, 'inbox', name)
  const firstName = `${name}-00.png`
  const nextName = `${name}-31.png`
  try {
    await fs.mkdir(folder)
    const data = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 1280
      canvas.height = 800
      const context = canvas.getContext('2d')!
      const frame = context.createImageData(canvas.width, canvas.height)
      let seed = 7
      for (let i = 0; i < frame.data.length; i += 4) {
        seed ^= seed << 13
        seed ^= seed >>> 17
        seed ^= seed << 5
        frame.data[i] = seed & 255
        frame.data[i + 1] = (seed >>> 8) & 255
        frame.data[i + 2] = (seed >>> 16) & 255
        frame.data[i + 3] = 255
      }
      context.putImageData(frame, 0, 0)
      return canvas.toDataURL('image/png').split(',')[1]!
    })
    const original = Buffer.from(data, 'base64')
    expect(original.byteLength).toBeGreaterThan(1024 * 1024)
    await Promise.all([
      fs.writeFile(path.join(folder, firstName), original),
      fs.writeFile(path.join(folder, nextName), PREVIEW_PNG),
      ...Array.from({ length: 30 }, (_, i) => fs.writeFile(path.join(folder, `${name}-${String(i + 1).padStart(2, '0')}.txt`), 'fixture')),
    ])
    const refreshed = await request.post('/api/attachments/refresh')
    expect(refreshed.ok()).toBe(true)
    await gotoVaultReady(page)
    await page.evaluate(key => localStorage.setItem(key, 'name'), NUVYN_BROWSER_STORAGE_KEYS.attachmentLibrarySort)
    await page.locator('[data-testid="account-button"]').click()
    await page.locator('[data-testid="account-settings"]').click()
    const settings = page.locator('.settings-modal')
    await openAttachmentSettings(settings)
    const library = settings.locator('.attachment-manager')
    await expect(library).toHaveAttribute('aria-busy', 'false')
    await settings.locator('.attachment-toolbar input').fill(name)
    // A loaded thumbnail can belong to the previous page. Measure only
    // after the new query replaces it and the loading banner is gone.
    await expect(library).toHaveAttribute('aria-busy', 'false')
    await expect(library.locator('.attachment-request-message')).toHaveCount(0)
    const first = settings.locator('.attachment-resource-row').filter({ hasText: firstName })
    const thumbnail = first.locator('img')
    await expect.poll(async () => thumbnail.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight])).toEqual([320, 200])
    const art = first.locator('.library-art')
    const square = await art.boundingBox()
    const picture = await thumbnail.boundingBox()
    expect(square).not.toBeNull()
    expect(picture).not.toBeNull()
    expect(Math.abs(square!.width - square!.height)).toBeLessThan(1)
    expect(picture!.width).toBeLessThan(square!.width)
    expect(picture!.height).toBeLessThan(square!.height)
    await expect(thumbnail).toHaveCSS('object-fit', 'contain')
    const scrollPositions = () => art.evaluate(el => ({
      grid: el.closest('.attachment-resource-list')!.scrollTop,
      panel: el.closest('.settings-detail')!.scrollTop,
    }))
    const scrollBefore = await scrollPositions()
    const assertStableSelectionLayout = async () => {
      expect(await art.boundingBox()).toEqual(square)
      expect(await scrollPositions()).toEqual(scrollBefore)
    }
    const selectionToggle = settings.locator('.attachment-selection-toggle')
    const checkbox = first.locator('xpath=..').getByRole('checkbox')
    await selectionToggle.click()
    await expect(selectionToggle).toBeFocused()
    await expect(checkbox).toBeVisible()
    await assertStableSelectionLayout()
    await checkbox.check()
    await expect(library.locator('.attachment-batch')).toBeVisible()
    await assertStableSelectionLayout()
    await selectionToggle.click()
    await expect(checkbox).toHaveCount(0)
    await assertStableSelectionLayout()
    await expect(settings.locator('.attachment-pagination')).not.toContainText(/MB|KB| B/)
    const compactBytes = await thumbnail.evaluate(async (el: HTMLImageElement) => (await (await fetch(el.src)).blob()).size)
    expect(compactBytes).toBeLessThan(original.byteLength / 10)
    await testInfo.attach('thumbnail-measurement', { contentType: 'application/json', body: JSON.stringify({ sourceBytes: original.byteLength, compactBytes, source: [1280, 800], thumbnail: [320, 200] }) })
    if (process.env.NUVYN_CAPTURE_ATTACHMENT_SCREENSHOTS === '1') await settings.screenshot({ path: testInfo.outputPath('large-image-thumbnail.png') })
    await first.click()
    const preview = page.locator('.attachment-preview-dialog')
    const controls = preview.locator('.attachment-preview-nav')
    await expect(controls.locator('.attachment-preview-position')).toHaveCount(0)
    await expect(controls.getByRole('button', { name: /上一|Previous/ })).toBeDisabled()
    await expect(controls.getByRole('button', { name: /下一|Next/ })).toBeEnabled()
    await expect(preview.locator('.attachment-detail-panel')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(preview.locator('h4')).toHaveText(nextName)
    await expect(controls.getByRole('button', { name: /下一|Next/ })).toBeDisabled()
    if (process.env.NUVYN_CAPTURE_ATTACHMENT_SCREENSHOTS === '1') await preview.screenshot({ path: testInfo.outputPath('cross-page-preview.png') })
    await page.keyboard.press('Escape')
    await expect(preview).toBeHidden()
    await expect(settings.locator('.attachment-resource-row').filter({ hasText: nextName })).toBeFocused()
  } finally {
    await fs.rm(folder, { recursive: true, force: true })
  }
})
