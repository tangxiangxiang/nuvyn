import { classifyDiaryPath } from './diaryProtocol.js'

export const NOTE_IMPORT_LIMITS = {
  fileBytes: 2 * 1024 * 1024,
  files: 50,
  totalBytes: 16 * 1024 * 1024,
  previewMs: 5 * 60_000,
  executionMs: 60_000,
} as const

export const NOTE_BUNDLE_UPLOAD_BYTES = 64 * 1024 * 1024 + 256 * 1024

export interface NoteBundlePreview {
  token: string | null
  folder: string
  strategy: NoteImportStrategy
  title: string
  conflict: boolean
  skipped: boolean
  entryPath: string | null
  projectFolder?: string
  directoryCount?: number
  documentCount: number
  resourceCount: number
  externalImages: number
  missingNavigation: number
  degradedNavigation: number
}

export type NoteImportStrategy = 'keep-both' | 'skip'
export type NoteImportIssue = 'invalid-name' | 'unsupported-format' | 'invalid-text' | 'frontmatter-limit' | 'unsupported-frontmatter' | 'too-large'
export type NoteImportWarning = 'metadata' | 'ambiguous-reference' | 'skipped-reference' | 'unmapped-reference' | 'local-resources'

export interface NoteImportEntry {
  name: string
  size: number
  hash: string
  normalizedName: string | null
  path: string | null
  title: string | null
  conflict: boolean
  issue?: NoteImportIssue
  warnings: NoteImportWarning[]
}

export interface NoteImportPreview {
  token: string | null
  folder: string
  strategy: NoteImportStrategy
  entries: NoteImportEntry[]
  createCount: number
  skipCount: number
  bundle?: Omit<NoteBundlePreview, 'token' | 'folder' | 'strategy'>
}

export interface NoteImportResult {
  projectFolder?: string
  projectSkipped?: boolean
  paths: string[]
  skipped: number
  resourceCount?: number
  degradedNavigation?: number
  warnings: NoteImportWarning[]
}

export function noteImportFilenameIssue(name: string): NoteImportIssue | undefined {
  if (name.length > 255 || /^[.\s]|[\\/:\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(name)) return 'invalid-name'
  if (!/\.md$/iu.test(name)) return 'unsupported-format'
  if (!name.slice(0, -3).trim()) return 'invalid-name'
}

/** These Vault namespaces are owned by Diary or the attachment store. */
export function isNoteImportNamespace(folder: string): boolean {
  return classifyDiaryPath(folder) === 'outside' && folder !== 'attachments' && !folder.startsWith('attachments/')
}

/** Optional error details. Resource identifies a ZIP entry, not a Vault/host path. */
export interface NoteBundleIssue {
  kind: 'svg' | 'raster' | 'integrity'
  resource: string
  attribute?: string
}
