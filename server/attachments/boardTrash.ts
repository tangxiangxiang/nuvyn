import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Database as DatabaseT } from 'better-sqlite3'
import { isAssetId } from '../../shared/assetProtocol.js'
import type { AttachmentCleanupPreview } from '../../shared/attachmentProtocol.js'
import { ApiRequestError } from '../apiErrors.js'
import { createAssetService } from '../assets/service.js'
import { createAssetRepository } from '../assets/repository.js'
import type { PurgeReferenceCheck } from './purgeProtection.js'
import { recordAttachmentOperation } from './audit.js'
import type { AttachmentReferenceIndex } from './references.js'
import { attachmentVaultKey } from './storageIdentity.js'

// The recycle bin owns a holding reference. Existing asset cleanup honors
// it, while old URLs (including history and browser-only checkpoints) still
// resolve to the same verified bytes and Asset ID.
export const BOARD_TRASH_OWNER = 'attachment-trash'
export const BOARD_TRASH_PURPOSE = 'retain-board-image'
export const BOARD_TRASH_ID_PREFIX = 'board:'
const key = randomBytes(32)
type Claim = { id: string; hash: string; added: number; snapshot: string; session: number; vault: string; until: number }

function signature(payload: string): Buffer {
  return createHmac('sha256', key).update(payload).digest()
}

function stale(): never {
  throw new ApiRequestError('ATTACHMENT_TRASH_STALE', 409, 'Risk preview expired. Refresh and try again.')
}

function readClaim(token: unknown, session: number, root: string): Claim {
  if (typeof token !== 'string' || token.length > 4096) return stale()
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return stale()
  const [payload, proof] = parts
  const expected = signature(payload)
  const observed = Buffer.from(proof, 'base64url')
  if (observed.length !== expected.length || !timingSafeEqual(observed, expected)) return stale()
  const claim = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Claim
  if (claim.session !== session || claim.vault !== attachmentVaultKey(root) || claim.until <= Date.now()) return stale()
  return claim
}

function audit(db: DatabaseT, id: string, operation: 'attachment-quarantine' | 'attachment-restore' | 'attachment-purge') {
  try {
    recordAttachmentOperation(db, { operation, resourceType: 'board-asset', resourceId: id,
      sourceWorkspace: 'board-asset', sourceResourceId: id, targetWorkspace: 'board', result: 'success' })
  } catch { /* The committed transition does not depend on audit storage. */ }
}

function blocked(db: DatabaseT, index: AttachmentReferenceIndex, preview: AttachmentCleanupPreview, id: string): AttachmentCleanupPreview['quarantineReason'] {
  const owners = db.prepare('SELECT owner_type, purpose FROM asset_references WHERE asset_id = ?').all(id) as Array<{ owner_type: string; purpose: string }>
  if (owners.some(row => row.owner_type === BOARD_TRASH_OWNER && row.purpose === BOARD_TRASH_PURPOSE)) return 'trash-operation-pending'
  if (owners.length || (!preview.stale && preview.currentFinding === 'in-use')) return 'in-use'
  if (db.prepare('SELECT 1 FROM asset_cleanup_journal WHERE asset_id = ?').get(id)) return 'trash-operation-pending'
  const protectedIds = index.protectedBoardAssetIds()
  if (!protectedIds || preview.stale || preview.currentFinding !== 'no-current-reference'
    || !index.getStatus().complete || index.getStatus().snapshotId !== preview.snapshotId) return 'index-unverified'
  if (protectedIds.has(id)) return 'in-use'
  return undefined
}

export async function previewBoardTrash(db: DatabaseT, index: AttachmentReferenceIndex, id: string, session: number, root: string): Promise<AttachmentCleanupPreview> {
  const resource = { kind: 'asset', id } as const
  if (!await index.refreshForCleanup()) return index.unavailableCleanupPreview(resource)
  const preview = await index.preview(resource)
  const reason = blocked(db, index, preview, id)
  if (reason) return { ...preview, quarantineAllowed: false, quarantineReason: reason }
  const metadata = createAssetService(db).getAssetMetadata(id)
  if (!metadata || metadata.storageKey !== id) return { ...preview, quarantineAllowed: false, quarantineReason: 'identity-unverified' }
  const claim: Claim = { id, hash: metadata.sha256, added: metadata.createdAt, session,
    snapshot: preview.snapshotId!, vault: attachmentVaultKey(root), until: Date.now() + 60_000 }
  const payload = Buffer.from(JSON.stringify(claim)).toString('base64url')
  const quarantineGeneration = createHash('sha256').update(JSON.stringify([id, claim.hash, claim.added])).digest('hex')
  return { ...preview, quarantineAllowed: true, quarantineGeneration,
    quarantineToken: `${payload}.${signature(payload).toString('base64url')}` }
}

/** Caller holds both the instance write fence and the Vault mutation lock. */
export async function quarantineBoardImage(db: DatabaseT, index: AttachmentReferenceIndex, token: unknown, session: number, root: string, signal: AbortSignal): Promise<void> {
  const claim = readClaim(token, session, root)
  if (claim.snapshot !== index.getStatus().snapshotId || index.getStatus().state !== 'ready') return stale()
  const assets = createAssetService(db)
  const metadata = assets.getAssetMetadata(claim.id)
  if (!metadata || metadata.sha256 !== claim.hash || metadata.createdAt !== claim.added || metadata.storageKey !== claim.id) return stale()
  await assets.readAssetBinary(claim.id)
  await index.refresh(true)
  const preview = await index.preview({ kind: 'asset', id: claim.id })
  const reason = blocked(db, index, preview, claim.id)
  if (reason === 'in-use') throw new ApiRequestError('ATTACHMENT_TRASH_IN_USE', 409, 'An attachment reference was added.')
  if (reason) throw new ApiRequestError('ATTACHMENT_TRASH_REFERENCES_UNVERIFIED', 409, 'Attachment references could not be verified.')
  signal.throwIfAborted()
  // The final INSERT rechecks identity, pending lifecycle and every SQL
  // owner in the same SQLite statement, even outside the application lock.
  const held = db.prepare(`
    INSERT INTO asset_references (asset_id, owner_type, owner_id, purpose, created_at)
    SELECT id, @owner, @marker, @purpose, @now FROM assets
    WHERE id = @id AND sha256 = @hash AND created_at = @added AND storage_key = @id
      AND NOT EXISTS (SELECT 1 FROM asset_references WHERE asset_id = @id)
      AND NOT EXISTS (SELECT 1 FROM asset_cleanup_journal WHERE asset_id = @id)
  `).run({ ...claim, owner: BOARD_TRASH_OWNER, purpose: BOARD_TRASH_PURPOSE, marker: randomUUID(), now: Date.now() })
  if (held.changes !== 1) return stale()
  audit(db, claim.id, 'attachment-quarantine')
}

export function restoreBoardImage(db: DatabaseT, trashId: string): void {
  const marker = trashId.slice(BOARD_TRASH_ID_PREFIX.length)
  if (!isAssetId(marker)) return stale()
  const removed = db.prepare(`
    DELETE FROM asset_references WHERE owner_type = ? AND purpose = ? AND owner_id = ?
    RETURNING asset_id
  `).get(BOARD_TRASH_OWNER, BOARD_TRASH_PURPOSE, marker) as { asset_id: string } | undefined
  if (!removed) return stale()
  audit(db, removed.asset_id, 'attachment-restore')
}

/** A trash marker is an owner, but is not a business reference. Exchange that
 * exact marker for the existing cleanup journal in one transaction. */
export async function purgeBoardImage(db: DatabaseT, trashId: string, validate: PurgeReferenceCheck, signal: AbortSignal): Promise<void> {
  const marker = trashId.slice(BOARD_TRASH_ID_PREFIX.length)
  if (!isAssetId(marker)) return stale()
  const row = db.prepare(`
    SELECT asset_id FROM asset_references WHERE owner_type = ? AND purpose = ? AND owner_id = ?
  `).get(BOARD_TRASH_OWNER, BOARD_TRASH_PURPOSE, marker) as { asset_id: string } | undefined
  if (!row || !isAssetId(row.asset_id)) return stale()
  const id = row.asset_id
  const assets = createAssetService(db)
  await assets.readAssetBinary(id)
  await validate({ kind: 'asset', id }, id)
  signal.throwIfAborted()
  db.transaction(() => {
    const removed = db.prepare(`
      DELETE FROM asset_references
      WHERE asset_id = @id AND owner_type = @owner AND purpose = @purpose AND owner_id = @marker
        AND NOT EXISTS (SELECT 1 FROM asset_references
          WHERE asset_id = @id AND NOT (owner_type = @owner AND purpose = @purpose AND owner_id = @marker))
        AND NOT EXISTS (SELECT 1 FROM asset_cleanup_journal WHERE asset_id = @id)
        -- Protect saved canvas bytes even if a scene reference row is missing.
        AND NOT EXISTS (SELECT 1 FROM board_scenes WHERE instr(lower(engine_data_json), lower(@id)) > 0)
    `).run({ id, owner: BOARD_TRASH_OWNER, purpose: BOARD_TRASH_PURPOSE, marker })
    if (removed.changes !== 1) {
      throw new ApiRequestError('ATTACHMENT_TRASH_IN_USE', 409, 'The attachment has another owner or changed.')
    }
    createAssetRepository(db).queueUnreferencedAssetDeletions([id], Date.now())
    if (!db.prepare('SELECT 1 FROM asset_cleanup_journal WHERE asset_id = ?').get(id)) return stale()
  }).immediate()
  const pending = () => new ApiRequestError('ATTACHMENT_PURGE_PENDING', 503, 'The attachment cleanup is pending recovery.')
  const result = await assets.tryClaimUnreferencedAssetForDeletion(id).catch(() => { throw pending() })
  if (!result.claimed || result.error) throw pending()
  audit(db, id, 'attachment-purge')
}
