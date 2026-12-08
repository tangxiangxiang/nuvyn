import {
  beginExcalidrawFileSave,
  boardExportFilename,
  downloadBoardBlob,
  type BoardExportFormat,
} from './boardExport'
import { excalidrawAdapter } from './engine/excalidrawAdapter'
import type { ExcalidrawRuntimeScene } from './engine/types'

/**
 * Writes one snapshot chosen by the caller. This does not acquire an editor,
 * prepare a persistent save, or mutate the snapshot.
 */
export async function saveBoardExport(
  scene: ExcalidrawRuntimeScene,
  format: BoardExportFormat,
  readTitle: () => string,
): Promise<void> {
  if (format === 'excalidraw') {
    excalidrawAdapter.validateNativeExport(scene)
    // Open the native picker during the initiating click, before serialization.
    const saveFile = beginExcalidrawFileSave(boardExportFilename(readTitle(), format))
    const blob = await excalidrawAdapter.exportExcalidraw(scene)
    await saveFile(blob)
    return
  }

  const output = format === 'png'
    ? await excalidrawAdapter.exportPng(scene)
    : await excalidrawAdapter.exportSvg(scene)
  const blob = typeof output === 'string'
    ? new Blob([output], { type: 'image/svg+xml;charset=utf-8' })
    : output
  // The existing download path resolves its title when the bytes are ready.
  downloadBoardBlob(blob, boardExportFilename(readTitle(), format))
}
