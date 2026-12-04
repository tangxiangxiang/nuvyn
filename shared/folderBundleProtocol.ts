export interface FolderBundleMetadata {
  title: string
  tags: string[]
  summary: string
  createdAt?: number
  updatedAt?: number
}

export interface FolderBundleInventory {
  sourceFolder: string
  directories: string[]
  documents: Array<{
    path: string
    raw: string
    metadata?: FolderBundleMetadata
    /** Session-local aliases in this inventory, not portable IDs or path exemptions. */
    importOrigin?: { group: number; role: 'member' | 'include' }
  }>
  resources: Array<{ path: string; kind: 'snippet' | 'image' }>
  excludedFiles: string[]
  notePaths: string[]
}

/** Hidden and credential-shaped paths are not part of a portable Note project. */
export function isFolderBundleExcludedPath(path: string): boolean {
  return path.split('/').some(segment => segment.includes('.nuvyn-') || /^(?:\.|(?:credentials?|secrets?|passwords?|private[-_]?keys?|id_(?:rsa|ed25519)|tokens?|env|config(?:uration)?|settings)(?:[.\-_]|$))/iu.test(segment)
    || /^(?:docker-compose|application(?:-[a-z0-9-]+)?|appsettings(?:[.-][a-z0-9-]+)?|compose)\.(?:json|ya?ml|toml|xml)$/iu.test(segment)
    || /\.(?:pem|key|p12|pfx|sqlite3?|db)(?:$|[-.])/iu.test(segment))
}
