import { isAssetId } from '../../shared/assetProtocol'
import type { ManagedAttachment } from '../../shared/attachmentProtocol'

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = bytes / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: size >= 10 ? 1 : 2 }).format(size)} ${units[unit]}`
}

/** A display choice only; the original name and resource identity stay intact. */
export function meaningfulAttachmentName(item: ManagedAttachment): string | undefined {
  const name = item.displayName?.trim()
  return name && !isAssetId(name.replace(/\.[^./]+$/u, '')) ? name : undefined
}

export function attachmentFormatLabel(item: Partial<Pick<ManagedAttachment, 'displayName' | 'mimeType'>>): string | undefined {
  const extension = /\.([a-z0-9]{1,8})$/iu.exec(item.displayName ?? '')?.[1]
  const subtype = item.mimeType?.split('/')[1]?.split(/[+;]/u)[0]
  const label = extension || (subtype && /^[a-z0-9]{1,8}$/iu.test(subtype) ? subtype : null)
  return label ? label.toUpperCase() : undefined
}
