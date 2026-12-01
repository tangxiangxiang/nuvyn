export type BoardExportFormat = 'png' | 'svg' | 'excalidraw'

const EXCALIDRAW_MIME_TYPE = 'application/vnd.excalidraw+json'

const INVALID_FILENAME_CHARACTERS = /[\\/:*?"<>|]+/g
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]+/g

export function sanitizeBoardExportFilename(title: string): string {
  const sanitized = title
    .replace(CONTROL_CHARACTERS, ' ')
    .replace(INVALID_FILENAME_CHARACTERS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
    .trim()
  return sanitized || 'Untitled Board'
}

export function boardExportFilename(title: string, format: BoardExportFormat): string {
  return `${sanitizeBoardExportFilename(title)}.${format}`
}

export interface ObjectUrlApi {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
}

export function downloadBoardBlob(
  blob: Blob,
  filename: string,
  objectUrlApi: ObjectUrlApi = URL,
): void {
  const objectUrl = objectUrlApi.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  anchor.rel = 'noopener'
  anchor.hidden = true
  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    objectUrlApi.revokeObjectURL(objectUrl)
  }
}

export interface BoardExportWritable {
  write(blob: Blob): Promise<void>
  close(): Promise<void>
  abort?(reason?: unknown): Promise<void>
}

export interface BoardExportFileHandle {
  createWritable(): Promise<BoardExportWritable>
}

export interface BoardSaveFilePicker {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types: Array<{
      description: string
      accept: Record<string, string[]>
    }>
  }) => Promise<BoardExportFileHandle>
}

function isAbortError(error: unknown): boolean {
  return error !== null
    && typeof error === 'object'
    && 'name' in error
    && error.name === 'AbortError'
}

/**
 * Starts the browser's native save prompt immediately, while the menu click
 * still carries user activation. Call the returned writer after serialization
 * completes; browsers without the File System Access API use a normal download.
 */
export function beginExcalidrawFileSave(
  filename: string,
  pickerApi: BoardSaveFilePicker = globalThis as BoardSaveFilePicker,
): (blob: Blob) => Promise<'saved' | 'cancelled'> {
  const picker = pickerApi.showSaveFilePicker
  if (!picker) {
    return async (blob) => {
      downloadBoardBlob(blob, filename)
      return 'saved'
    }
  }

  let pendingHandle: Promise<BoardExportFileHandle>
  try {
    pendingHandle = Promise.resolve(picker.call(pickerApi, {
      suggestedName: filename,
      types: [{
        description: 'Excalidraw drawing',
        accept: { [EXCALIDRAW_MIME_TYPE]: ['.excalidraw'] },
      }],
    }))
  } catch (error) {
    pendingHandle = Promise.reject(error)
  }
  const settledHandle = pendingHandle.then(
    (handle) => ({ handle }),
    (error: unknown) => ({ error }),
  )

  return async (blob) => {
    const result = await settledHandle
    if ('error' in result) {
      if (isAbortError(result.error)) return 'cancelled'
      throw result.error
    }

    const writable = await result.handle.createWritable()
    try {
      await writable.write(blob)
      await writable.close()
      return 'saved'
    } catch (error) {
      await Promise.resolve(writable.abort?.(error)).catch(() => {})
      throw error
    }
  }
}
