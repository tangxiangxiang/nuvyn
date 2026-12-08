// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beginExcalidrawFileSave,
  boardExportFilename,
  downloadBoardBlob,
  sanitizeBoardExportFilename,
} from '../boardExport'

describe('board export helpers', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('sanitizes path and control characters without allowing an empty filename', () => {
    expect(sanitizeBoardExportFilename('  My / Board:*?  ')).toBe('My Board')
    expect(sanitizeBoardExportFilename('/\\:*?"<>|\u0000...')).toBe('Untitled Board')
    expect(boardExportFilename('A\\B: C.', 'png')).toBe('A B C.png')
    expect(boardExportFilename('', 'svg')).toBe('Untitled Board.svg')
    expect(boardExportFilename('系统架构设计', 'excalidraw')).toBe('系统架构设计.excalidraw')
  })

  it('uses the native file picker for a self-contained Excalidraw export', async () => {
    const blob = new Blob(['native scene'], { type: 'application/vnd.excalidraw+json' })
    const write = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const createWritable = vi.fn(async () => ({ write, close }))
    const showSaveFilePicker = vi.fn(async () => ({ createWritable }))
    const save = beginExcalidrawFileSave('系统架构设计.excalidraw', { showSaveFilePicker })

    expect(showSaveFilePicker).toHaveBeenCalledWith({
      suggestedName: '系统架构设计.excalidraw',
      types: [{
        description: 'Excalidraw drawing',
        accept: { 'application/vnd.excalidraw+json': ['.excalidraw'] },
      }],
    })
    await expect(save(blob)).resolves.toBe('saved')
    expect(write).toHaveBeenCalledWith(blob)
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['write', 'close'] as const)('aborts the native writable when %s rejects', async (step) => {
    const failure = new Error('Could not write file')
    const writable = {
      write: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
    }
    writable[step].mockRejectedValueOnce(failure)
    const save = beginExcalidrawFileSave('Board.excalidraw', {
      showSaveFilePicker: async () => ({ createWritable: async () => writable }),
    })
    await expect(save(new Blob(['native scene']))).rejects.toBe(failure)
    expect(writable.abort).toHaveBeenCalledExactlyOnceWith(failure)
    if (step === 'write') expect(writable.close).not.toHaveBeenCalled()
  })

  it('treats native save dialog cancellation as a normal outcome', async () => {
    const cancellation = Object.assign(new Error('cancelled'), { name: 'AbortError' })
    const showSaveFilePicker = vi.fn(async () => { throw cancellation })
    const save = beginExcalidrawFileSave('Board.excalidraw', { showSaveFilePicker })

    await expect(save(new Blob(['native scene']))).resolves.toBe('cancelled')
  })

  it('falls back to a normal file download when the native picker is unavailable', async () => {
    const createObjectURLDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    const revokeObjectURLDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
    const createObjectURL = vi.fn(() => 'blob:excalidraw-fallback')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('Fallback.excalidraw')
    })

    try {
      const save = beginExcalidrawFileSave('Fallback.excalidraw', {})
      await expect(save(new Blob(['native scene']))).resolves.toBe('saved')
      expect(createObjectURL).toHaveBeenCalledOnce()
      expect(click).toHaveBeenCalledOnce()
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:excalidraw-fallback')
    } finally {
      click.mockRestore()
      if (createObjectURLDescriptor) Object.defineProperty(URL, 'createObjectURL', createObjectURLDescriptor)
      else Reflect.deleteProperty(URL, 'createObjectURL')
      if (revokeObjectURLDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeObjectURLDescriptor)
      else Reflect.deleteProperty(URL, 'revokeObjectURL')
    }
  })

  it('clicks a browser download and always revokes its object URL', () => {
    const objectUrlApi = {
      createObjectURL: vi.fn(() => 'blob:board-export'),
      revokeObjectURL: vi.fn(),
    }
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    downloadBoardBlob(new Blob(['png'], { type: 'image/png' }), 'Board.png', objectUrlApi)

    expect(objectUrlApi.createObjectURL).toHaveBeenCalledOnce()
    expect(click).toHaveBeenCalledOnce()
    expect(objectUrlApi.revokeObjectURL).toHaveBeenCalledWith('blob:board-export')
    expect(document.querySelector('a[download="Board.png"]')).toBeNull()
    click.mockRestore()
  })

  it('revokes an object URL even when the anchor click throws', () => {
    const objectUrlApi = {
      createObjectURL: vi.fn(() => 'blob:failed-export'),
      revokeObjectURL: vi.fn(),
    }
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('browser refused download')
    })

    expect(() => downloadBoardBlob(new Blob(['svg']), 'Board.svg', objectUrlApi)).toThrow('browser refused download')
    expect(objectUrlApi.revokeObjectURL).toHaveBeenCalledWith('blob:failed-export')
    expect(document.querySelector('a')).toBeNull()
    click.mockRestore()
  })
})
