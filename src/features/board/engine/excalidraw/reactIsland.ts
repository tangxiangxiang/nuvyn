import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  convertToExcalidrawElements,
  getCommonBounds,
  sceneCoordsToViewportCoords,
  useHandleLibrary,
  viewportCoordsToSceneCoords,
} from '@excalidraw/excalidraw'
import type {
  AppState,
  BinaryFiles,
  BinaryFileData,
  DataURL,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  LibraryItems,
} from '@excalidraw/excalidraw/types'
import type { FileId, OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import '@excalidraw/excalidraw/index.css'
import { BoardReactErrorBoundary } from './ReactErrorBoundary'
import type { BoardRuntimeAsset, ExcalidrawRuntimeScene } from '../types'
import type { BoardMaterial } from '../../../../../shared/boardMaterialProtocol'
import { isBoardAssetMimeType } from '../../../../../shared/assetProtocol'
import {
  boardLibraryPersistenceAdapter,
  createBoardLibraryInstallHashGuard,
  currentBoardLibraryReturnUrl,
  persistBoardLibraryItems,
} from '../../library/libraryIntegration'

export type ExcalidrawIslandTheme = 'light' | 'dark'
export type ExcalidrawIslandLangCode = 'zh-CN' | 'en'

export interface BoardAiTriggerOptions {
  label: string
  open: boolean
  onClick: () => void
}

export interface BoardEditorMenuOptions {
  title: string
  saveStatusLabel: string
  favorite: boolean
  busy: boolean
  labels: {
    back: string
    rename: string
    favorite: string
    unfavorite: string
    exportPng: string
    exportSvg: string
    exportExcalidraw: string
    copyReference: string
    copy: string
    delete: string
    materials: string
    attachments: string
    titleInput: string
  }
  onBack: () => void
  onRename: (title: string) => Promise<boolean>
  onToggleFavorite: () => void
  onExportPng: () => void
  onExportSvg: () => void
  onExportExcalidraw: () => void
  onCopyReference: () => void
  onCopy: () => void
  onDelete: () => void
  onOpenMaterials: () => void
  onOpenAttachments: () => void
}

export interface ExcalidrawIslandMountOptions {
  container: HTMLElement
  initialScene: ExcalidrawRuntimeScene
  theme: ExcalidrawIslandTheme
  langCode: ExcalidrawIslandLangCode
  libraryReturnUrl?: string
  editorMenu?: BoardEditorMenuOptions
  aiTrigger?: BoardAiTriggerOptions
  onChange?: (scene: ExcalidrawRuntimeScene) => void
  onAssetsChanged?: (assets: readonly BoardRuntimeAsset[]) => void
  onAssetError?: (error: unknown) => void
  onLibrarySaveError?: (error: unknown) => void
  onApiReady?: (api: ExcalidrawImperativeAPI) => void
  onReady?: () => void
  onError?: (error: unknown) => void
}

export interface ExcalidrawIslandHandle {
  update(options: { theme: ExcalidrawIslandTheme, langCode: ExcalidrawIslandLangCode, editorMenu?: BoardEditorMenuOptions, aiTrigger?: BoardAiTriggerOptions }): void
  insertSvgMaterial(material: BoardMaterial): Promise<void>
  insertImage(blob: Blob, mimeType: string, engineFileId: string): Promise<void>
  revealSearchElement(elementId: string, requestId: number): Promise<'revealed' | 'missing' | 'stale'>
  getRuntimeScene(): ExcalidrawRuntimeScene
  unmount(): void
}

interface SearchViewportPersistenceGuard {
  elementsFingerprint: string
  filesFingerprint: string
  nonViewportAppStateFingerprint: string
  viewport: Pick<AppState, 'zoom' | 'scrollX' | 'scrollY'>
  viewportInteractionSequence: number
}

interface SearchNavigationContext {
  guard: SearchViewportPersistenceGuard | null
  viewportInteractionSequence: number
  initialRuntimeChangeHandled: boolean
}

type ExcalidrawIslandRenderOptions = Omit<ExcalidrawIslandMountOptions, 'container'> & {
  searchNavigation: SearchNavigationContext
}

function fingerprintElements(elements: readonly unknown[]): string {
  return JSON.stringify(elements.map((element) => {
    if (!element || typeof element !== 'object' || Array.isArray(element)) return element
    const comparable = { ...element } as Record<string, unknown>
    if (comparable.boundElements === null
      || (Array.isArray(comparable.boundElements) && comparable.boundElements.length === 0)) {
      comparable.boundElements = null
    }
    return comparable
  }))
}

function fingerprintFiles(files: Readonly<Record<string, unknown>>): string {
  return Object.keys(files).sort().map((id) => {
    const value = files[id]
    if (!value || typeof value !== 'object') return id
    const file = value as { version?: unknown; mimeType?: unknown; dataURL?: unknown }
    return `${id}:${String(file.version ?? '')}:${String(file.mimeType ?? '')}:${typeof file.dataURL === 'string' ? file.dataURL.length : ''}`
  }).join('|')
}

function sameInitialFiles(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
): boolean {
  const leftIds = Object.keys(left).sort()
  const rightIds = Object.keys(right).sort()
  if (leftIds.length !== rightIds.length || leftIds.some((id, index) => id !== rightIds[index])) return false
  return leftIds.every((id) => {
    const leftFile = left[id]
    const rightFile = right[id]
    if (!leftFile || typeof leftFile !== 'object' || !rightFile || typeof rightFile !== 'object') {
      return leftFile === rightFile
    }
    const leftData = leftFile as { version?: unknown; mimeType?: unknown; dataURL?: unknown }
    const rightData = rightFile as { version?: unknown; mimeType?: unknown; dataURL?: unknown }
    return leftData.version === rightData.version
      && leftData.mimeType === rightData.mimeType
      && leftData.dataURL === rightData.dataURL
  })
}

function fingerprintNonViewportAppState(appState: AppState): string {
  return JSON.stringify({
    gridSize: appState.gridSize === 20 ? undefined : appState.gridSize,
    viewBackgroundColor: appState.viewBackgroundColor === '#ffffff' ? undefined : appState.viewBackgroundColor,
  })
}

function fingerprintPersistentAppState(appState: Readonly<{
  zoom?: unknown
  scrollX?: unknown
  scrollY?: unknown
  gridSize?: unknown
  viewBackgroundColor?: unknown
}>): string {
  const zoomValue = appState.zoom && typeof appState.zoom === 'object'
    ? (appState.zoom as { value?: unknown }).value
    : appState.zoom
  const zoom = typeof zoomValue === 'number' ? zoomValue : 1
  const scrollX = typeof appState.scrollX === 'number' ? appState.scrollX : 0
  const scrollY = typeof appState.scrollY === 'number' ? appState.scrollY : 0
  return JSON.stringify({
    zoom: zoom === 1 ? undefined : zoom,
    scrollX: scrollX === 0 ? undefined : scrollX,
    scrollY: scrollY === 0 ? undefined : scrollY,
    gridSize: appState.gridSize === 20 ? undefined : appState.gridSize,
    viewBackgroundColor: appState.viewBackgroundColor === '#ffffff' ? undefined : appState.viewBackgroundColor,
  })
}

interface SearchRevealGeometry {
  elementId: string
  zoom: number
  target: { left: number; top: number; right: number; bottom: number }
  viewport: { left: number; top: number; right: number; bottom: number }
}

function readSearchRevealGeometry(
  api: ExcalidrawImperativeAPI,
  elementId: string,
): SearchRevealGeometry | null {
  const element = api.getSceneElements().find((candidate) => candidate.id === elementId)
  if (!element) return null
  const appState = api.getAppState()
  const offsets = api.getViewportOffsets()
  const [leftScene, topScene, rightScene, bottomScene] = getCommonBounds(
    [element],
    api.getSceneElementsMapIncludingDeleted(),
  )
  const topLeft = sceneCoordsToViewportCoords({ sceneX: leftScene, sceneY: topScene }, appState)
  const bottomRight = sceneCoordsToViewportCoords({ sceneX: rightScene, sceneY: bottomScene }, appState)
  return {
    elementId,
    zoom: appState.zoom.value,
    target: {
      left: topLeft.x - appState.offsetLeft,
      top: topLeft.y - appState.offsetTop,
      right: bottomRight.x - appState.offsetLeft,
      bottom: bottomRight.y - appState.offsetTop,
    },
    viewport: {
      left: offsets.left ?? 0,
      top: offsets.top ?? 0,
      right: appState.width - (offsets.right ?? 0),
      bottom: appState.height - (offsets.bottom ?? 0),
    },
  }
}

function BoardEditorMainMenu({ menu }: { menu: BoardEditorMenuOptions }): React.ReactNode {
  const [renaming, setRenaming] = React.useState(false)
  const [draftTitle, setDraftTitle] = React.useState(menu.title)
  const [renameBusy, setRenameBusy] = React.useState(false)
  const cancelRename = React.useRef(false)
  const composing = React.useRef(false)
  const renameSubmitting = React.useRef(false)

  React.useEffect(() => {
    if (!renaming) setDraftTitle(menu.title)
  }, [menu.title, renaming])

  const submitRename = async (): Promise<void> => {
    if (renameSubmitting.current) return
    const title = draftTitle.trim()
    if (!title || title === menu.title) {
      setDraftTitle(menu.title)
      setRenaming(false)
      return
    }
    renameSubmitting.current = true
    setRenameBusy(true)
    try {
      const renamed = await menu.onRename(title)
      if (renamed) setRenaming(false)
    } catch {
      // The parent owns the user-facing error notification. Keep the menu
      // usable if an integration callback rejects unexpectedly.
    } finally {
      renameSubmitting.current = false
      setRenameBusy(false)
    }
  }

  return React.createElement(
    MainMenu,
    null,
    React.createElement(
      MainMenu.ItemCustom,
      { className: 'nuvyn-board-menu-heading', children: React.createElement(
        'div',
        { style: { display: 'grid', gap: '4px', padding: '4px 2px 8px' } },
        renaming
          ? React.createElement('input', {
              value: draftTitle,
              autoFocus: true,
              disabled: renameBusy,
              'aria-label': menu.labels.titleInput,
              'data-testid': 'board-editor-title-input',
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraftTitle(event.target.value),
              onCompositionStart: () => { composing.current = true },
              onCompositionEnd: () => { composing.current = false },
              onBlur: () => {
                if (cancelRename.current || composing.current) {
                  cancelRename.current = false
                  return
                }
                void submitRename()
              },
              onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                if (event.key === 'Enter') {
                  if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
                  event.preventDefault()
                  void submitRename()
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  cancelRename.current = true
                  setDraftTitle(menu.title)
                  setRenaming(false)
                }
              },
              style: {
                width: '100%', boxSizing: 'border-box', padding: '7px 9px', border: '1px solid var(--color-primary)',
                borderRadius: '6px', background: 'var(--island-bg-color)', color: 'var(--text-primary-color)', font: 'inherit', fontWeight: 600,
              },
            })
          : React.createElement('button', {
              type: 'button',
              title: menu.labels.rename,
              'data-testid': 'board-editor-title',
              onClick: () => setRenaming(true),
              style: {
                overflow: 'hidden', padding: 0, border: 0, background: 'transparent', color: 'inherit',
                font: 'inherit', fontWeight: 650, textAlign: 'left', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'text',
              },
            }, menu.title),
        React.createElement('span', {
          'data-testid': 'board-editor-menu-save-status',
          style: { color: 'var(--text-secondary-color)', fontSize: '12px' },
        }, menu.saveStatusLabel),
      ) },
    ),
    React.createElement(MainMenu.Item, { onSelect: menu.onBack, children: menu.labels.back }),
    React.createElement(MainMenu.Item, { onSelect: menu.onOpenMaterials, disabled: menu.busy, children: menu.labels.materials }),
    React.createElement(MainMenu.Item, { onSelect: menu.onOpenAttachments, disabled: menu.busy, children: menu.labels.attachments }),
    React.createElement(MainMenu.Separator),
    React.createElement(MainMenu.Item, {
      onSelect: (event) => {
        event.preventDefault()
        cancelRename.current = false
        setRenaming(true)
      },
      disabled: menu.busy,
      children: menu.labels.rename,
    }),
    React.createElement(MainMenu.Item, { onSelect: menu.onToggleFavorite, disabled: menu.busy, children: menu.favorite ? menu.labels.unfavorite : menu.labels.favorite }),
    React.createElement(MainMenu.Separator),
    React.createElement(MainMenu.Item, { onSelect: menu.onExportPng, disabled: menu.busy, children: menu.labels.exportPng }),
    React.createElement(MainMenu.Item, { onSelect: menu.onExportSvg, disabled: menu.busy, children: menu.labels.exportSvg }),
    React.createElement(MainMenu.Item, { onSelect: menu.onExportExcalidraw, disabled: menu.busy, children: menu.labels.exportExcalidraw }),
    React.createElement(MainMenu.Item, { onSelect: menu.onCopyReference, disabled: menu.busy, children: menu.labels.copyReference }),
    React.createElement(MainMenu.Item, { onSelect: menu.onCopy, disabled: menu.busy, children: menu.labels.copy }),
    React.createElement(MainMenu.Separator),
    React.createElement(MainMenu.Item, {
      onSelect: menu.onDelete,
      disabled: menu.busy,
      style: { color: 'var(--color-danger)' },
      children: menu.labels.delete,
    }),
    React.createElement(MainMenu.Separator),
    React.createElement(MainMenu.DefaultItems.Preferences),
    React.createElement(MainMenu.Separator),
    React.createElement(MainMenu.DefaultItems.ToggleTheme, { allowSystemTheme: false }),
    React.createElement(MainMenu.DefaultItems.ChangeCanvasBackground),
  )
}

function dataUrlToBlob(dataUrl: string, mimeType: string): Blob {
  const separator = dataUrl.indexOf(',')
  if (!dataUrl.startsWith('data:') || separator < 0) {
    throw new Error('Excalidraw returned an unsupported image data URL')
  }
  const metadata = dataUrl.slice(5, separator)
  const encoded = dataUrl.slice(separator + 1)
  if (metadata.split(';').includes('base64')) {
    if (typeof atob !== 'function') throw new Error('Browser base64 support is unavailable')
    const binary = atob(encoded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return new Blob([bytes], { type: mimeType })
  }
  return new Blob([decodeURIComponent(encoded)], { type: mimeType })
}

function runtimeAssets(files: BinaryFiles): BoardRuntimeAsset[] {
  return Object.entries(files).map(([fileKey, file]) => {
    const engineFileId = typeof file.id === 'string' && file.id.length > 0 ? file.id : fileKey
    return {
      engineFileId,
      mimeType: file.mimeType,
      blob: dataUrlToBlob(file.dataURL, file.mimeType),
    }
  })
}

function boardMaterialDataUrl(svg: string): DataURL {
  if (typeof btoa !== 'function') throw new Error('Browser base64 support is unavailable')
  const bytes = new TextEncoder().encode(svg)
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return `data:image/svg+xml;base64,${btoa(binary)}` as DataURL
}

async function blobDataUrl(blob: Blob, mimeType: string): Promise<DataURL> {
  if (typeof btoa !== 'function') throw new Error('Browser base64 support is unavailable')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return `data:${mimeType};base64,${btoa(binary)}` as DataURL
}

async function imageDimensions(blob: Blob, mimeType: string): Promise<{ width: number; height: number }> {
  if (mimeType === 'image/svg+xml') return svgIntrinsicDimensions(await blob.text())
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    const dimensions = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    if (dimensions.width > 0 && dimensions.height > 0) return dimensions
  }
  return { width: 320, height: 240 }
}

async function insertBoardImageIntoScene(
  api: ExcalidrawImperativeAPI,
  input: { blob: Blob; mimeType: string; engineFileId: string },
  isCurrent: () => boolean,
): Promise<void> {
  if (!isBoardAssetMimeType(input.mimeType)) throw new Error('Unsupported Board image MIME type')
  const intrinsic = await imageDimensions(input.blob, input.mimeType)
  if (!isCurrent()) throw new Error('Excalidraw is no longer available')
  const appState = api.getAppState()
  const zoom = appState.zoom.value || 1
  const viewportWidth = appState.width > 0 ? appState.width : 800
  const viewportHeight = appState.height > 0 ? appState.height : 600
  const maxVisibleEdge = Math.max(160, Math.min(640, Math.min(viewportWidth, viewportHeight) * 0.5 / zoom))
  const scale = Math.min(1, maxVisibleEdge / Math.max(intrinsic.width, intrinsic.height))
  const width = intrinsic.width * scale
  const height = intrinsic.height * scale
  const center = viewportCoordsToSceneCoords({
    clientX: appState.offsetLeft + viewportWidth / 2,
    clientY: appState.offsetTop + viewportHeight / 2,
  }, appState)
  const now = Date.now()
  const fileId = input.engineFileId as FileId
  const dataURL = await blobDataUrl(input.blob, input.mimeType)
  if (!isCurrent()) throw new Error('Excalidraw is no longer available')
  const file: BinaryFileData = {
    id: fileId,
    mimeType: input.mimeType,
    dataURL,
    created: now,
    lastRetrieved: now,
    version: 1,
  }
  const [element] = convertToExcalidrawElements([{
    type: 'image',
    x: center.x - width / 2,
    y: center.y - height / 2,
    width,
    height,
    fileId,
    status: 'saved',
  }], { regenerateIds: true })
  if (!element) throw new Error('Excalidraw did not create an image element')
  api.addFiles([file])
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), element],
    appState: { selectedElementIds: { [element.id]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
}

export function numericSvgAttribute(attributes: string, name: string): number | null {
  const match = attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))
  if (!match) return null
  const raw = match[2]?.trim() ?? ''
  const lengthMatch = raw.match(/^([+]?(?:\d+(?:\.\d+)?|\.\d+))(?:\s*px)?$/i)
  if (!lengthMatch) return null
  const value = Number(lengthMatch[1])
  return Number.isFinite(value) && value > 0 ? value : null
}

export function svgIntrinsicDimensions(svg: string): { width: number; height: number } {
  const root = svg.match(/<svg\b([^>]*)>/i)
  const attributes = root?.[1] ?? ''
  const width = numericSvgAttribute(attributes, 'width')
  const height = numericSvgAttribute(attributes, 'height')
  const viewBoxMatch = attributes.match(/(?:^|\s)viewBox\s*=\s*(["'])(.*?)\1/i)
  const viewBox = viewBoxMatch?.[2]?.trim().split(/[\s,]+/).map(Number) ?? []
  const viewBoxWidth = viewBox.length === 4 && Number.isFinite(viewBox[2]) && viewBox[2]! > 0 ? viewBox[2]! : null
  const viewBoxHeight = viewBox.length === 4 && Number.isFinite(viewBox[3]) && viewBox[3]! > 0 ? viewBox[3]! : null

  if (width && height) return { width, height }
  if (width && viewBoxWidth && viewBoxHeight) return { width, height: width * viewBoxHeight / viewBoxWidth }
  if (height && viewBoxWidth && viewBoxHeight) return { width: height * viewBoxWidth / viewBoxHeight, height }
  if (viewBoxWidth && viewBoxHeight) return { width: viewBoxWidth, height: viewBoxHeight }
  return { width: 320, height: 240 }
}

function nextMaterialFileId(): FileId {
  const id = globalThis.crypto?.randomUUID?.()
    ?? `nuvyn-material-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return id as FileId
}

function insertBoardMaterialIntoScene(api: ExcalidrawImperativeAPI, material: BoardMaterial): void {
  const intrinsic = svgIntrinsicDimensions(material.svg)
  const appState = api.getAppState()
  const zoom = appState.zoom.value || 1
  const viewportWidth = appState.width > 0 ? appState.width : 800
  const viewportHeight = appState.height > 0 ? appState.height : 600
  const maxVisibleEdge = Math.max(160, Math.min(640, Math.min(viewportWidth, viewportHeight) * 0.5 / zoom))
  const scale = Math.min(1, maxVisibleEdge / Math.max(intrinsic.width, intrinsic.height))
  const width = intrinsic.width * scale
  const height = intrinsic.height * scale
  const center = viewportCoordsToSceneCoords({
    clientX: appState.offsetLeft + viewportWidth / 2,
    clientY: appState.offsetTop + viewportHeight / 2,
  }, appState)
  const fileId = nextMaterialFileId()
  const file: BinaryFileData = {
    id: fileId,
    mimeType: 'image/svg+xml',
    dataURL: boardMaterialDataUrl(material.svg),
    created: Date.now(),
    lastRetrieved: Date.now(),
    version: 1,
  }
  const [element] = convertToExcalidrawElements([{
    type: 'image',
    x: center.x - width / 2,
    y: center.y - height / 2,
    width,
    height,
    fileId,
    status: 'saved',
  }], { regenerateIds: true })
  if (!element) throw new Error('Excalidraw did not create an image element')

  api.addFiles([file])
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), element],
    appState: { selectedElementIds: { [element.id]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
}

function ExcalidrawIslandContent({
  theme,
  langCode,
  initialScene,
  libraryReturnUrl,
  onChange,
  onAssetsChanged,
  onAssetError,
  onLibrarySaveError,
  onReady,
  onError,
  editorMenu,
  aiTrigger,
  onApiReady,
  searchNavigation,
}: ExcalidrawIslandRenderOptions): React.ReactNode {
  const [excalidrawAPI, setExcalidrawAPI] = React.useState<ExcalidrawImperativeAPI | null>(null)
  const handleExcalidrawAPI = React.useCallback((api: ExcalidrawImperativeAPI | null): void => {
    setExcalidrawAPI((currentAPI) => currentAPI === api ? currentAPI : api)
    if (api) onApiReady?.(api)
  }, [onApiReady])
  const handleExcalidrawInitialize = React.useCallback((api: ExcalidrawImperativeAPI): void => {
    setExcalidrawAPI((currentAPI) => currentAPI === api ? currentAPI : api)
    onApiReady?.(api)
    onReady?.()
  }, [onApiReady, onReady])
  const handleLibraryChange = React.useCallback((libraryItems: LibraryItems): void => {
    // The official adapter also receives Library updates through
    // useHandleLibrary. This callback is the full-snapshot safety net for
    // metadata-only changes (for example rename/status updates) and shares
    // the adapter's serialized write queue, so it does not duplicate writes.
    void persistBoardLibraryItems(libraryItems, onLibrarySaveError).catch(() => {})
  }, [onLibrarySaveError])

  // Excalidraw owns the Library protocol: this hook handles both an
  // addLibrary hash that exists during the first mount and later hashchange
  // callbacks from libraries.excalidraw.com. The adapter keeps that same
  // official LibraryItems shape in Nuvyn' user-level store.
  useHandleLibrary({
    excalidrawAPI,
    adapter: boardLibraryPersistenceAdapter,
  })

  const handleChange = React.useCallback((elements: readonly OrderedExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
    if (!searchNavigation.initialRuntimeChangeHandled) {
      searchNavigation.initialRuntimeChangeHandled = true
      const matchesInitialScene = fingerprintElements(elements) === fingerprintElements(initialScene.elements)
        && sameInitialFiles(files, initialScene.files)
        && fingerprintPersistentAppState(appState) === fingerprintPersistentAppState(initialScene.appState)
      if (matchesInitialScene) return
    }

    const guard = searchNavigation.guard
    let guardToAdvance: SearchViewportPersistenceGuard | null = null
    if (guard) {
      if (searchNavigation.viewportInteractionSequence > guard.viewportInteractionSequence) {
        // Input capture runs before Excalidraw's state callbacks. Stop filtering
        // immediately so a user pan/zoom persists even if its scroll event
        // notification arrives later.
        searchNavigation.guard = null
      } else {
        const elementsFingerprint = fingerprintElements(elements)
        const filesFingerprint = fingerprintFiles(files)
        const nonViewportAppStateFingerprint = fingerprintNonViewportAppState(appState)
        const sameContent = elementsFingerprint === guard.elementsFingerprint
          && filesFingerprint === guard.filesFingerprint
        if (sameContent && nonViewportAppStateFingerprint === guard.nonViewportAppStateFingerprint) return

        // Save real edits while retaining the user's pre-search viewport.
        guardToAdvance = guard
        appState = { ...appState, ...guard.viewport }
      }
    }
    try {
      // This callback runs before the Vue bridge receives the scene. The
      // Asset Session can therefore make the pending Blob durable before a
      // checkpoint is ever scheduled for this onChange payload.
      onAssetsChanged?.(runtimeAssets(files))
    } catch (error) {
      onAssetError?.(error)
      return
    }
    onChange?.({
      elements: [...elements],
      appState: appState as unknown as Readonly<Record<string, unknown>>,
      files: files as unknown as Readonly<Record<string, unknown>>,
    })
    if (guardToAdvance && searchNavigation.guard === guardToAdvance) {
      guardToAdvance.elementsFingerprint = fingerprintElements(elements)
      guardToAdvance.filesFingerprint = fingerprintFiles(files)
      guardToAdvance.nonViewportAppStateFingerprint = fingerprintNonViewportAppState(appState)
    }
  }, [initialScene, onAssetError, onAssetsChanged, onChange, searchNavigation])

  const initialData: ExcalidrawInitialDataState = {
    elements: initialScene.elements as readonly OrderedExcalidrawElement[],
    appState: initialScene.appState as Partial<AppState>,
    files: initialScene.files as BinaryFiles,
  }

  return React.createElement(
    BoardReactErrorBoundary,
    { onError },
    React.createElement(Excalidraw, {
      theme,
      langCode,
      libraryReturnUrl,
      initialData,
      onExcalidrawAPI: handleExcalidrawAPI,
      onInitialize: handleExcalidrawInitialize,
      onLibraryChange: handleLibraryChange,
      onChange: handleChange,
      isCollaborating: false,
      aiEnabled: false,
      renderTopRightUI: aiTrigger ? () => React.createElement(
        'button',
        {
          type: 'button',
          className: `sidebar-trigger${aiTrigger.open ? ' active' : ''}`,
          title: aiTrigger.label,
          'aria-label': aiTrigger.label,
          'aria-pressed': aiTrigger.open,
          'data-testid': 'immersive-global-ai-trigger',
          onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
            event.stopPropagation()
            aiTrigger.onClick()
          },
        },
        React.createElement(
          'svg',
          {
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 2,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': true,
          },
          [
            'M17.8 19.817l-2.172 1.138a.392.392 0 0 1-.568-.41l.415-2.411l-1.757-1.707a.389.389 0 0 1 .217-.665l2.428-.352l1.086-2.193a.392.392 0 0 1 .702 0l1.086 2.193l2.428.352a.39.39 0 0 1 .217.665l-1.757 1.707l.414 2.41a.39.39 0 0 1-.567.411L17.8 19.817z',
            'M6.2 19.817l-2.172 1.138a.392.392 0 0 1-.568-.41l.415-2.411l-1.757-1.707a.389.389 0 0 1 .217-.665l2.428-.352l1.086-2.193a.392.392 0 0 1 .702 0l1.086 2.193l2.428.352a.39.39 0 0 1 .217.665l-1.757 1.707l.414 2.41a.39.39 0 0 1-.567.411L6.2 19.817z',
            'M12 9.817l-2.172 1.138a.392.392 0 0 1-.568-.41l.415-2.411l-1.757-1.707a.389.389 0 0 1 .217-.665l2.428-.352l1.086-2.193a.392.392 0 0 1 .702 0l1.086 2.193l2.428.352a.39.39 0 0 1 .217.665l-1.757 1.707l.414 2.41a.39.39 0 0 1-.567.411L12 9.817z',
          ].map(d => React.createElement('path', { key: d, d })),
        ),
      ) : undefined,
      UIOptions: {
        tools: { image: true },
        canvasActions: { export: false, saveToActiveFile: false },
      },
    }, editorMenu ? React.createElement(BoardEditorMainMenu, { menu: editorMenu }) : null),
  )
}

function renderIsland(root: Root, options: ExcalidrawIslandRenderOptions): void {
  root.render(React.createElement(ExcalidrawIslandContent, options))
}

export async function mountExcalidrawIsland(
  options: ExcalidrawIslandMountOptions,
): Promise<ExcalidrawIslandHandle> {
  const root = createRoot(options.container)
  let mounted = true
  let currentTheme = options.theme
  let currentLangCode = options.langCode
  let currentEditorMenu = options.editorMenu
  let currentAiTrigger = options.aiTrigger
  let currentAPI: ExcalidrawImperativeAPI | null = null
  let resolveAPI: ((api: ExcalidrawImperativeAPI) => void) | null = null
  let unsubscribeScrollChange: (() => void) | null = null
  let latestSearchRevealRequestId = 0
  const searchNavigation: SearchNavigationContext = {
    guard: null,
    viewportInteractionSequence: 0,
    initialRuntimeChangeHandled: false,
  }
  const revealTimers = new Set<ReturnType<typeof setTimeout>>()
  const markViewportInteraction = (): void => { searchNavigation.viewportInteractionSequence += 1 }
  const onPointerDown = (event: PointerEvent): void => {
    const target = event.target instanceof Element ? event.target : null
    const button = target?.closest('button')
    const buttonLabel = `${button?.getAttribute('aria-label') ?? ''} ${button?.getAttribute('title') ?? ''} ${button?.textContent ?? ''}`
    const zoomControl = /zoom|fit|缩放|放大|缩小|适合|适应|100%/iu.test(buttonLabel)
    const handPan = currentAPI?.getAppState().activeTool.type === 'hand'
    if (event.button !== 0 || zoomControl || handPan) markViewportInteraction()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === ' ' || ['+', '-', '=', '0'].includes(event.key)) markViewportInteraction()
  }
  options.container.addEventListener('wheel', markViewportInteraction, true)
  options.container.addEventListener('touchmove', markViewportInteraction, true)
  options.container.addEventListener('pointerdown', onPointerDown, true)
  options.container.addEventListener('keydown', onKeyDown, true)
  const apiReady = new Promise<ExcalidrawImperativeAPI>((resolve) => {
    resolveAPI = resolve
  })
  const libraryReturnUrl = options.libraryReturnUrl ?? currentBoardLibraryReturnUrl()
  const libraryInstallHashGuard = createBoardLibraryInstallHashGuard()

  const render = (): void => {
    renderIsland(root, {
      theme: currentTheme,
      langCode: currentLangCode,
      libraryReturnUrl,
      editorMenu: currentEditorMenu,
      aiTrigger: currentAiTrigger,
      initialScene: options.initialScene,
      searchNavigation,
      onChange: options.onChange,
      onAssetsChanged: options.onAssetsChanged,
      onAssetError: options.onAssetError,
      onLibrarySaveError: options.onLibrarySaveError,
      onReady: options.onReady,
      onError: options.onError,
      onApiReady: (api) => {
        currentAPI = api
        unsubscribeScrollChange?.()
        unsubscribeScrollChange = api.onScrollChange?.(() => {
          const guard = searchNavigation.guard
          if (guard && searchNavigation.viewportInteractionSequence > guard.viewportInteractionSequence) {
            searchNavigation.guard = null
          }
        }) ?? null
        resolveAPI?.(api)
        resolveAPI = null
      },
    })
  }

  render()

  return {
    update(nextOptions): void {
      if (!mounted) return
      currentTheme = nextOptions.theme
      currentLangCode = nextOptions.langCode
      currentEditorMenu = nextOptions.editorMenu
      currentAiTrigger = nextOptions.aiTrigger
      render()
    },
    async insertSvgMaterial(material: BoardMaterial): Promise<void> {
      if (!mounted) throw new Error('Excalidraw is no longer mounted')
      const api = currentAPI ?? await apiReady
      if (!mounted || api.isDestroyed) throw new Error('Excalidraw is no longer available')
      insertBoardMaterialIntoScene(api, material)
    },
    async insertImage(blob: Blob, mimeType: string, engineFileId: string): Promise<void> {
      if (!mounted) throw new Error('Excalidraw is no longer mounted')
      const api = currentAPI ?? await apiReady
      if (!mounted || api.isDestroyed) throw new Error('Excalidraw is no longer available')
      await insertBoardImageIntoScene(api, { blob, mimeType, engineFileId }, () => mounted && currentAPI === api && !api.isDestroyed)
    },
    async revealSearchElement(elementId: string, requestId: number): Promise<'revealed' | 'missing' | 'stale'> {
      latestSearchRevealRequestId = Math.max(latestSearchRevealRequestId + 1, requestId)
      const revealSequence = latestSearchRevealRequestId
      if (!mounted) return 'stale'
      const api = currentAPI ?? await apiReady
      if (!mounted || revealSequence !== latestSearchRevealRequestId || currentAPI !== api || api.isDestroyed) return 'stale'

      const target = api.getSceneElements().find((element) => element.id === elementId)
      options.container.dataset.searchRevealRequestId = String(requestId)
      options.container.dataset.searchRevealElementId = elementId
      delete options.container.dataset.searchRevealGeometry
      if (!target) return 'missing'

      const appState = api.getAppState()
      const sceneMap = api.getSceneElementsMapIncludingDeleted()
      const initialBounds = getCommonBounds([target], sceneMap)
      const offsets = api.getViewportOffsets()
      const usableWidth = Math.max(1, appState.width - (offsets.left ?? 0) - (offsets.right ?? 0))
      const usableHeight = Math.max(1, appState.height - (offsets.top ?? 0) - (offsets.bottom ?? 0))
      const projectedWidth = (initialBounds[2] - initialBounds[0]) * appState.zoom.value
      const projectedHeight = (initialBounds[3] - initialBounds[1]) * appState.zoom.value
      const fit = appState.zoom.value < 0.45
        || projectedWidth > usableWidth * 0.84
        || projectedHeight > usableHeight * 0.84
        ? 'scale-down' as const
        : 'none' as const
      const previousGuard = searchNavigation.guard
      searchNavigation.guard = {
        elementsFingerprint: fingerprintElements(api.getSceneElementsIncludingDeleted()),
        filesFingerprint: fingerprintFiles(api.getFiles()),
        nonViewportAppStateFingerprint: fingerprintNonViewportAppState(appState),
        viewport: previousGuard?.viewport ?? { zoom: appState.zoom, scrollX: appState.scrollX, scrollY: appState.scrollY },
        viewportInteractionSequence: previousGuard?.viewportInteractionSequence ?? searchNavigation.viewportInteractionSequence,
      }

      const reducedMotion = options.container.ownerDocument.defaultView
        ?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
      const animationMs = reducedMotion ? 0 : 260
      api.setViewport({
        target,
        fit,
        offsets: { ui: true },
        animation: reducedMotion ? false : { duration: animationMs },
      })
      const writeGeometry = (): void => {
        if (!mounted || revealSequence !== latestSearchRevealRequestId || currentAPI !== api || api.isDestroyed) return
        const geometry = readSearchRevealGeometry(api, elementId)
        if (geometry) options.container.dataset.searchRevealGeometry = JSON.stringify(geometry)
      }
      if (animationMs > 0) {
        const timer = setTimeout(() => {
          revealTimers.delete(timer)
          writeGeometry()
        }, animationMs + 80)
        revealTimers.add(timer)
      } else {
        writeGeometry()
      }
      return 'revealed'
    },
    getRuntimeScene(): ExcalidrawRuntimeScene {
      const api = currentAPI
      if (!mounted || !api || api.isDestroyed) throw new Error('Excalidraw is not ready')
      return {
        elements: [...api.getSceneElementsIncludingDeleted()],
        appState: { ...api.getAppState() },
        files: { ...api.getFiles() },
      }
    },
    unmount(): void {
      if (!mounted) return
      mounted = false
      searchNavigation.guard = null
      for (const timer of revealTimers) clearTimeout(timer)
      revealTimers.clear()
      unsubscribeScrollChange?.()
      unsubscribeScrollChange = null
      options.container.removeEventListener('wheel', markViewportInteraction, true)
      options.container.removeEventListener('touchmove', markViewportInteraction, true)
      options.container.removeEventListener('pointerdown', onPointerDown, true)
      options.container.removeEventListener('keydown', onKeyDown, true)
      delete options.container.dataset.searchRevealRequestId
      delete options.container.dataset.searchRevealElementId
      delete options.container.dataset.searchRevealGeometry
      currentAPI = null
      libraryInstallHashGuard.dispose()
      root.unmount()
    },
  }
}
