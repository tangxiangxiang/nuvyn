-- Extend stable project attachment references without modifying original files.
DROP TRIGGER project_board_purged;
DROP TRIGGER project_todo_deleted;
DROP TRIGGER project_todo_series_deleted;
DROP TRIGGER project_event_deleted;
DROP TRIGGER project_ledger_purged;

CREATE TABLE project_references_next (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'board', 'todo', 'todo-series', 'event', 'ledger', 'attachment-asset', 'attachment-note-image', 'attachment-file')),
  target_id TEXT NOT NULL CHECK (length(target_id) = 36),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, kind, target_id)
) WITHOUT ROWID;

INSERT INTO project_references_next(project_id, kind, target_id, created_at)
SELECT project_id, kind, target_id, created_at FROM project_references;
DROP TABLE project_references;
ALTER TABLE project_references_next RENAME TO project_references;
CREATE INDEX project_reference_target ON project_references(kind, target_id);

CREATE TRIGGER project_board_purged AFTER DELETE ON boards BEGIN
  DELETE FROM project_references WHERE kind = 'board' AND target_id = OLD.id;
END;
CREATE TRIGGER project_todo_deleted AFTER DELETE ON diary_tasks BEGIN
  DELETE FROM project_references WHERE kind = 'todo' AND target_id = OLD.id;
END;
CREATE TRIGGER project_todo_series_deleted AFTER DELETE ON diary_task_series BEGIN
  DELETE FROM project_references WHERE kind = 'todo-series' AND target_id = OLD.id;
END;
CREATE TRIGGER project_event_deleted AFTER DELETE ON diary_events BEGIN
  DELETE FROM project_references WHERE kind = 'event' AND target_id = OLD.id;
END;
CREATE TRIGGER project_ledger_purged AFTER DELETE ON ledger_transactions BEGIN
  DELETE FROM project_references WHERE kind = 'ledger' AND target_id = OLD.id;
END;


-- Portable per-file identity for public Vault files that have no existing UUID.
-- A local generation is re-bound only by verified instance restore.
CREATE TABLE vault_attachment_identities (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
  vault_key TEXT NOT NULL CHECK (length(vault_key) = 64),
  path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  dev TEXT NOT NULL,
  ino TEXT NOT NULL,
  mtime TEXT NOT NULL,
  available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX vault_attachment_identity_path ON vault_attachment_identities(vault_key, path);

-- Project asset links participate in the existing Board asset ownership
-- index. This is a derived protection row, not an asset copy.
CREATE TRIGGER project_asset_linked AFTER INSERT ON project_references
WHEN NEW.kind = 'attachment-asset' BEGIN
  INSERT INTO asset_references(asset_id, owner_type, owner_id, purpose, created_at)
  VALUES (NEW.target_id, 'project', NEW.project_id, 'attachment', NEW.created_at);
END;
CREATE TRIGGER project_asset_unlinked AFTER DELETE ON project_references
WHEN OLD.kind = 'attachment-asset' BEGIN
  DELETE FROM asset_references WHERE asset_id = OLD.target_id
    AND owner_type = 'project' AND owner_id = OLD.project_id AND purpose = 'attachment';
END;
CREATE TRIGGER project_vault_attachment_purged AFTER DELETE ON vault_attachment_identities BEGIN
  DELETE FROM project_references WHERE kind = 'attachment-file' AND target_id = OLD.id;
END;
CREATE TRIGGER project_note_image_purged AFTER DELETE ON note_image_identity BEGIN
  DELETE FROM project_references WHERE kind = 'attachment-note-image' AND target_id = OLD.resource_id;
END;
