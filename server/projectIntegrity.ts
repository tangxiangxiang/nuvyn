import { publicVaultAttachmentMime, MAX_VAULT_ATTACHMENT_BYTES, type VaultAttachmentIdentity } from './attachments/vaultAttachmentIdentity.js'
import { isAssetId } from '../shared/assetProtocol.js'
import type { Database } from 'better-sqlite3'

// Identity checks only. A Note history tombstone is recoverable; a Board
// still present in its trash is also valid. Do not read Diary fields here.
export function hasInvalidProjectReferences(db: Database): boolean {
  const invalid = !!db.prepare(`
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
  if (invalid || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vault_attachment_identities'").get()) return invalid
  for (const row of db.prepare('SELECT * FROM vault_attachment_identities').iterate() as Iterable<VaultAttachmentIdentity>) {
    if (!isAssetId(row.id) || publicVaultAttachmentMime(row.path) !== row.mime_type
      || !/^[a-f0-9]{64}$/.test(row.sha256) || !/^[a-f0-9]{64}$/.test(row.vault_key)
      || !/^\d+$/.test(row.dev) || !/^[1-9]\d*$/.test(row.ino) || !/^-?\d+$/.test(row.mtime)
      || !Number.isSafeInteger(row.byte_size) || row.byte_size < 1 || row.byte_size > MAX_VAULT_ATTACHMENT_BYTES) return true
  }
  return !!db.prepare(`
    SELECT 1 FROM project_references r WHERE
      (r.kind='attachment-file' AND NOT EXISTS (SELECT 1 FROM vault_attachment_identities WHERE id=r.target_id))
      OR (r.kind='attachment-note-image' AND NOT EXISTS (SELECT 1 FROM note_image_identity WHERE resource_id=r.target_id))
      OR (r.kind='attachment-asset' AND NOT EXISTS (SELECT 1 FROM asset_references a
        WHERE a.asset_id=r.target_id AND a.owner_type='project' AND a.owner_id=r.project_id AND a.purpose='attachment'))
    UNION ALL SELECT 1 FROM asset_references a WHERE a.owner_type='project' AND a.purpose='attachment'
      AND NOT EXISTS (SELECT 1 FROM project_references r WHERE r.kind='attachment-asset' AND r.target_id=a.asset_id AND r.project_id=a.owner_id)
    LIMIT 1
  `).get()
}
