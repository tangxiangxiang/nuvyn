-- Instance-local preference, not part of Markdown or transfer bundles.
-- Document IDs also survive metadata tombstones and identity-preserving restores.
CREATE TABLE hidden_note_documents (
  document_id TEXT PRIMARY KEY NOT NULL
) WITHOUT ROWID;

-- The generation (not the path) owns the preference. A new directory at
-- the same path must not inherit an old directory's visibility.
CREATE TABLE hidden_note_directories (
  device TEXT NOT NULL,
  inode TEXT NOT NULL,
  birthtime_ns TEXT NOT NULL,
  PRIMARY KEY (device, inode, birthtime_ns)
) WITHOUT ROWID;
