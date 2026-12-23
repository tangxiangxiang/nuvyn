import type { Database } from 'better-sqlite3'

// Identity checks only. A Note history tombstone is recoverable; a Board
// still present in its trash is also valid. Do not read Diary fields here.
export function hasInvalidProjectReferences(db: Database): boolean {
  return !!db.prepare(`
    SELECT 1 FROM project_references AS ref WHERE
      (ref.kind = 'note' AND NOT EXISTS (
        SELECT 1 FROM documents WHERE id = ref.target_id
          AND path NOT LIKE '@%' AND lower(path) <> 'diary' AND lower(path) NOT LIKE 'diary/%'
        UNION ALL SELECT 1 FROM history_metadata_document_tombstones WHERE document_id = ref.target_id
          AND original_path NOT LIKE '@%' AND lower(original_path) <> 'diary' AND lower(original_path) NOT LIKE 'diary/%'
      ))
      OR (ref.kind = 'board' AND NOT EXISTS (SELECT 1 FROM boards WHERE id = ref.target_id))
      OR (ref.kind = 'todo' AND NOT EXISTS (SELECT 1 FROM diary_tasks WHERE id = ref.target_id))
      OR (ref.kind = 'todo-series' AND NOT EXISTS (SELECT 1 FROM diary_task_series WHERE id = ref.target_id))
      OR (ref.kind = 'event' AND NOT EXISTS (SELECT 1 FROM diary_events WHERE id = ref.target_id))
      OR (ref.kind = 'ledger' AND NOT EXISTS (SELECT 1 FROM ledger_transactions
        WHERE id = ref.target_id AND NOT (group_id IS NOT NULL AND type IN ('income','expense'))))
    LIMIT 1
  `).get()
}
