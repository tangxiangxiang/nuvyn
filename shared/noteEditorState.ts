// Note editor and recovery states shared with the live-context wire.
export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'offline' | 'external'
export type ExternalChangeKind = 'modified' | 'deleted' | 'unreadable'
export type DraftRecoveryDecisionKind =
  | 'baseline-match'
  | 'divergent'
  | 'unknown'
  | 'missing-source'
  | 'identity-mismatch'
