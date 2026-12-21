CREATE TABLE note_recent_access (
  document_id TEXT PRIMARY KEY NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  opened_at INTEGER NOT NULL CHECK (typeof(opened_at) = 'integer' AND opened_at > 0)
) WITHOUT ROWID;

CREATE INDEX note_recent_access_order ON note_recent_access(opened_at DESC, document_id);
