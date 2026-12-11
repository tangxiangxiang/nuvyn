CREATE TABLE asset_cleanup_journal (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  requested_at INTEGER NOT NULL CHECK (requested_at >= 0)
);

CREATE TRIGGER asset_cleanup_reference_insert_guard
BEFORE INSERT ON asset_references
WHEN EXISTS (SELECT 1 FROM asset_cleanup_journal WHERE asset_id = NEW.asset_id)
BEGIN
  SELECT RAISE(ABORT, 'asset-cleanup-pending');
END;

CREATE TRIGGER asset_cleanup_reference_update_guard
BEFORE UPDATE OF asset_id ON asset_references
WHEN EXISTS (SELECT 1 FROM asset_cleanup_journal WHERE asset_id = NEW.asset_id)
BEGIN
  SELECT RAISE(ABORT, 'asset-cleanup-pending');
END;
