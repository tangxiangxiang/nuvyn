import type { Database as DatabaseT } from 'better-sqlite3'
import type { AssetMetadata } from '../../shared/assetProtocol.js'

export interface AssetReferenceOwner {
  readonly ownerType: string
  readonly ownerId: string
  readonly purpose: string
}

export interface AssetRepository {
  findAsset(assetId: string): AssetMetadata | null
  insertAsset(metadata: AssetMetadata): void
  listReferenceIds(owner: AssetReferenceOwner): string[]
  replaceReferences(owner: AssetReferenceOwner, assetIds: readonly string[], createdAt: number): void
  deleteReferences(owner: AssetReferenceOwner): string[]
  deleteAllReferencesForOwner(owner: Pick<AssetReferenceOwner, 'ownerType' | 'ownerId'>): string[]
  queueUnreferencedAssetDeletions(assetIds: readonly string[], requestedAt: number): void
  tryClaimUnreferencedAssetForDeletion(assetId: string, requestedAt: number): AssetCleanupClaim
  listPendingAssetDeletions(): AssetCleanupClaim[]
  completeAssetDeletion(claim: AssetCleanupClaim): boolean
}

export interface AssetCleanupClaim {
  readonly claimed: boolean
  readonly assetId?: string
  readonly storageKey?: string
  readonly byteSize?: number
  readonly sha256?: string
}

type AssetRow = {
  id: string
  mime_type: string
  byte_size: number
  sha256: string
  storage_key: string
  created_at: number
}

function toAssetMetadata(row: AssetRow): AssetMetadata {
  return {
    id: row.id,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    sha256: row.sha256,
    storageKey: row.storage_key,
    createdAt: row.created_at,
  }
}

function runImmediate<T>(db: DatabaseT, callback: () => T): T {
  if (db.inTransaction) return callback()
  return db.transaction(callback).immediate()
}

export class SqliteAssetRepository implements AssetRepository {
  private readonly db: DatabaseT

  constructor(db: DatabaseT) {
    this.db = db
  }

  findAsset(assetId: string): AssetMetadata | null {
    const row = this.db.prepare(`
      SELECT id, mime_type, byte_size, sha256, storage_key, created_at
      FROM assets
      WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM asset_cleanup_journal WHERE asset_id = assets.id)
    `).get(assetId) as AssetRow | undefined
    return row ? toAssetMetadata(row) : null
  }

  insertAsset(metadata: AssetMetadata): void {
    runImmediate(this.db, () => {
      this.db.prepare(`
        INSERT INTO assets (id, mime_type, byte_size, sha256, storage_key, created_at)
        VALUES (@id, @mimeType, @byteSize, @sha256, @storageKey, @createdAt)
      `).run(metadata)
    })
  }

  listReferenceIds(owner: AssetReferenceOwner): string[] {
    const rows = this.db.prepare(`
      SELECT asset_id
      FROM asset_references
      WHERE owner_type = @ownerType
        AND owner_id = @ownerId
        AND purpose = @purpose
      ORDER BY asset_id ASC
    `).all(owner) as Array<{ asset_id: string }>
    return rows.map((row) => row.asset_id)
  }

  replaceReferences(owner: AssetReferenceOwner, assetIds: readonly string[], createdAt: number): void {
    const replace = () => {
      this.db.prepare(`
        DELETE FROM asset_references
        WHERE owner_type = @ownerType
          AND owner_id = @ownerId
          AND purpose = @purpose
      `).run(owner)

      const insert = this.db.prepare(`
        INSERT INTO asset_references (
          asset_id, owner_type, owner_id, purpose, created_at
        ) VALUES (@assetId, @ownerType, @ownerId, @purpose, @createdAt)
      `)
      for (const assetId of assetIds) {
        insert.run({
          assetId,
          ownerType: owner.ownerType,
          ownerId: owner.ownerId,
          purpose: owner.purpose,
          createdAt,
        })
      }
    }
    runImmediate(this.db, replace)
  }

  deleteReferences(owner: AssetReferenceOwner): string[] {
    const assetIds = this.listReferenceIds(owner)
    this.db.prepare(`
      DELETE FROM asset_references
      WHERE owner_type = @ownerType
        AND owner_id = @ownerId
        AND purpose = @purpose
    `).run(owner)
    return assetIds
  }

  deleteAllReferencesForOwner(owner: Pick<AssetReferenceOwner, 'ownerType' | 'ownerId'>): string[] {
    const rows = this.db.prepare(`
      SELECT DISTINCT asset_id
      FROM asset_references
      WHERE owner_type = @ownerType
        AND owner_id = @ownerId
      ORDER BY asset_id ASC
    `).all(owner) as Array<{ asset_id: string }>
    this.db.prepare(`
      DELETE FROM asset_references
      WHERE owner_type = @ownerType
        AND owner_id = @ownerId
    `).run(owner)
    return rows.map((row) => row.asset_id)
  }

  /** Record orphan cleanup in the same transaction that removes its owners. */
  queueUnreferencedAssetDeletions(assetIds: readonly string[], requestedAt: number): void {
    if (!this.db.inTransaction) throw new Error('asset cleanup queue requires a transaction')
    if (!assetIds.length) return
    const queue = this.db.prepare(`
      INSERT INTO asset_cleanup_journal (asset_id, storage_key, byte_size, sha256, requested_at)
      SELECT id, storage_key, byte_size, sha256, @requestedAt FROM assets
      WHERE id = @assetId
        AND NOT EXISTS (SELECT 1 FROM asset_references WHERE asset_id = @assetId)
      ON CONFLICT(asset_id) DO NOTHING
    `)
    for (const assetId of new Set(assetIds)) queue.run({ assetId, requestedAt })
  }

  /** Persist deletion intent while retaining enough metadata to retry safely. */
  tryClaimUnreferencedAssetForDeletion(assetId: string, requestedAt: number): AssetCleanupClaim {
    if (this.db.inTransaction) {
      throw new Error('asset cleanup claim must run in an independent transaction')
    }

    return this.db.transaction(() => {
      this.queueUnreferencedAssetDeletions([assetId], requestedAt)
      const pending = this.db.prepare(`
        SELECT asset_id, storage_key, byte_size, sha256
        FROM asset_cleanup_journal
        WHERE asset_id = @assetId
      `).get({ assetId }) as {
        asset_id: string; storage_key: string; byte_size: number; sha256: string
      } | undefined
      if (!pending) return { claimed: false }
      return {
        claimed: true,
        assetId: pending.asset_id,
        storageKey: pending.storage_key,
        byteSize: pending.byte_size,
        sha256: pending.sha256,
      }
    }).immediate()
  }

  listPendingAssetDeletions(): AssetCleanupClaim[] {
    const rows = this.db.prepare(`
      SELECT asset_id, storage_key, byte_size, sha256
      FROM asset_cleanup_journal
      ORDER BY requested_at, asset_id
    `).all() as Array<{ asset_id: string; storage_key: string; byte_size: number; sha256: string }>
    return rows.map(row => ({
      claimed: true,
      assetId: row.asset_id,
      storageKey: row.storage_key,
      byteSize: row.byte_size,
      sha256: row.sha256,
    }))
  }

  completeAssetDeletion(claim: AssetCleanupClaim): boolean {
    if (!claim.assetId || claim.storageKey === undefined || claim.byteSize === undefined || claim.sha256 === undefined) {
      return false
    }
    if (this.db.inTransaction) throw new Error('asset cleanup completion must run in an independent transaction')
    return this.db.transaction(() => {
      const row = this.db.prepare(`
        SELECT 1
        FROM asset_cleanup_journal AS journal
        JOIN assets ON assets.id = journal.asset_id
        WHERE journal.asset_id = @assetId
          AND journal.storage_key = @storageKey
          AND journal.byte_size = @byteSize
          AND journal.sha256 = @sha256
          AND assets.storage_key = journal.storage_key
          AND assets.byte_size = journal.byte_size
          AND assets.sha256 = journal.sha256
          AND NOT EXISTS (SELECT 1 FROM asset_references WHERE asset_id = journal.asset_id)
      `).get(claim)
      if (!row) return false
      return this.db.prepare(`
        DELETE FROM assets
        WHERE id = @assetId
          AND NOT EXISTS (SELECT 1 FROM asset_references WHERE asset_id = @assetId)
      `).run(claim).changes === 1
    }).immediate()
  }
}

export function createAssetRepository(db: DatabaseT): AssetRepository {
  return new SqliteAssetRepository(db)
}
