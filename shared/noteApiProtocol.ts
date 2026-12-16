export interface PostSummary {
  path: string            // e.g. "hello-world" or "notes/draft" or "archive/2024/old" — relative to src/content/, no implicit prefix
  title: string
  /** Database creation date (YYYY-MM-DD, UTC), with legacy Frontmatter fallback. */
  created: string
  /** Database update date formatted as YYYY-MM-DD, with file mtime fallback. */
  updated: string
  tags: string[]
  /** Only canonical managed Diary summaries expose this field. */
  mood?: string | null
  /** Current SQLite metadata version, when supplied by a bulk summary. */
  metadataUpdatedAt?: number
  documentId?: string
  /** Effective hiding for discovery; not an access restriction. */
  hidden?: boolean
  summary?: string
  size: number
  mtime: number
  updatedReferences?: Array<{ path: string; raw: string; mtime: number }>
}

export const NOTE_DELETE_REVISION_HEADER = 'x-nuvyn-note-delete-revision'
export const NOTE_DELETE_ATTACHMENTS_HEADER = 'x-nuvyn-note-delete-attachments'

export interface NoteDeletePreview {
  revision: string
  hasAttachments: boolean
}

export interface NoteDeleteResult {
  ok: true
  attachments?: { recycled: number; retained: number; failed: number; unverified?: boolean }
}

export interface SavePostResult {
  ok: true
  raw: string
  post: PostSummary
}

export type TreeNode =
  | { kind: 'file';   name: string; path: string; title: string; mtime: number; hidden?: boolean }
  | { kind: 'folder'; name: string; path: string; children: TreeNode[]; hidden?: boolean }

export interface PostDetail {
  path: string
  raw: string
  /** Markdown body with the frontmatter block stripped. Used by the
   *  client-side full-text search (primeBody) and by the preview pane —
   *  the raw field is what gets written back on save. */
  content: string
  frontmatter: Record<string, unknown>
  metadata?: DocumentMetadata
  size: number
  mtime: number
}

export interface DocumentMetadata {
  id: string
  path: string
  title: string
  summary: string
  tags: string[]
  mood: string | null
  createdAt: number
  updatedAt: number
}
