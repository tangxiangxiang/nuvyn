CREATE TABLE ledger_transaction_deletion_batches (
  id TEXT PRIMARY KEY NOT NULL,
  root_transaction_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id) ON DELETE CASCADE,
  deleted_at INTEGER NOT NULL CHECK (typeof(deleted_at) = 'integer'),
  member_count INTEGER NOT NULL CHECK (member_count IN (1, 2))
);

CREATE TABLE ledger_transaction_deletion_members (
  transaction_id TEXT PRIMARY KEY NOT NULL REFERENCES ledger_transactions(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL REFERENCES ledger_transaction_deletion_batches(id) ON DELETE CASCADE,
  deleted_version INTEGER NOT NULL CHECK (typeof(deleted_version) = 'integer' AND deleted_version >= 1)
);

CREATE INDEX idx_ledger_transaction_deletion_members_batch
  ON ledger_transaction_deletion_members(batch_id);

CREATE INDEX idx_ledger_transactions_deleted_order
  ON ledger_transactions(deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

CREATE INDEX idx_ledger_idempotency_transaction_result
  ON ledger_idempotency(result_id) WHERE result_type = 'transaction';
