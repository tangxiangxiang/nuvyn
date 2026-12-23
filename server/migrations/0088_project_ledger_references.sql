-- Preserve the existing reference table and its identities while extending the
-- closed set of kinds. Ledger trash retains refs until final physical purge.
DROP TRIGGER project_board_purged;
DROP TRIGGER project_todo_deleted;
DROP TRIGGER project_todo_series_deleted;
DROP TRIGGER project_event_deleted;

CREATE TABLE project_references_next (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'board', 'todo', 'todo-series', 'event', 'ledger')),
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
