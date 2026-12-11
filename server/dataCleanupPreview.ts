import type { Database } from 'better-sqlite3'
import type { DataIntegrityReport, HistoricalCleanupPreview } from '../shared/dataIntegrity.js'
import { managedNoteImage } from '../shared/managedNoteImage.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { inspectStoragePairing } from './migration/pairing.js'

const PAGE_SIZE = 50

/** A review list, never proof of disuse or authorization to delete. Called
 * inside the same write barrier as the integrity report. */
export async function previewHistoricalCleanup(
  db: Database, vault: string, report: DataIntegrityReport, page: number,
): Promise<HistoricalCleanupPreview> {
  const offset = (page - 1) * PAGE_SIZE
  const missing = report.issues.filter(issue => issue.domain === 'note'
    && issue.code === 'document-file-missing' && issue.status === 'missing')
  const countTags = db.prepare(`SELECT count(*) FROM document_tags WHERE document_id =
    (SELECT id FROM documents WHERE path = ?)`).pluck()
  const missingNotes = missing.slice(offset, offset + PAGE_SIZE).map(issue => ({
    resource: issue.resource, tagCount: Number(countTags.get(issue.resource.slice(0, -3))),
  }))

  const key = attachmentVaultKey(vault)
  const total = Number(db.prepare('SELECT count(*) FROM note_image_identity WHERE vault_key <> ?').pluck().get(key))
  const rows = db.prepare(`SELECT vault_key, path, resource_id, mime_type
    FROM note_image_identity WHERE vault_key <> ? ORDER BY vault_key, path LIMIT ? OFFSET ?`)
    .all(key, PAGE_SIZE, offset) as Array<{ vault_key: string; path: string; resource_id: string; mime_type: string }>
  const current = db.prepare(`SELECT 1 FROM note_image_identity WHERE vault_key = ?
    AND (path = ? COLLATE NOCASE OR resource_id = ? COLLATE NOCASE) LIMIT 1`)
  const trash = db.prepare(`SELECT 1 FROM attachment_trash WHERE
    path = ? COLLATE NOCASE OR resource_id = ? COLLATE NOCASE LIMIT 1`)
  const items = rows.map((row): HistoricalCleanupPreview['foreignImages']['items'][number] => {
    const image = managedNoteImage(row.path)
    const validKey = /^[a-f0-9]{64}$/.test(row.vault_key)
    const valid = validKey && image && image.id === row.resource_id && image.mimeType === row.mime_type
    return {
      vaultKey: validKey ? row.vault_key : '',
      resource: valid ? row.path : null,
      protection: !valid ? 'invalid-registration'
        : current.get(key, row.path, row.resource_id) ? 'current-registration'
          : trash.get(row.path, row.resource_id) ? 'trash-registration' : 'review-required',
    }
  })
  return {
    page, pageSize: PAGE_SIZE, complete: report.complete && !report.truncated,
    pairing: (await inspectStoragePairing(db, vault)).state,
    missingNotes: { total: missing.length, items: missingNotes },
    foreignImages: { total, items },
  }
}
