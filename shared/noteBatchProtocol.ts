export interface NoteBatchEntry {
  path: string
  kind: 'file' | 'folder'
}

/** A folder covers its descendants, but not a same-named sibling Markdown file. */
export function normalizeNoteBatchEntries(entries: readonly NoteBatchEntry[]): NoteBatchEntry[] {
  const unique = [...new Map(entries.map(entry => [entry.kind + ':' + entry.path, entry])).values()]
  const folders = new Set(unique.filter(entry => entry.kind === 'folder').map(entry => entry.path))
  return unique.filter(entry => {
    const parts = entry.path.split('/')
    while (parts.length > 1) {
      parts.pop()
      if (folders.has(parts.join('/'))) return false
    }
    return true
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.kind.localeCompare(b.kind))
}
