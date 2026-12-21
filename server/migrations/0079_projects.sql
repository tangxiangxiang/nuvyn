CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE project_references (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'board', 'todo', 'todo-series', 'event')),
  target_id TEXT NOT NULL CHECK (length(target_id) = 36),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, kind, target_id)
) WITHOUT ROWID;

CREATE INDEX project_reference_target ON project_references(kind, target_id);

-- Board soft deletes update deleted_at; only the final purge deletes the row.
CREATE TRIGGER project_board_purged AFTER DELETE ON boards BEGIN
  DELETE FROM project_references WHERE kind = 'board' AND target_id = OLD.id;
END;
-- Diary's delete endpoints remove live rows permanently; version tombstones
-- are concurrency records, not recoverable trash. Never track occurrences.
CREATE TRIGGER project_todo_deleted AFTER DELETE ON diary_tasks BEGIN
  DELETE FROM project_references WHERE kind = 'todo' AND target_id = OLD.id;
END;
CREATE TRIGGER project_todo_series_deleted AFTER DELETE ON diary_task_series BEGIN
  DELETE FROM project_references WHERE kind = 'todo-series' AND target_id = OLD.id;
END;
CREATE TRIGGER project_event_deleted AFTER DELETE ON diary_events BEGIN
  DELETE FROM project_references WHERE kind = 'event' AND target_id = OLD.id;
END;
