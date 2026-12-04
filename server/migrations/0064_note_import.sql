-- One active recovery record per Vault, plus expiring idempotency receipts.
-- Neither table stores Markdown bodies or client filenames.
CREATE TABLE note_import_journal (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  manifest TEXT NOT NULL
);

CREATE TABLE note_import_receipts (
  token_hash TEXT PRIMARY KEY,
  session_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  result TEXT NOT NULL
);
CREATE INDEX note_import_receipts_expiry ON note_import_receipts (expires_at);
