import type { Database as DatabaseT } from 'better-sqlite3'
import {
  BOARD_ENGINE_EXCALIDRAW,
  CURRENT_BOARD_SCENE_VERSION,
  createCanonicalEmptyBoardScene,
  type BoardFolderSummary,
  type BoardMetadata,
  type TrashedBoard,
  type BoardTrashKey,
  type BoardScene,
  type BoardSceneRecord,
} from '../../shared/boardProtocol.js'
import { BoardError, isBoardError } from './errors.js'
import {
  assertBoardFolderId,
  assertBoardId,
  assertExpectedRevision,
  assertSupportedBoardSceneContract,
  migrateBoardScene,
  normalizeBoardScene,
  parseStoredBoardScene,
  serializeBoardScenePart,
} from './validation.js'
import {
  BOARD_REFERENCE_OWNER_TYPE,
  BOARD_SCENE_REFERENCE_PURPOSE,
  BOARD_THUMBNAIL_REFERENCE_PURPOSE,
  type BoardAggregate,
  type SaveBoardSceneInput,
  type SaveBoardSceneResult,
} from './types.js'
import { SqliteAssetRepository, type AssetRepository } from '../assets/repository.js'

interface BoardRow {
  id: string
  title: string
  created_at: number
  updated_at: number
  last_opened_at: number | null
  folder_id: string | null
  thumbnail_asset_id: string | null
}

interface BoardFolderRow {
  id: string
  name: string
  parent_id: string | null
  created_at: number
  updated_at: number
  board_count: number
}

interface SceneRow {
  board_id: string
  engine: string
  scene_version: number
  revision: number
  engine_data_json: string
  persistent_app_state_json: string
}

interface BoardSearchRow {
  id: string
  title: string
  updated_at: number
  engine: string | null
  scene_version: number | null
  revision: number | null
  engine_data_json: string | null
}

export interface BoardSearchRecord {
  id: string
  title: string
  updatedAt: number
  engine: string | null
  sceneVersion: number | null
  revision: number | null
  engineDataJson: string | null
}

export interface BoardRepository {
  createBoard(id: string, title: string, createdAt: number, folderId: string | null): void
  createBoardWithScene(id: string, title: string, createdAt: number, folderId: string | null, scene: BoardScene): boolean
  getBoardMetadata(boardId: string): BoardMetadata | null
  listBoards(ids?: readonly string[]): BoardMetadata[]
  listBoardSearchRecords(): BoardSearchRecord[]
  listBoardFolders(): BoardFolderSummary[]
  getBoardFolder(folderId: string): BoardFolderSummary | null
  createBoardFolder(id: string, name: string, parentId: string | null, createdAt: number): BoardFolderSummary
  renameBoardFolder(folderId: string, name: string, updatedAt: number): BoardFolderSummary
  deleteBoardFolder(folderId: string): boolean
  moveBoardToFolder(boardId: string, folderId: string | null): BoardMetadata
  markBoardOpened(boardId: string, lastOpenedAt: number): BoardMetadata
  getBoard(boardId: string): BoardAggregate | null
  renameBoard(boardId: string, title: string, updatedAt: number): BoardMetadata
  boardDeletedAt(boardId: string): number | null
  trashBoard(boardId: string, deletedAt: number): boolean
  listTrashedBoards(): TrashedBoard[]
  listTrashedBoardKeys(expiredBy: number): BoardTrashKey[]
  restoreTrashedBoard(boardId: string, expectedDeletedAt: number): BoardMetadata | null
  purgeTrashedBoard(boardId: string, now: number, protectedAssetIds: ReadonlySet<string> | null, expectedDeletedAt: number): string[] | null
  purgeConfirmedBoards(keys: readonly BoardTrashKey[], now: number, protectedAssetIds: ReadonlySet<string> | null): string[] | null
  saveBoardScene(input: SaveBoardSceneInput, updatedAt: number): SaveBoardSceneResult
  replaceThumbnailReference(boardId: string, assetId: string | null, referenceCreatedAt: number): string[]
}

const THUMBNAIL_PROJECTION = `
  (
    SELECT ar.asset_id
    FROM asset_references AS ar
    WHERE ar.owner_type = '${BOARD_REFERENCE_OWNER_TYPE}'
      AND ar.owner_id = b.id
      AND ar.purpose = '${BOARD_THUMBNAIL_REFERENCE_PURPOSE}'
    ORDER BY ar.created_at DESC, ar.asset_id DESC
    LIMIT 1
  ) AS thumbnail_asset_id
`

const TRASH_TIMESTAMP_KEY = 'board_trash_last_deleted_at'

function runImmediate<T>(db: DatabaseT, callback: () => T): T {
  if (db.inTransaction) return callback()
  return db.transaction(callback).immediate()
}

function isForeignKeyViolation(error: unknown): boolean {
  return !!error && typeof error === 'object'
    && 'code' in error
    && (error as { code?: unknown }).code === 'SQLITE_CONSTRAINT_FOREIGNKEY'
}

function metadataFromRow(row: BoardRow): BoardMetadata {
  return {
    id: row.id,
    title: row.title,
    thumbnailAssetId: row.thumbnail_asset_id,
    folderId: row.folder_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastOpenedAt: row.last_opened_at,
  }
}

function folderSummaryFromRow(row: BoardFolderRow): BoardFolderSummary {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parent_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    boardCount: row.board_count,
  }
}

export class SqliteBoardRepository implements BoardRepository {
  private readonly db: DatabaseT
  private readonly assets: AssetRepository

  constructor(
    db: DatabaseT,
    assets: AssetRepository = new SqliteAssetRepository(db),
  ) {
    this.db = db
    this.assets = assets
  }

  createBoard(id: string, title: string, createdAt: number, folderId: string | null): void {
    const boardId = assertBoardId(id)
    runImmediate(this.db, () => {
      if (folderId !== null) {
        const folder = this.db.prepare('SELECT 1 AS present FROM board_folders WHERE id = ?').get(folderId)
        if (!folder) throw new BoardError('BOARD_FOLDER_NOT_FOUND', 404, 'Board folder was not found')
      }
      this.db.prepare(`
        INSERT INTO boards (id, title, folder_id, created_at, updated_at)
        VALUES (@id, @title, @folderId, @createdAt, @updatedAt)
      `).run({ id: boardId, title, folderId, createdAt, updatedAt: createdAt })

      const scene = createCanonicalEmptyBoardScene()
      this.db.prepare(`
        INSERT INTO board_scenes (
          board_id, engine, scene_version, revision,
          engine_data_json, persistent_app_state_json
        ) VALUES (@boardId, @engine, @sceneVersion, 0, @engineDataJson, @persistentAppStateJson)
      `).run({
        boardId,
        engine: BOARD_ENGINE_EXCALIDRAW,
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        engineDataJson: serializeBoardScenePart(scene.engineData, 'canonical engineData'),
        persistentAppStateJson: serializeBoardScenePart(scene.persistentAppState, 'canonical persistentAppState'),
      })
    })
  }

  createBoardWithScene(
    id: string,
    title: string,
    createdAt: number,
    folderId: string | null,
    scene: BoardScene,
  ): boolean {
    const boardId = assertBoardId(id)
    const engineDataJson = serializeBoardScenePart(scene.engineData, 'engineData')
    const persistentAppStateJson = serializeBoardScenePart(scene.persistentAppState, 'persistentAppState')
    const expectedAssetIds = [...scene.assetRefs].sort()

    try {
      return runImmediate(this.db, () => {
        const existing = this.getBoard(boardId)
        if (!existing && this.boardDeletedAt(boardId) !== null) {
          throw new BoardError('BOARD_ID_CONFLICT', 409, 'Board ID is in the recycle bin')
        }
        if (existing) {
          const existingAssetIds = [...existing.sceneRecord.scene.assetRefs].sort()
          const sameImport = existing.metadata.title === title
            && existing.metadata.folderId === folderId
            && existing.sceneRecord.engine === BOARD_ENGINE_EXCALIDRAW
            && existing.sceneRecord.sceneVersion === CURRENT_BOARD_SCENE_VERSION
            && JSON.stringify(existing.sceneRecord.scene.engineData) === engineDataJson
            && JSON.stringify(existing.sceneRecord.scene.persistentAppState) === persistentAppStateJson
            && existingAssetIds.length === expectedAssetIds.length
            && existingAssetIds.every((assetId, index) => assetId === expectedAssetIds[index])
          if (sameImport) return false
          throw new BoardError('BOARD_ID_CONFLICT', 409, 'Board ID is already in use by different content')
        }

        if (folderId !== null) {
          const folder = this.db.prepare('SELECT 1 AS present FROM board_folders WHERE id = ?').get(folderId)
          if (!folder) throw new BoardError('BOARD_FOLDER_NOT_FOUND', 404, 'Board folder was not found')
        }
        this.db.prepare(`
          INSERT INTO boards (id, title, folder_id, created_at, updated_at)
          VALUES (@id, @title, @folderId, @createdAt, @updatedAt)
        `).run({ id: boardId, title, folderId, createdAt, updatedAt: createdAt })
        this.db.prepare(`
          INSERT INTO board_scenes (
            board_id, engine, scene_version, revision,
            engine_data_json, persistent_app_state_json
          ) VALUES (@boardId, @engine, @sceneVersion, 0, @engineDataJson, @persistentAppStateJson)
        `).run({
          boardId,
          engine: BOARD_ENGINE_EXCALIDRAW,
          sceneVersion: CURRENT_BOARD_SCENE_VERSION,
          engineDataJson,
          persistentAppStateJson,
        })
        this.assets.replaceReferences({
          ownerType: BOARD_REFERENCE_OWNER_TYPE,
          ownerId: boardId,
          purpose: BOARD_SCENE_REFERENCE_PURPOSE,
        }, scene.assetRefs, createdAt)
        return true
      })
    } catch (error) {
      if (isBoardError(error)) throw error
      if (isForeignKeyViolation(error)) {
        throw new BoardError(
          'BOARD_ASSET_REFERENCE_CONFLICT',
          409,
          'Imported Board references an Asset that is no longer available',
          { cause: error },
        )
      }
      throw error
    }
  }

  getBoardMetadata(boardId: string): BoardMetadata | null {
    const id = assertBoardId(boardId)
    const row = this.db.prepare(`
      SELECT b.id, b.title, b.created_at, b.updated_at, b.last_opened_at,
             b.folder_id,
             ${THUMBNAIL_PROJECTION}
      FROM boards AS b
      WHERE b.id = ? AND b.deleted_at IS NULL
    `).get(id) as BoardRow | undefined
    return row ? metadataFromRow(row) : null
  }

  listBoards(ids?: readonly string[]): BoardMetadata[] {
    const rows = this.db.prepare(`
      SELECT b.id, b.title, b.created_at, b.updated_at, b.last_opened_at,
             b.folder_id,
             ${THUMBNAIL_PROJECTION}
      FROM boards AS b
      WHERE b.deleted_at IS NULL
      ${ids ? 'AND b.id IN (SELECT value FROM json_each(?))' : ''}
      ORDER BY b.updated_at DESC, b.id DESC
    `).all(...(ids ? [JSON.stringify(ids)] : [])) as BoardRow[]
    return rows.map(metadataFromRow)
  }

  listBoardSearchRecords(): BoardSearchRecord[] {
    const rows = this.db.prepare(`
      SELECT b.id, b.title, b.updated_at,
             s.engine, s.scene_version, s.revision, s.engine_data_json
      FROM boards AS b
      LEFT JOIN board_scenes AS s ON s.board_id = b.id
      WHERE b.deleted_at IS NULL
      ORDER BY b.updated_at DESC, b.id DESC
    `).all() as BoardSearchRow[]
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: row.updated_at,
      engine: row.engine,
      sceneVersion: row.scene_version,
      revision: row.revision,
      engineDataJson: row.engine_data_json,
    }))
  }

  listBoardFolders(): BoardFolderSummary[] {
    const rows = this.db.prepare(`
      SELECT f.id, f.name, f.parent_id, f.created_at, f.updated_at,
             COUNT(b.id) AS board_count
      FROM board_folders AS f
      LEFT JOIN boards AS b ON b.folder_id = f.id AND b.deleted_at IS NULL
      GROUP BY f.id
      ORDER BY f.name COLLATE NOCASE ASC, f.id ASC
    `).all() as BoardFolderRow[]
    return rows.map(folderSummaryFromRow)
  }

  getBoardFolder(folderId: string): BoardFolderSummary | null {
    const id = assertBoardFolderId(folderId)
    const row = this.db.prepare(`
      SELECT f.id, f.name, f.parent_id, f.created_at, f.updated_at,
             COUNT(b.id) AS board_count
      FROM board_folders AS f
      LEFT JOIN boards AS b ON b.folder_id = f.id AND b.deleted_at IS NULL
      WHERE f.id = ?
      GROUP BY f.id
    `).get(id) as BoardFolderRow | undefined
    return row ? folderSummaryFromRow(row) : null
  }

  createBoardFolder(id: string, name: string, parentId: string | null, createdAt: number): BoardFolderSummary {
    const folderId = assertBoardFolderId(id)
    runImmediate(this.db, () => {
      this.db.prepare(`
        INSERT INTO board_folders (id, name, parent_id, created_at, updated_at)
        VALUES (@id, @name, @parentId, @createdAt, @updatedAt)
      `).run({ id: folderId, name, parentId, createdAt, updatedAt: createdAt })
    })
    const folder = this.getBoardFolder(folderId)
    if (!folder) throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Folder disappeared after creation')
    return folder
  }

  renameBoardFolder(folderId: string, name: string, updatedAt: number): BoardFolderSummary {
    const id = assertBoardFolderId(folderId)
    runImmediate(this.db, () => {
      const result = this.db.prepare(`
        UPDATE board_folders
        SET name = @name, updated_at = @updatedAt
        WHERE id = @id
      `).run({ id, name, updatedAt })
      if (result.changes !== 1) throw new BoardError('BOARD_FOLDER_NOT_FOUND', 404, 'Board folder was not found')
    })
    const folder = this.getBoardFolder(id)
    if (!folder) throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Folder disappeared after rename')
    return folder
  }

  deleteBoardFolder(folderId: string): boolean {
    const id = assertBoardFolderId(folderId)
    return runImmediate(this.db, () => {
      const exists = this.db.prepare('SELECT 1 AS present FROM board_folders WHERE id = ?').get(id)
      if (!exists) return false

      this.db.prepare('UPDATE boards SET folder_id = NULL WHERE folder_id = ?').run(id)
      const deleted = this.db.prepare('DELETE FROM board_folders WHERE id = ?').run(id)
      if (deleted.changes !== 1) throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Folder delete lost its row')
      return true
    })
  }

  moveBoardToFolder(boardId: string, folderId: string | null): BoardMetadata {
    const id = assertBoardId(boardId)
    runImmediate(this.db, () => {
      const board = this.db.prepare('SELECT 1 AS present FROM boards WHERE id = ? AND deleted_at IS NULL').get(id)
      if (!board) throw new BoardError('BOARD_NOT_FOUND', 404, 'Board was not found')
      if (folderId !== null) {
        const folder = this.db.prepare('SELECT 1 AS present FROM board_folders WHERE id = ?').get(folderId)
        if (!folder) throw new BoardError('BOARD_FOLDER_NOT_FOUND', 404, 'Board folder was not found')
      }
      this.db.prepare('UPDATE boards SET folder_id = ? WHERE id = ? AND deleted_at IS NULL').run(folderId, id)
    })
    const metadata = this.getBoardMetadata(id)
    if (!metadata) throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board disappeared after move')
    return metadata
  }

  markBoardOpened(boardId: string, lastOpenedAt: number): BoardMetadata {
    const id = assertBoardId(boardId)
    runImmediate(this.db, () => {
      const result = this.db.prepare(`
        UPDATE boards
        SET last_opened_at = CASE
          WHEN last_opened_at IS NULL OR last_opened_at < @lastOpenedAt THEN @lastOpenedAt
          ELSE last_opened_at
        END
        WHERE id = @id AND deleted_at IS NULL
      `).run({ id, lastOpenedAt })
      if (result.changes !== 1) throw new BoardError('BOARD_NOT_FOUND', 404, 'Board was not found')
    })
    const metadata = this.getBoardMetadata(id)
    if (!metadata) throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board disappeared after open')
    return metadata
  }

  getBoard(boardId: string): BoardAggregate | null {
    const id = assertBoardId(boardId)
    const metadata = this.getBoardMetadata(id)
    if (!metadata) return null
    const sceneRecord = this.getSceneRecord(id)
    return { metadata, sceneRecord }
  }

  renameBoard(boardId: string, title: string, updatedAt: number): BoardMetadata {
    const id = assertBoardId(boardId)
    runImmediate(this.db, () => {
      const result = this.db.prepare(`
        UPDATE boards
        SET title = @title, updated_at = @updatedAt
        WHERE id = @id AND deleted_at IS NULL
      `).run({ id, title, updatedAt })
      if (result.changes !== 1) throw new BoardError('BOARD_NOT_FOUND', 404, 'Board was not found')
    })
    const metadata = this.getBoardMetadata(id)
    if (!metadata) throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board disappeared after rename')
    return metadata
  }

  boardDeletedAt(boardId: string): number | null {
    return (this.db.prepare('SELECT deleted_at FROM boards WHERE id = ?').pluck().get(assertBoardId(boardId)) as number | null | undefined) ?? null
  }

  trashBoard(boardId: string, deletedAt: number): boolean {
    const id = assertBoardId(boardId)
    return runImmediate(this.db, () => {
      const previous = this.db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(TRASH_TIMESTAMP_KEY)
      const latest = this.db.prepare('SELECT max(deleted_at) FROM boards WHERE deleted_at IS NOT NULL').pluck().get() as number | null
      const timestamp = Math.max(deletedAt, Math.max(Number(previous ?? -1), latest ?? -1) + 1)
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
        throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board trash timestamp cannot be incremented safely')
      }
      const changed = this.db.prepare('UPDATE boards SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(timestamp, id).changes === 1
      if (changed) this.recordTrashTimestamp(timestamp)
      return changed
    })
  }

  listTrashedBoards(): TrashedBoard[] {
    const rows = this.db.prepare(`
      SELECT b.id, b.title, b.created_at, b.updated_at, b.last_opened_at,
             b.folder_id, b.deleted_at, ${THUMBNAIL_PROJECTION}
      FROM boards AS b WHERE b.deleted_at IS NOT NULL
      ORDER BY b.deleted_at DESC, b.id DESC
    `).all() as Array<BoardRow & { deleted_at: number }>
    return rows.map(row => ({ ...metadataFromRow(row), deletedAt: row.deleted_at }))
  }

  listTrashedBoardKeys(expiredBy: number): BoardTrashKey[] {
    return this.db.prepare(`
      SELECT id, deleted_at AS deletedAt FROM boards
      WHERE deleted_at <= ? ORDER BY deleted_at, id
    `).all(expiredBy) as BoardTrashKey[]
  }

  restoreTrashedBoard(boardId: string, expectedDeletedAt: number): BoardMetadata | null {
    const id = assertBoardId(boardId)
    return runImmediate(this.db, () => {
      const restored = this.db.prepare(`
        UPDATE boards SET deleted_at = NULL
        WHERE id = ? AND deleted_at = ?
      `).run(id, expectedDeletedAt)
      if (restored.changes !== 1) return null
      this.recordTrashTimestamp(expectedDeletedAt)
      return this.getBoardMetadata(id)
    })
  }

  purgeTrashedBoard(boardId: string, now: number, protectedAssetIds: ReadonlySet<string> | null, expectedDeletedAt: number): string[] | null {
    const id = assertBoardId(boardId)
    return runImmediate(this.db, () => {
      const row = this.db.prepare('SELECT deleted_at FROM boards WHERE id = ? AND deleted_at IS NOT NULL')
        .get(id) as { deleted_at: number } | undefined
      if (!row || row.deleted_at !== expectedDeletedAt) return null

      const assetIds = this.assets.deleteAllReferencesForOwner({
        ownerType: BOARD_REFERENCE_OWNER_TYPE,
        ownerId: id,
      })
      const deleted = this.db.prepare('DELETE FROM boards WHERE id = ? AND deleted_at = ?').run(id, row.deleted_at)
      if (deleted.changes !== 1) throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board purge lost its row')
      // No crash window between losing the last owner and recording its cleanup.
      const candidates = protectedAssetIds ? assetIds.filter(assetId => !protectedAssetIds.has(assetId)) : []
      this.recordTrashTimestamp(expectedDeletedAt)
      this.assets.queueUnreferencedAssetDeletions(candidates, now)
      return candidates
    })
  }

  purgeConfirmedBoards(keys: readonly BoardTrashKey[], now: number, protectedAssetIds: ReadonlySet<string> | null): string[] | null {
    return runImmediate(this.db, () => {
      if (keys.some(key => this.boardDeletedAt(key.id) !== key.deletedAt)) return null
      const assets = new Set<string>()
      for (const key of keys) {
        const removed = this.purgeTrashedBoard(key.id, now, protectedAssetIds, key.deletedAt)
        if (!removed) throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board purge lost its confirmed row')
        for (const id of removed) assets.add(id)
      }
      return [...assets]
    })
  }

  // Retain the high-water mark after restore/purge, including pre-hotfix rows.
  // This survives restarts and clock rollback without changing Board metadata or schema.
  private recordTrashTimestamp(timestamp: number): void {
    this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
      WHERE CAST(excluded.value AS INTEGER) > CAST(settings.value AS INTEGER)
    `).run(TRASH_TIMESTAMP_KEY, String(timestamp))
  }

  saveBoardScene(input: SaveBoardSceneInput, updatedAt: number): SaveBoardSceneResult {
    const boardId = assertBoardId(input.boardId)
    const expectedRevision = assertExpectedRevision(input.expectedRevision)
    assertSupportedBoardSceneContract(input.engine, input.sceneVersion)
    const scene = normalizeBoardScene(input.scene, input.sceneVersion)
    if (expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw new BoardError('BOARD_VALIDATION_ERROR', 400, 'Board scene revision cannot be incremented safely')
    }

    const engineDataJson = serializeBoardScenePart(scene.engineData, 'engineData')
    const persistentAppStateJson = serializeBoardScenePart(scene.persistentAppState, 'persistentAppState')
    const newAssetIds = scene.assetRefs
    const newAssetSet = new Set(newAssetIds)

    try {
      return this.db.transaction(() => {
        const current = this.db.prepare(`
          SELECT revision
          FROM board_scenes
          WHERE board_id = ?
            AND EXISTS (SELECT 1 FROM boards WHERE id = board_scenes.board_id AND deleted_at IS NULL)
        `).get(boardId) as { revision: number } | undefined
        if (!current) {
          const board = this.db.prepare('SELECT 1 AS present FROM boards WHERE id = ? AND deleted_at IS NULL').get(boardId)
          if (!board) throw new BoardError('BOARD_NOT_FOUND', 404, 'Board was not found')
          throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board scene row is missing')
        }

        const oldAssetIds = this.assets.listReferenceIds({
          ownerType: BOARD_REFERENCE_OWNER_TYPE,
          ownerId: boardId,
          purpose: BOARD_SCENE_REFERENCE_PURPOSE,
        })
        const updated = this.db.prepare(`
          UPDATE board_scenes
          SET engine = @engine,
              scene_version = @sceneVersion,
              engine_data_json = @engineDataJson,
              persistent_app_state_json = @persistentAppStateJson,
              revision = revision + 1
          WHERE board_id = @boardId
            AND revision = @expectedRevision
        `).run({
          boardId,
          engine: input.engine,
          sceneVersion: CURRENT_BOARD_SCENE_VERSION,
          engineDataJson,
          persistentAppStateJson,
          expectedRevision,
        })
        if (updated.changes !== 1) {
          if (current.revision !== expectedRevision) {
            throw new BoardError('BOARD_SCENE_REVISION_CONFLICT', 409, 'Board scene revision is stale')
          }
          throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board scene update did not change its row')
        }

        this.assets.replaceReferences({
          ownerType: BOARD_REFERENCE_OWNER_TYPE,
          ownerId: boardId,
          purpose: BOARD_SCENE_REFERENCE_PURPOSE,
        }, newAssetIds, updatedAt)

        const boardUpdated = this.db.prepare(`
          UPDATE boards
          SET updated_at = @updatedAt
          WHERE id = @boardId AND deleted_at IS NULL
        `).run({ boardId, updatedAt })
        if (boardUpdated.changes !== 1) {
          throw new BoardError('BOARD_STORAGE_ERROR', 500, 'Board metadata update did not change its row')
        }

        return {
          revision: expectedRevision + 1,
          updatedAt,
          removedAssetIds: oldAssetIds.filter((assetId) => !newAssetSet.has(assetId)),
        }
      }).immediate()
    } catch (error) {
      if (isBoardError(error)) throw error
      if (isForeignKeyViolation(error)) {
        throw new BoardError(
          'BOARD_ASSET_REFERENCE_CONFLICT',
          409,
          'Board scene references an Asset that is no longer available',
          { cause: error },
        )
      }
      throw error
    }
  }

  replaceThumbnailReference(boardId: string, assetId: string | null, referenceCreatedAt: number): string[] {
    const id = assertBoardId(boardId)
    try {
      return this.db.transaction(() => {
        const board = this.db.prepare('SELECT 1 AS present FROM boards WHERE id = ? AND deleted_at IS NULL').get(id)
        if (!board) throw new BoardError('BOARD_NOT_FOUND', 404, 'Board was not found')
        const owner = {
          ownerType: BOARD_REFERENCE_OWNER_TYPE,
          ownerId: id,
          purpose: BOARD_THUMBNAIL_REFERENCE_PURPOSE,
        } as const
        const oldAssetIds = this.assets.listReferenceIds(owner)
        this.assets.deleteReferences(owner)
        if (assetId) {
          this.assets.replaceReferences(owner, [assetId], referenceCreatedAt)
        }
        return oldAssetIds.filter((oldAssetId) => oldAssetId !== assetId)
      }).immediate()
    } catch (error) {
      if (isBoardError(error)) throw error
      if (isForeignKeyViolation(error)) {
        throw new BoardError(
          'BOARD_ASSET_REFERENCE_CONFLICT',
          409,
          'Board thumbnail references an Asset that is no longer available',
          { cause: error },
        )
      }
      throw error
    }
  }

  private getSceneRecord(boardId: string): BoardSceneRecord {
    const row = this.db.prepare(`
      SELECT board_id, engine, scene_version, revision,
             engine_data_json, persistent_app_state_json
      FROM board_scenes
      WHERE board_id = ?
    `).get(boardId) as SceneRow | undefined
    if (!row) throw new BoardError('BOARD_SCENE_CORRUPT', 500, 'Board scene row is missing')
    if (row.engine !== BOARD_ENGINE_EXCALIDRAW) {
      throw new BoardError('BOARD_SCENE_ENGINE_UNSUPPORTED', 409, `Unsupported Board engine: ${row.engine}`)
    }
    if (row.scene_version > CURRENT_BOARD_SCENE_VERSION) {
      throw new BoardError(
        'BOARD_SCENE_VERSION_UNSUPPORTED',
        409,
        `Board scene version ${row.scene_version} is newer than this server supports`,
      )
    }
    if (row.scene_version < 1 || !Number.isSafeInteger(row.revision) || row.revision < 0) {
      throw new BoardError('BOARD_SCENE_CORRUPT', 500, 'Board scene version or revision is invalid')
    }

    const assetRefs = this.assets.listReferenceIds({
      ownerType: BOARD_REFERENCE_OWNER_TYPE,
      ownerId: boardId,
      purpose: BOARD_SCENE_REFERENCE_PURPOSE,
    })
    const scene = migrateBoardScene(
      row.scene_version,
      parseStoredBoardScene(row.engine_data_json, row.persistent_app_state_json, assetRefs, row.scene_version),
    )
    return {
      boardId: row.board_id,
      engine: BOARD_ENGINE_EXCALIDRAW,
      sceneVersion: row.scene_version,
      revision: row.revision,
      scene,
    }
  }
}

export function createBoardRepository(db: DatabaseT): BoardRepository {
  return new SqliteBoardRepository(db)
}
