import { isAssetId } from '../../shared/assetProtocol.js'
import { NOTE_IMAGE_FORMATS } from '../../shared/noteImageProtocol.js'

export function managedNoteImage(resourcePath: string): { id: string; mimeType: string } | null {
  const match = /^attachments\/images\/([a-f0-9-]+)(\.[a-z]+)$/u.exec(resourcePath)
  if (!match || !isAssetId(match[1]!)) return null
  const format = NOTE_IMAGE_FORMATS.find((item) => item.extension === match[2])
  return format ? { id: match[1]!, mimeType: format.mimeType } : null
}
