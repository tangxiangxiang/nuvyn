import {
  beginExcalidrawFileSave,
  boardExportFilename,
  downloadBoardBlob,
  type BoardExportFormat,
} from './boardExport'
import { excalidrawAdapter } from './engine/excalidrawAdapter'
import type { ExcalidrawRuntimeScene } from './engine/types'

/**
 * Writes one snapshot using the title captured by the caller. This does not acquire an editor,
 * prepare a persistent save, or mutate the snapshot.
 */
export async function saveBoardExport(
  scene: ExcalidrawRuntimeScene,
  format: BoardExportFormat,
  title: string,
): Promise<void> {
  if (format === 'excalidraw') {
    excalidrawAdapter.validateNativeExport(scene)
    // Open the native picker during the initiating click, before serialization.
    const saveFile = beginExcalidrawFileSave(boardExportFilename(title, format))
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
  downloadBoardBlob(blob, boardExportFilename(title, format))
}
