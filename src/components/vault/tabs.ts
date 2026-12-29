import type { PostDetail } from '../../lib/api'
import type { DocumentSavePresentation } from '../../composables/vault/editor-tabs/savePresentation'
import type { SaveStatus, ExternalChangeKind } from '../../../shared/noteEditorState'
export type { SaveStatus, ExternalChangeKind } from '../../../shared/noteEditorState'
export type TabMode = 'preview' | 'pinned'

export interface OpenPostOptions {
  refresh?: boolean
  /** Body already checked by the authenticated route lookup. */
  routePost?: PostDetail
  /** The router already owns this browser history entry. */
  fromRoute?: boolean
  mode?: TabMode
  /** Explicit tree open may keep the preview slot while pinning its target. */
  reusePreview?: boolean
  /** Navigation authority, checked after preparing a preview replacement. */
  isCurrent?: () => boolean
}

export interface Tab {
  path: string
  /** Absent on legacy/special-workspace documents; treated as pinned. */
  mode?: TabMode
  /** Stable server metadata identity. Draft persistence must not substitute path. */
  documentId?: string | null
  title: string
  raw: string
  originalRaw: string
  revision: number
  savedRevision: number
  savingRevision: number | null
  saveStatus: SaveStatus
  error: string | null
  loadError: string | null
  loading: boolean
  externalRaw?: string | null
  externalKind?: ExternalChangeKind | null
  // mtime of the file on disk at the last load/save. Used to detect
  // external changes (the AI file-change bus drives refreshes
  // off this). v1 doesn't strictly compare mtimes — `dirty` is
  // the only conflict signal — but the field is kept uniform so
  // a future mtime-based check is a one-line change.
  serverMtime: number
}

/** Navigation-only tab shape. Editable documents and read-only diff /
 * recovery viewers map into this at the workspace boundary without sharing
 * state. */
export interface WorkspaceTab {
  id: string
  label: string
  title: string
  save: DocumentSavePresentation
  kind: 'document' | 'diff' | 'recovery'
  mode?: TabMode
  documentPath?: string | null
}
