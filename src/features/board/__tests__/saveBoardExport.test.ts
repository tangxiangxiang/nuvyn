// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as browserFiles from '../boardExport'
import { excalidrawAdapter } from '../engine/excalidrawAdapter'
import type { ExcalidrawRuntimeScene } from '../engine/types'
import { saveBoardExport } from '../saveBoardExport'

const scene: ExcalidrawRuntimeScene = { elements: [], appState: {}, files: {} }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept) => { resolve = accept })
  return { promise, resolve }
}

afterEach(() => vi.restoreAllMocks())

describe('saveBoardExport', () => {
  it('opens the native picker before serialization settles and preserves the original name and blob', async () => {
    const output = deferred<Blob>()
    const blob = new Blob(['{"type":"excalidraw"}'], { type: 'application/vnd.excalidraw+json' })
    const validate = vi.spyOn(excalidrawAdapter, 'validateNativeExport').mockImplementation(() => {})
    const write = vi.fn().mockResolvedValue('saved')
    const prompt = vi.spyOn(browserFiles, 'beginExcalidrawFileSave').mockReturnValue(write)
    const serialize = vi.spyOn(excalidrawAdapter, 'exportExcalidraw').mockReturnValue(output.promise)
    let title = 'Original / drawing'
    const exportDone = saveBoardExport(scene, 'excalidraw', () => title)
    expect(validate).toHaveBeenCalledWith(scene)
    expect(prompt).toHaveBeenCalledWith('Original drawing.excalidraw')
    expect(serialize).toHaveBeenCalledWith(scene)
    expect(validate).toHaveBeenCalledBefore(prompt)
    expect(prompt).toHaveBeenCalledBefore(serialize)
    expect(write).not.toHaveBeenCalled()
    title = 'Other drawing'
    output.resolve(blob)
    await exportDone
    expect(write).toHaveBeenCalledExactlyOnceWith(blob)
  })

  it('validates before opening the picker and propagates native validation errors', async () => {
    const invalid = new Error('Asset is not ready')
    vi.spyOn(excalidrawAdapter, 'validateNativeExport').mockImplementation(() => { throw invalid })
    const picker = vi.spyOn(browserFiles, 'beginExcalidrawFileSave')
    const serialize = vi.spyOn(excalidrawAdapter, 'exportExcalidraw')
    await expect(saveBoardExport(scene, 'excalidraw', () => 'Drawing')).rejects.toBe(invalid)
    expect(picker).not.toHaveBeenCalled()
    expect(serialize).not.toHaveBeenCalled()
  })

  it('keeps cancellation a no-op for native saves', async () => {
    vi.spyOn(excalidrawAdapter, 'validateNativeExport').mockImplementation(() => {})
    vi.spyOn(excalidrawAdapter, 'exportExcalidraw').mockResolvedValue(new Blob())
    vi.spyOn(browserFiles, 'beginExcalidrawFileSave').mockReturnValue(vi.fn().mockResolvedValue('cancelled'))
    const download = vi.spyOn(browserFiles, 'downloadBoardBlob')
    await expect(saveBoardExport(scene, 'excalidraw', () => 'Drawing')).resolves.toBeUndefined()
    expect(download).not.toHaveBeenCalled()
  })

  it('uses one accepted snapshot and passes through the PNG blob', async () => {
    const output = deferred<Blob>()
    const png = new Blob(['image'], { type: 'image/png' })
    const render = vi.spyOn(excalidrawAdapter, 'exportPng').mockReturnValue(output.promise)
    const download = vi.spyOn(browserFiles, 'downloadBoardBlob').mockImplementation(() => {})
    const readTitle = vi.fn(() => 'Drawing')
    const exportDone = saveBoardExport(scene, 'png', readTitle)
    expect(render).toHaveBeenCalledExactlyOnceWith(scene)
    expect(readTitle).not.toHaveBeenCalled()
    output.resolve(png)
    await exportDone
    expect(download).toHaveBeenCalledExactlyOnceWith(png, 'Drawing.png')
  })

  it('downloads exact SVG text with the existing encoding and title', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><title>白板</title></svg>'
    const render = vi.spyOn(excalidrawAdapter, 'exportSvg').mockResolvedValue(svg)
    const download = vi.spyOn(browserFiles, 'downloadBoardBlob').mockImplementation(() => {})
    await saveBoardExport(scene, 'svg', () => 'Drawing')
    expect(render).toHaveBeenCalledExactlyOnceWith(scene)
    expect(download).toHaveBeenCalledOnce()
    const [blob, filename] = download.mock.calls[0]!
    expect(blob.type).toBe('image/svg+xml;charset=utf-8')
    expect(filename).toBe('Drawing.svg')
    await expect(new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob)
    })).resolves.toBe(svg)
  })

  it('does not initiate a download when serialization rejects', async () => {
    const failure = new Error('Cannot render')
    vi.spyOn(excalidrawAdapter, 'exportSvg').mockRejectedValue(failure)
    const download = vi.spyOn(browserFiles, 'downloadBoardBlob')
    await expect(saveBoardExport(scene, 'svg', () => 'Drawing')).rejects.toBe(failure)
    expect(download).not.toHaveBeenCalled()
  })
})
