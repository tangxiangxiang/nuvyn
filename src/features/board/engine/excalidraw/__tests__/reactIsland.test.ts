// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const reactMocks = vi.hoisted(() => ({
  createRoot: vi.fn(),
  render: vi.fn(),
  unmount: vi.fn(),
  useState: vi.fn((initial: unknown) => [initial, vi.fn()]),
}))

const libraryMocks = vi.hoisted(() => ({
  useHandleLibrary: vi.fn(),
}))

const excalidrawMocks = vi.hoisted(() => ({
  convertToExcalidrawElements: vi.fn(() => [{ id: 'material-image-1' }]),
  getCommonBounds: vi.fn((elements?: Array<{ id?: string }>) => elements?.[0]?.id === 'legacy-distant-main'
    ? [16000, -12000, 16120, -11920]
    : [100, 40, 180, 90]),
  sceneCoordsToViewportCoords: vi.fn(({ sceneX, sceneY }: { sceneX: number; sceneY: number }, appState: { zoom: { value: number }; scrollX: number; scrollY: number; offsetLeft: number; offsetTop: number }) => ({
    x: sceneX * appState.zoom.value + appState.scrollX + appState.offsetLeft,
    y: sceneY * appState.zoom.value + appState.scrollY + appState.offsetTop,
  })),
  viewportCoordsToSceneCoords: vi.fn(() => ({ x: 100, y: 100 })),
}))

vi.mock('react-dom/client', () => ({
  createRoot: reactMocks.createRoot,
}))

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react')
  return {
    ...actual,
    useCallback: (callback: (...args: never[]) => unknown) => callback,
    useState: reactMocks.useState,
  }
})

vi.mock('@excalidraw/excalidraw', () => ({
  Excalidraw: 'div',
  CaptureUpdateAction: { IMMEDIATELY: 'IMMEDIATELY' },
  convertToExcalidrawElements: excalidrawMocks.convertToExcalidrawElements,
  getCommonBounds: excalidrawMocks.getCommonBounds,
  sceneCoordsToViewportCoords: excalidrawMocks.sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords: excalidrawMocks.viewportCoordsToSceneCoords,
  MainMenu: Object.assign('main-menu', {
    Item: 'menu-item',
    ItemCustom: 'menu-item-custom',
    Separator: 'menu-separator',
    DefaultItems: {
      Preferences: 'preferences',
      ToggleTheme: 'toggle-theme',
      ChangeCanvasBackground: 'change-background',
    },
  }),
  useHandleLibrary: libraryMocks.useHandleLibrary,
}))

import { mountExcalidrawIsland, numericSvgAttribute, svgIntrinsicDimensions } from '../reactIsland'

const initialScene = { elements: [], appState: {}, files: {} }
const makeSvg = (attributes: string, content = ''): string => ['<', 'svg', ` ${attributes}>`, content, '</', 'svg>'].join('')

afterEach(() => {
  reactMocks.createRoot.mockReset()
  reactMocks.render.mockReset()
  reactMocks.unmount.mockReset()
  reactMocks.useState.mockClear()
  libraryMocks.useHandleLibrary.mockClear()
  excalidrawMocks.convertToExcalidrawElements.mockClear()
  excalidrawMocks.getCommonBounds.mockClear()
  excalidrawMocks.sceneCoordsToViewportCoords.mockClear()
  excalidrawMocks.viewportCoordsToSceneCoords.mockClear()
})

function getRenderedExcalidrawProps(): Record<string, unknown> {
  const renderedContent = reactMocks.render.mock.calls[0]?.[0] as {
    type: (props: unknown) => { props: { children: { props: Record<string, unknown> } } }
    props: unknown
  }
  return renderedContent.type(renderedContent.props).props.children.props
}

describe('mountExcalidrawIsland', () => {
  it('does not fit an empty legacy Board', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const setViewport = vi.fn()
    const api = {
      isDestroyed: false,
      getSceneElements: () => [],
      getSceneElementsIncludingDeleted: () => [],
      getSceneElementsMapIncludingDeleted: () => new Map(),
      getAppState: () => ({
        zoom: { value: 1 }, scrollX: 0, scrollY: 0, width: 800, height: 600, offsetLeft: 0, offsetTop: 0,
      }),
      getViewportOffsets: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
      getFiles: () => ({}),
      setViewport,
      onScrollChange: () => () => {},
    }
    const island = await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en' })
    const props = getRenderedExcalidrawProps()
    ;(props.onExcalidrawAPI as (api: unknown) => void)(api)
    await (props.onInitialize as (api: unknown) => Promise<void>)(api)

    expect(setViewport).not.toHaveBeenCalled()
    island.unmount()
  })

  it('ignores the initial runtime snapshot when it only normalizes persisted defaults', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const onChange = vi.fn()
    const onAssetsChanged = vi.fn()
    const persistedElements = [{ id: 'persisted-element', boundElements: null }]
    const island = await mountExcalidrawIsland({
      container,
      initialScene: { elements: persistedElements, appState: {}, files: {} },
      theme: 'light',
      langCode: 'en',
      onChange,
      onAssetsChanged,
    })
    const handleChange = getRenderedExcalidrawProps().onChange as (
      elements: unknown[],
      appState: Record<string, unknown>,
      files: Record<string, unknown>,
    ) => void

    handleChange(
      [{ id: 'persisted-element', boundElements: [] }],
      { zoom: { value: 1 }, scrollX: 0, scrollY: 0, gridSize: 20, viewBackgroundColor: '#ffffff' },
      {},
    )

    expect(onChange).not.toHaveBeenCalled()
    expect(onAssetsChanged).not.toHaveBeenCalled()

    handleChange(
      [{ id: 'persisted-element', boundElements: [], version: 2 }],
      { zoom: { value: 1 }, scrollX: 0, scrollY: 0, gridSize: 20, viewBackgroundColor: '#ffffff' },
      {},
    )

    expect(onChange).toHaveBeenCalledOnce()
    expect(onAssetsChanged).toHaveBeenCalledOnce()
    island.unmount()
  })

  it('does not treat a same-size initial asset update as a no-op', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const onChange = vi.fn()
    const onAssetsChanged = vi.fn()
    const initialSceneWithImage = {
      elements: [],
      appState: {},
      files: { 'image-1': { version: 1, mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' } },
    }
    const island = await mountExcalidrawIsland({
      container,
      initialScene: initialSceneWithImage,
      theme: 'light',
      langCode: 'en',
      onChange,
      onAssetsChanged,
    })
    const handleChange = getRenderedExcalidrawProps().onChange as (
      elements: unknown[],
      appState: Record<string, unknown>,
      files: Record<string, unknown>,
    ) => void

    handleChange(
      [],
      { zoom: { value: 1 }, scrollX: 0, scrollY: 0, gridSize: 20, viewBackgroundColor: '#ffffff' },
      { 'image-1': { version: 1, mimeType: 'image/png', dataURL: 'data:image/png;base64,BBBB' } },
    )

    expect(onChange).toHaveBeenCalledOnce()
    expect(onAssetsChanged).toHaveBeenCalledOnce()
    island.unmount()
  })

  it('mounts, updates theme without recreating the root, and unmounts idempotently', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const onError = vi.fn()
    const island = await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en', onError })

    expect(reactMocks.createRoot).toHaveBeenCalledWith(container)
    expect(reactMocks.render).toHaveBeenCalledOnce()
    island.update({ theme: 'dark', langCode: 'en' })
    expect(reactMocks.createRoot).toHaveBeenCalledOnce()
    expect(reactMocks.render).toHaveBeenCalledTimes(2)

    island.unmount()
    island.unmount()
    expect(reactMocks.unmount).toHaveBeenCalledOnce()
  })

  it('leaves image file drops available to Excalidraw', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const onError = vi.fn()
    const onAssetsChanged = vi.fn()
    const island = await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en', onError, onAssetsChanged })
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'] } })

    container.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(onError).not.toHaveBeenCalled()
    expect(onAssetsChanged).not.toHaveBeenCalled()

    island.unmount()
    const laterEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(laterEvent, 'dataTransfer', { value: { types: ['Files'] } })
    container.dispatchEvent(laterEvent)
    expect(onAssetsChanged).not.toHaveBeenCalled()
  })

  it('enables the Excalidraw image tool and does not override paste handling', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const onError = vi.fn()
    await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en', onError })

    const renderedContent = reactMocks.render.mock.calls[0][0] as {
      type: (props: unknown) => { props: { children: { props: { onPaste?: unknown; UIOptions?: { tools?: { image?: boolean } } } } } }
      props: unknown
    }
    const renderedBoundary = renderedContent.type(renderedContent.props)

    expect(renderedBoundary.props.children.props.onPaste).toBeUndefined()
    expect(renderedBoundary.props.children.props.UIOptions?.tools?.image).toBe(true)
    expect((renderedBoundary.props.children.props as Record<string, unknown>).aiEnabled).toBe(false)
    expect((renderedBoundary.props.children.props as Record<string, unknown>).renderTopRightUI).toBeUndefined()
    expect(onError).not.toHaveBeenCalled()
  })

  it('connects the Excalidraw API to the official Library handler and return URL', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const onReady = vi.fn()
    await mountExcalidrawIsland({
      container,
      initialScene,
      theme: 'light',
      langCode: 'en',
      libraryReturnUrl: 'https://nuvyn.example/board/board-1',
      onReady,
    })

    const renderedContent = reactMocks.render.mock.calls[0][0] as {
      type: (props: unknown) => { props: { children: { props: Record<string, unknown> } } }
      props: unknown
    }
    const renderedBoundary = renderedContent.type(renderedContent.props)
    const excalidrawProps = renderedBoundary.props.children.props
    const api = {
      id: 'excalidraw-api-1',
      isDestroyed: false,
      getAppState: () => ({
        zoom: { value: 1 }, scrollX: 0, scrollY: 0, width: 800, height: 600, offsetLeft: 0, offsetTop: 0,
      }),
      getSceneElementsIncludingDeleted: () => [],
      getFiles: () => ({}),
      getViewportOffsets: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
    }

    expect(libraryMocks.useHandleLibrary).toHaveBeenCalledWith({
      excalidrawAPI: null,
      adapter: expect.anything(),
    })
    expect(excalidrawProps.libraryReturnUrl).toBe('https://nuvyn.example/board/board-1')
    expect(excalidrawProps.onLibraryChange).toEqual(expect.any(Function))
    ;(excalidrawProps.onExcalidrawAPI as (value: unknown) => void)(api)
    expect(onReady).not.toHaveBeenCalled()
    await (excalidrawProps.onInitialize as (value: unknown) => Promise<void>)(api)
    expect(onReady).toHaveBeenCalledOnce()
  })

  it('bridges runtime BinaryFiles as engine-neutral Blobs before onChange', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const onChange = vi.fn()
    const onAssetsChanged = vi.fn()
    await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en', onChange, onAssetsChanged })

    const renderedContent = reactMocks.render.mock.calls[0][0] as {
      type: (props: unknown) => { props: { children: { props: { onChange: (elements: unknown[], appState: unknown, files: unknown) => void } } } }
      props: unknown
    }
    const renderedBoundary = renderedContent.type(renderedContent.props)
    const file = {
      id: 'engine-file-1',
      dataURL: 'data:image/png;base64,aGk=',
      mimeType: 'image/png',
      created: 1,
    }
    const elements = [{ id: 'shape' }]
    const appState = { zoom: { value: 0.8 } }
    const files = { 'engine-file-1': file }
    renderedBoundary.props.children.props.onChange(elements, appState, files)

    expect(onAssetsChanged).toHaveBeenCalledWith([expect.objectContaining({
      engineFileId: 'engine-file-1',
      mimeType: 'image/png',
      blob: expect.any(Blob),
    })])
    expect(onChange).toHaveBeenCalledWith({ elements, appState, files })
  })

  it('reveals an active element through Excalidraw setViewport without changing the scene', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    Object.defineProperty(container.ownerDocument.defaultView, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    })
    const target = { id: 'target-text', x: 100, y: 40, width: 80, height: 50, isDeleted: false }
    const setViewport = vi.fn()
    const api = {
      isDestroyed: false,
      getSceneElements: () => [target],
      getSceneElementsIncludingDeleted: () => [target],
      getSceneElementsMapIncludingDeleted: () => new Map([[target.id, target]]),
      getAppState: () => ({
        zoom: { value: 1 }, scrollX: 0, scrollY: 0, width: 800, height: 600, offsetLeft: 0, offsetTop: 0,
      }),
      getViewportOffsets: () => ({ left: 20, top: 40, right: 30, bottom: 10 }),
      getFiles: () => ({}),
      setViewport,
      onScrollChange: () => () => {},
    }
    const island = await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en' })
    const props = getRenderedExcalidrawProps()
    ;(props.onExcalidrawAPI as (api: unknown) => void)(api)

    await expect(island.revealSearchElement('target-text', 8)).resolves.toBe('revealed')

    expect(setViewport).toHaveBeenCalledWith({
      target,
      fit: 'none',
      offsets: { ui: true },
      animation: false,
    })
    expect(container.dataset.searchRevealElementId).toBe('target-text')
    expect(JSON.parse(container.dataset.searchRevealGeometry ?? 'null')).toMatchObject({
      elementId: 'target-text',
      target: { left: 100, top: 40, right: 180, bottom: 90 },
      viewport: { left: 20, top: 40, right: 770, bottom: 590 },
    })
    island.unmount()
  })

  it('fits legacy content only when the saved device viewport leaves it outside the visible area', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const element = { id: 'legacy-offscreen', x: 16000, y: -12000, width: 120, height: 80, isDeleted: false }
    const setViewport = vi.fn()
    const api = {
      isDestroyed: false,
      getSceneElements: () => [element],
      getSceneElementsIncludingDeleted: () => [element],
      getSceneElementsMapIncludingDeleted: () => new Map([[element.id, element]]),
      getAppState: () => ({
        zoom: { value: 1 }, scrollX: 0, scrollY: 0, width: 800, height: 600, offsetLeft: 0, offsetTop: 0,
      }),
      getViewportOffsets: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
      getFiles: () => ({}),
      setViewport,
      onScrollChange: () => () => {},
    }
    const island = await mountExcalidrawIsland({
      container,
      initialScene: {
        elements: [element],
        appState: { zoom: 1, scrollX: 0, scrollY: 0 },
        files: {},
      },
      theme: 'light',
      langCode: 'en',
    })
    const props = getRenderedExcalidrawProps()
    ;(props.onExcalidrawAPI as (api: unknown) => void)(api)
    excalidrawMocks.getCommonBounds.mockReturnValueOnce([16000, -12000, 16120, -11920])
    await (props.onInitialize as (api: unknown) => Promise<void>)(api)

    expect(setViewport).toHaveBeenCalledWith({
      target: [element],
      fit: 'scale-down',
      offsets: { ui: true },
      animation: false,
    })
    expect(container.dataset.boardViewport).toBeTruthy()
    island.unmount()
  })

  it('preserves a visible legacy viewport instead of fitting all content', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const element = { id: 'legacy-visible', x: 100, y: 40, width: 80, height: 50, isDeleted: false }
    const distantMain = { id: 'legacy-distant-main', x: 16000, y: -12000, width: 120, height: 80, isDeleted: false }
    const elements = [element, distantMain]
    const setViewport = vi.fn()
    const api = {
      isDestroyed: false,
      getSceneElements: () => elements,
      getSceneElementsIncludingDeleted: () => elements,
      getSceneElementsMapIncludingDeleted: () => new Map(elements.map((item) => [item.id, item])),
      getAppState: () => ({
        zoom: { value: 1 }, scrollX: 12, scrollY: -8, width: 800, height: 600, offsetLeft: 0, offsetTop: 0,
      }),
      getViewportOffsets: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
      getFiles: () => ({}),
      setViewport,
      onScrollChange: () => () => {},
    }
    const island = await mountExcalidrawIsland({
      container,
      initialScene: {
        elements,
        appState: { zoom: 1, scrollX: 12, scrollY: -8 },
        files: {},
      },
      theme: 'light',
      langCode: 'en',
    })
    const props = getRenderedExcalidrawProps()
    ;(props.onExcalidrawAPI as (api: unknown) => void)(api)
    await (props.onInitialize as (api: unknown) => Promise<void>)(api)

    expect(setViewport).not.toHaveBeenCalled()
    expect(excalidrawMocks.getCommonBounds).toHaveBeenCalledOnce()
    island.unmount()
  })

  it('filters search-only viewport changes but keeps real edits and later manual navigation persistent', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    Object.defineProperty(container.ownerDocument.defaultView, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    })
    const elements = [{ id: 'target-text', version: 1 }]
    const files = {}
    const originalViewport = { zoom: { value: 1 }, scrollX: 12, scrollY: -8 }
    let appState = {
      ...originalViewport,
      width: 800,
      height: 600,
      offsetLeft: 0,
      offsetTop: 0,
      gridSize: 20,
      viewBackgroundColor: '#ffffff',
    }
    const scrollSubscription: { listener: (() => void) | null } = { listener: null }
    const api = {
      isDestroyed: false,
      getSceneElements: () => elements,
      getSceneElementsIncludingDeleted: () => elements,
      getSceneElementsMapIncludingDeleted: () => new Map([[elements[0]!.id, elements[0]]]),
      getAppState: () => appState,
      getViewportOffsets: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
      getFiles: () => files,
      setViewport: vi.fn(),
      onScrollChange: (callback: () => void) => {
        scrollSubscription.listener = callback
        return () => { scrollSubscription.listener = null }
      },
    }
    const onChange = vi.fn()
    const onAssetsChanged = vi.fn()
    const island = await mountExcalidrawIsland({
      container,
      initialScene: {
        elements,
        appState: originalViewport,
        files,
      },
      theme: 'light',
      langCode: 'en',
      onChange,
      onAssetsChanged,
    })
    const props = getRenderedExcalidrawProps()
    ;(props.onExcalidrawAPI as (api: unknown) => void)(api)
    await (props.onInitialize as (api: unknown) => Promise<void>)(api)
    await island.revealSearchElement('target-text', 12)
    const handleChange = props.onChange as (elements: unknown[], appState: Record<string, unknown>, files: unknown) => void
    const searchViewport = { zoom: { value: 0.7 }, scrollX: 510, scrollY: -240, gridSize: 20, viewBackgroundColor: '#ffffff' }

    handleChange(elements, searchViewport, files)
    expect(onChange).not.toHaveBeenCalled()
    expect(onAssetsChanged).not.toHaveBeenCalled()

    appState = { ...appState, ...searchViewport }
    await island.revealSearchElement('target-text', 14)

    const editedElements = [{ id: 'target-text', version: 2 }]
    handleChange(editedElements, searchViewport, files)
    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ elements: editedElements }))
    expect(onChange.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      appState: expect.objectContaining(originalViewport),
    }))
    expect(onAssetsChanged).toHaveBeenCalledOnce()

    container.dispatchEvent(new Event('wheel'))
    const manualViewport = { zoom: { value: 0.55 }, scrollX: 550, scrollY: -260, gridSize: 20, viewBackgroundColor: '#ffffff' }
    appState = { ...appState, ...manualViewport }
    handleChange(editedElements, manualViewport, files)

    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange.mock.calls[1]?.[0]).toEqual(expect.objectContaining({
      appState: expect.objectContaining(manualViewport),
      viewport: expect.objectContaining({ zoom: 0.55 }),
    }))
    scrollSubscription.listener?.()
    island.unmount()
  })

  it('applies only the latest reveal request while the Excalidraw API is pending', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const targets = [
      { id: 'older-target', x: 100, y: 40, width: 80, height: 50, isDeleted: false },
      { id: 'latest-target', x: 200, y: 80, width: 90, height: 55, isDeleted: false },
    ]
    const setViewport = vi.fn()
    const api = {
      isDestroyed: false,
      getSceneElements: () => targets,
      getSceneElementsIncludingDeleted: () => targets,
      getSceneElementsMapIncludingDeleted: () => new Map(targets.map((target) => [target.id, target])),
      getAppState: () => ({
        zoom: { value: 1 }, scrollX: 0, scrollY: 0, width: 800, height: 600, offsetLeft: 0, offsetTop: 0,
      }),
      getViewportOffsets: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
      getFiles: () => ({}),
      setViewport,
      onScrollChange: () => () => {},
    }
    const island = await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en' })
    const firstReveal = island.revealSearchElement('older-target', 20)
    const latestReveal = island.revealSearchElement('latest-target', 21)
    ;(getRenderedExcalidrawProps().onExcalidrawAPI as (api: unknown) => void)(api)

    await expect(firstReveal).resolves.toBe('stale')
    await expect(latestReveal).resolves.toBe('revealed')
    expect(setViewport).toHaveBeenCalledOnce()
    expect(setViewport).toHaveBeenCalledWith(expect.objectContaining({ target: targets[1] }))
    expect(container.dataset.searchRevealElementId).toBe('latest-target')
    island.unmount()
  })

  it('safely ignores deleted or missing search targets', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const setViewport = vi.fn()
    const api = {
      isDestroyed: false,
      getSceneElements: () => [],
      getSceneElementsIncludingDeleted: () => [],
      getSceneElementsMapIncludingDeleted: () => new Map(),
      getAppState: () => ({
        zoom: { value: 1 }, scrollX: 0, scrollY: 0, width: 800, height: 600, offsetLeft: 0, offsetTop: 0,
      }),
      getViewportOffsets: () => ({ left: 0, top: 0, right: 0, bottom: 0 }),
      getFiles: () => ({}),
      setViewport,
      onScrollChange: () => () => {},
    }
    const island = await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en' })
    ;(getRenderedExcalidrawProps().onExcalidrawAPI as (api: unknown) => void)(api)

    await expect(island.revealSearchElement('deleted-text', 13)).resolves.toBe('missing')

    expect(setViewport).not.toHaveBeenCalled()
    expect(container.dataset.searchRevealElementId).toBe('deleted-text')
    expect(container.dataset.searchRevealGeometry).toBeUndefined()
    island.unmount()
  })

  it('inserts a saved SVG material through the official Excalidraw scene API', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const island = await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en' })
    const renderedContent = reactMocks.render.mock.calls[0][0] as {
      type: (props: unknown) => { props: { children: { props: Record<string, unknown> } } }
      props: unknown
    }
    const renderedBoundary = renderedContent.type(renderedContent.props)
    const excalidrawProps = renderedBoundary.props.children.props
    const api = {
      isDestroyed: false,
      getAppState: () => ({
        zoom: { value: 1 },
        width: 800,
        height: 600,
        offsetLeft: 0,
        offsetTop: 0,
      }),
      getSceneElementsIncludingDeleted: () => [{ id: 'existing-element' }],
      addFiles: vi.fn(),
      updateScene: vi.fn(),
    }
    ;(excalidrawProps.onExcalidrawAPI as (value: unknown) => void)(api)

    await island.insertSvgMaterial({
      id: 'material-1',
      name: 'Arrow',
      kind: 'svg',
      svg: '<svg viewBox="0 0 16 16"><path d="M0 8h16" /></svg>',
      archived: false,
      createdAt: 1,
      updatedAt: 1,
    })

    expect(excalidrawMocks.viewportCoordsToSceneCoords).toHaveBeenCalledOnce()
    expect(excalidrawMocks.convertToExcalidrawElements).toHaveBeenCalledWith([
      expect.objectContaining({
        type: 'image',
        fileId: expect.any(String),
        status: 'saved',
      }),
    ], { regenerateIds: true })
    expect(api.addFiles).toHaveBeenCalledWith([
      expect.objectContaining({
        mimeType: 'image/svg+xml',
        dataURL: expect.stringMatching(/^data:image\/svg\+xml;base64,/),
      }),
    ])
    expect(api.updateScene).toHaveBeenCalledWith({
      elements: [{ id: 'existing-element' }, { id: 'material-image-1' }],
      appState: { selectedElementIds: { 'material-image-1': true } },
      captureUpdate: 'IMMEDIATELY',
    })
  })

  it('accepts only unitless and px SVG dimensions', () => {
    const attributes = [
      'width="24"',
      'width="24px"',
      'width="24PX"',
      'width="24.5"',
      'width=" 24 px "',
    ]
    expect(attributes.map((value) => numericSvgAttribute(value, 'width'))).toEqual([24, 24, 24, 24.5, 24])

    for (const value of ['100%', '2em', '2rem', '24pt', '1in', '10vw', 'auto', 'calc(100% - 1px)', '0', '-10', 'abc']) {
      expect(numericSvgAttribute(`width="${value}"`, 'width')).toBeNull()
    }
  })

  it.each([
    [makeSvg('width="400" height="200"'), { width: 400, height: 200 }],
    [makeSvg('width="400px" height="200px"'), { width: 400, height: 200 }],
    [makeSvg('viewBox="0 0 400 200"'), { width: 400, height: 200 }],
    [makeSvg('width="100%" height="100%" viewBox="0 0 400 200"'), { width: 400, height: 200 }],
    [makeSvg('width="2em" height="1em" viewBox="0 0 400 200"'), { width: 400, height: 200 }],
    [makeSvg('width="24pt" height="12pt" viewBox="0 0 400 200"'), { width: 400, height: 200 }],
    [makeSvg('width="300" height="100%" viewBox="0 0 400 200"'), { width: 300, height: 150 }],
    [makeSvg('width="100%" height="150" viewBox="0 0 400 200"'), { width: 300, height: 150 }],
    [makeSvg('width="100%" height="100%"'), { width: 320, height: 240 }],
    [makeSvg('width="0" height="-10" viewBox="0 0 400 200"'), { width: 400, height: 200 }],
  ])('resolves SVG intrinsic dimensions for %s', (svg, expected) => {
    expect(svgIntrinsicDimensions(svg)).toEqual(expected)
  })

  it('preserves the viewBox aspect ratio for relative-unit material insertion', async () => {
    reactMocks.createRoot.mockReturnValue({ render: reactMocks.render, unmount: reactMocks.unmount })
    const container = document.createElement('div')
    const island = await mountExcalidrawIsland({ container, initialScene, theme: 'light', langCode: 'en' })
    const renderedContent = reactMocks.render.mock.calls[0][0] as {
      type: (props: unknown) => { props: { children: { props: Record<string, unknown> } } }
      props: unknown
    }
    const renderedBoundary = renderedContent.type(renderedContent.props)
    const excalidrawProps = renderedBoundary.props.children.props
    const api = {
      isDestroyed: false,
      getAppState: () => ({
        zoom: { value: 1 },
        width: 800,
        height: 600,
        offsetLeft: 0,
        offsetTop: 0,
      }),
      getSceneElementsIncludingDeleted: () => [],
      addFiles: vi.fn(),
      updateScene: vi.fn(),
    }
    ;(excalidrawProps.onExcalidrawAPI as (value: unknown) => void)(api)

    await island.insertSvgMaterial({
      id: 'material-relative-units',
      name: 'Relative units',
      kind: 'svg',
      svg: makeSvg('width="100%" height="100%" viewBox="0 0 400 200"', '<rect width="400" height="200" />'),
      archived: false,
      createdAt: 1,
      updatedAt: 1,
    })

    const latestCall = excalidrawMocks.convertToExcalidrawElements.mock.calls[0] as unknown as [Array<{ width: number; height: number }>]
    const [imageInput] = latestCall[0]
    expect(imageInput!.width / imageInput!.height).toBe(2)
  })
})
