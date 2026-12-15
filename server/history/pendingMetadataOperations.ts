import type { Database } from 'better-sqlite3'

export function pendingHistoryMetadataOperations(db: Database): { captures: number; restores: number } {
  // Commit publishes the metadata and its final state atomically. Recovery
  // records recovered/aborted without errors after verifying the result or
  // rolling back. An aborted live restore with an error is not that proof:
  // a conflicting external edit can prevent verifying its original state.
  // Compare the durable binding, not today's Note or Git HEAD, which may change.
  return db.prepare(`
    SELECT
      (SELECT count(*) FROM history_metadata_operations
       WHERE kind = 'capture' AND state IN ('prepared', 'compensating', 'ambiguous')) AS captures,
      (SELECT count(*) FROM history_metadata_restore_journal j
       LEFT JOIN history_metadata_operations o ON o.operation_id = j.operation_id
       WHERE o.kind IS NOT 'restore'
          OR o.vault_id IS NOT j.vault_id
          OR o.commit_sha IS NOT j.commit_sha
          OR o.paths_json IS NOT json_array(j.path_at_revision)
          OR o.state NOT IN ('committed', 'recovered', 'aborted')
          OR o.error_code IS NOT NULL OR o.error_message IS NOT NULL)
      +
      (SELECT count(*) FROM history_metadata_operations o
       WHERE o.kind = 'restore' AND NOT EXISTS (
         SELECT 1 FROM history_metadata_restore_journal j WHERE j.operation_id = o.operation_id
       )) AS restores
  `).get() as { captures: number; restores: number }
}
