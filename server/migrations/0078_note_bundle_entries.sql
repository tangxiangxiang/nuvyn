-- Durable ownership for project-local files; centralized attachments keep their own registry.
CREATE TABLE note_bundle_entries (
  path TEXT PRIMARY KEY NOT NULL,
  import_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('directory', 'project-image', 'snippet')),
  byte_size INTEGER,
  sha256 TEXT,
  CHECK ((kind = 'directory' AND byte_size IS NULL AND sha256 IS NULL)
    OR (kind <> 'directory' AND byte_size IS NOT NULL AND byte_size >= 0 AND sha256 IS NOT NULL AND length(sha256) = 64))
);
