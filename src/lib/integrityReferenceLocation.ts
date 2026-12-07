import type { ReferenceLocation } from '../../shared/knowledgeIntegrity'
import { parseDoc } from '../../shared/markdown/frontmatter'

/** Offsets refer to LF-normalized editor text. Once a Note changes, only
 * relocate an unambiguous literal occurrence in its Markdown body. */
export function findIntegrityReferenceOffset(raw: string, source: ReferenceLocation, identical: boolean): number | null {
  if (!source.raw.trim()) return null
  const firstBodyOffset = raw.length - parseDoc(raw).content.length
  if (identical) {
    let start = 0
    for (let line = 1; line < source.line; line += 1) {
      const newline = raw.indexOf('\n', start)
      if (newline === -1) return null
      start = newline + 1
    }
    const column = (source.column ?? 1) - 1
    if (start + column >= firstBodyOffset && raw.startsWith(source.raw, start + column)) return start + column
  }
  const found = raw.indexOf(source.raw, firstBodyOffset)
  return found >= 0 && raw.indexOf(source.raw, found + 1) === -1 ? found : null
}
