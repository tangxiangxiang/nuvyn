// Stable AI request, response and live-context wire types. This module owns
// the cross-runtime contract, not the browser capture or server validation.
import type { FinanceActivity } from './ledgerAiAnalysis.js'
import type { ExternalChangeKind, SaveStatus, DraftRecoveryDecisionKind } from './noteEditorState.js'

export interface Session {
  id: number
  title: string
  createdAt: number
  updatedAt: number
}

export type AiThreadScope =
  | { kind: 'document'; vaultId: string; documentId: string; path: string; title: string }
  | { kind: 'workspace'; vaultId: string }

export interface AiThreadState {
  session: Session | null
  messages: Message[]
}

export interface Message {
  id: number
  sessionId: number
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  // When the assistant used tools, the server persists a JSON
  // envelope into `content`. After history load, the client may
  // rehydrate it into the structured shape for the panel to render
  // per-tool cards. The SSE stream does not set this — it streams
  // individual tool_use / tool_result events instead.
  blocks?: AssistantBlocks
}

// Structured representation of a tool-using assistant turn. Loaded
// from the JSON envelope in the DB content column. Kept loose
// (string-keyed) on purpose — the client doesn't need the full
// Anthropic content-block shape, just enough to render a tool card.
export interface AssistantBlocks {
  v: 1
  text: string
  toolCalls: ToolCallRecord[]
  financeActivity?: FinanceActivity[]
  cancelled?: true
  interrupted?: true
}

export interface ToolCallRecord {
  id: string
  name: string
  input: Record<string, unknown>
  // Only optimistic tool_use records are pending. Persisted results (including
  // legacy empty results) are complete; tool_result replaces this placeholder.
  result: { content: string; is_error: boolean; pending?: boolean }
}

// Immutable client-to-server live-context snapshot, v1.
export interface AiDocumentContext {
  v: 1
  kind: 'document'
  capturedAt: number
  vaultId: string
  workspaceTabId: string

  /** documentId, path and raw are copied from the SAME tab snapshot. */
  identity: {
    documentId: string
    path: string
  }

  title: string
  /** Live editor buffer. The empty string is a legal body. */
  raw: string

  revision: number
  savedRevision: number
  dirty: boolean
  saveStatus: SaveStatus

  /** Present while an external change conflicts with the buffer. */
  external?: {
    kind: ExternalChangeKind
    raw: string | null
  }
}

export interface AiDiffContext {
  v: 1
  kind: 'diff'
  capturedAt: number
  vaultId: string
  workspaceTabId: string
  readOnly: true

  identity: {
    path: string
    revisionId: string
    revisionTime: number
    /** The live editor tab's documentId for the same path, or null. */
    currentDocumentId: string | null
  }

  title: string

  before: {
    raw: string
    source: 'history'
  }

  after: {
    raw: string
    source: 'live-editor' | 'comparison-snapshot'
    dirty: boolean
  }
}

export interface AiRecoveryContext {
  v: 1
  kind: 'recovery'
  capturedAt: number
  vaultId: string
  workspaceTabId: string
  readOnly: true

  /**
   * identity.documentId is the DRAFT's documentId. On identity-mismatch the
   * disk side carries its own documentId in `disk.documentId` — both are
   * preserved so the model can see that the path now belongs to someone
   * else.
   */
  identity: {
    recoveryId: string
    documentId: string
    path: string
    source: 'primary' | 'conflict'
  }

  title: string
  decisionKind: DraftRecoveryDecisionKind
  view: 'content' | 'diff'

  draft: {
    raw: string
  }

  /**
   * Present only when the effective view is 'diff'. Content view shows
   * the draft alone, so no disk body travels with it; a diff view whose
   * disk side is not readable downgrades to content and drops this block.
   */
  disk?: {
    documentId: string | null
    raw: string
  }
}

export type AiLiveContextSnapshot =
  | AiDocumentContext
  | AiDiffContext
  | AiRecoveryContext
