import { cleanupCandidates, type CleanupCandidates } from './dataCleanupEligibility.js'
import type { Registration } from './dataCleanupArchive.js'
import type { Database } from 'better-sqlite3'
import { isLegacyDiaryRegistrationIssue, type DataIntegrityReport, type HistoricalCleanupPreview } from '../shared/dataIntegrity.js'
import { managedNoteImage } from '../shared/managedNoteImage.js'
import { AttachmentReferenceIndex, attachmentResourceStableKey } from './attachments/references.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { inspectStoragePairing } from './migration/pairing.js'

const PAGE_SIZE = 50
const MAX_REVIEW_ROWS = 5_000

type Review = Omit<HistoricalCleanupPreview, 'reviewId' | 'page' | 'pageSize' | 'pageCount'>

/** A review list, never proof of disuse or authorization to delete. Called
 * inside the same write barrier as the integrity report. */
export async function captureHistoricalCleanupReview(
  db: Database, vault: string, report: DataIntegrityReport, signal: AbortSignal, collect?: (value: CleanupCandidates) => void,
): Promise<Review> {
  const legacy = report.issues.filter(isLegacyDiaryRegistrationIssue)
  const missing = [...legacy, ...report.issues.filter(issue => issue.domain === 'note'
    && issue.code === 'document-file-missing' && issue.status === 'missing')]
  const countTags = db.prepare(`SELECT count(*) FROM document_tags WHERE document_id =
    (SELECT id FROM documents WHERE path = ?)`).pluck()
  const missingNotes: HistoricalCleanupPreview['missingNotes']['items'] = missing.slice(0, MAX_REVIEW_ROWS).map(issue => {
    if (isLegacyDiaryRegistrationIssue(issue)) return {
      resource: issue.resource + '.md', legacyDiary: true, tagCount: Number(countTags.get(issue.resource)),
    }
    return { resource: issue.resource, tagCount: Number(countTags.get(issue.resource.slice(0, -3))) }
  })

  const key = attachmentVaultKey(vault)
  const total = Number(db.prepare('SELECT count(*) FROM note_image_identity WHERE vault_key <> ?').pluck().get(key))
  const rows = db.prepare(`SELECT *
    FROM note_image_identity WHERE vault_key <> ? ORDER BY vault_key, path LIMIT ?`)
    .all(key, MAX_REVIEW_ROWS) as Registration[]
  const current = db.prepare(`SELECT 1 FROM note_image_identity WHERE vault_key = ?
    AND (path = ? COLLATE NOCASE OR resource_id = ? COLLATE NOCASE) LIMIT 1`)
  const trash = db.prepare(`SELECT 1 FROM attachment_trash WHERE
    path = ? COLLATE NOCASE OR resource_id = ? COLLATE NOCASE LIMIT 1`)
  // A file can be referenced even with no current identity row. Use a fresh,
  // local reference snapshot to show positive evidence; lack of a reference
  // is never permission to clear a foreign registration.
  const index = rows.length ? new AttachmentReferenceIndex(db, { root: () => vault }) : undefined
  const abort = () => index?.invalidate()
  let references: ReturnType<AttachmentReferenceIndex['getCatalogProjection']> = null
  if (index) {
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    try {
      await index.refresh()
      signal.throwIfAborted()
      references = index.getCatalogProjection()
    } catch {
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
  const protectedIds = index?.protectedImageIds()
  const items = rows.map((row): HistoricalCleanupPreview['foreignImages']['items'][number] => {
    const image = managedNoteImage(row.path)
    const validKey = /^[a-f0-9]{64}$/.test(row.vault_key)
    const valid = validKey && image && image.id === row.resource_id && image.mimeType === row.mime_type
    const status = valid ? references?.get(attachmentResourceStableKey({ kind: 'vault-file', path: row.path }))?.referenceStatus : undefined
    return {
      vaultKey: validKey ? row.vault_key : '',
      resource: valid ? row.path : null,
      protection: !valid ? 'invalid-registration'
        : current.get(key, row.path, row.resource_id) ? 'current-registration'
          : trash.get(row.path, row.resource_id) ? 'trash-registration'
            : status === 'referenced' || protectedIds?.has(row.resource_id.toLowerCase())
              ? 'current-reference' : protectedIds && status === 'unreferenced' ? 'review-required' : 'coverage',
    }
  })
  const complete = report.complete && !report.truncated && total === items.length
    && missing.length === missingNotes.length && (!index || references !== null)
  if (complete) {
    try {
      const candidates = await cleanupCandidates(db, vault, report, missingNotes, items, rows, signal)
      if (candidates) collect?.(candidates)
    } catch {
      signal.throwIfAborted()
      for (const item of [...items, ...missingNotes]) delete item.selection
    }
  }
  return {
    complete, protectedCount: [...items, ...missingNotes].filter(item => !item.selection).length,
    ...(legacy.length && report.issues.every(issue => issue.severity !== 'critical' || isLegacyDiaryRegistrationIssue(issue))
      ? { legacyDiaryOnly: true as const } : {}),
    pairing: (await inspectStoragePairing(db, vault)).state,
    missingNotes: { total: missing.length, items: missingNotes },
    foreignImages: { total, items },
  }
}

export function historicalCleanupPage(review: Review, reviewId: string, page: number): HistoricalCleanupPreview | null {
  const pageCount = Math.max(1, Math.ceil(Math.max(review.missingNotes.items.length, review.foreignImages.items.length) / PAGE_SIZE))
  if (page > pageCount) return null
  const offset = (page - 1) * PAGE_SIZE
  return {
    ...review, reviewId, page, pageSize: PAGE_SIZE, pageCount,
    missingNotes: { ...review.missingNotes, items: review.missingNotes.items.slice(offset, offset + PAGE_SIZE) },
    foreignImages: { ...review.foreignImages, items: review.foreignImages.items.slice(offset, offset + PAGE_SIZE) },
  }
}
