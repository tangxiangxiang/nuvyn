ALTER TABLE boards ADD COLUMN deleted_at INTEGER
  CHECK (deleted_at IS NULL OR (typeof(deleted_at) = 'integer' AND deleted_at >= 0));

CREATE INDEX idx_boards_deleted_at ON boards(deleted_at, id) WHERE deleted_at IS NOT NULL;
