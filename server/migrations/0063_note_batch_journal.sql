-- Durable coordinator only. This is not a recycle bin or a history store.
CREATE TABLE note_batch_journal (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  operation_id TEXT NOT NULL,
  manifest TEXT NOT NULL
);
