import { Hono } from 'hono'
import { readBoundedJson } from '../apiBody.js'
import { apiErrorResponse } from '../apiErrors.js'
import { getDb } from '../db.js'
import { BoardError } from './errors.js'
import { assertBoardId } from './validation.js'
import { createBoardService, type BoardService } from './service.js'
import { BOARD_SCENE_MAX_JSON_BYTES, type BoardScene, type BoardTrashKey } from '../../shared/boardProtocol.js'

export { BOARD_SCENE_MAX_JSON_BYTES } from '../../shared/boardProtocol.js'
export const BOARD_SEARCH_MAX_JSON_BYTES = 8 * 1024

export type BoardServiceFactory = () => BoardService

let boardServiceOverride: BoardService | null = null

/** Test-only service injection; production routes always resolve the current DB. */
export function __setBoardServiceForTesting(service: BoardService | null): void {
  boardServiceOverride = service
}

export function boardServiceForRequest(): BoardService {
  return boardServiceOverride ?? createBoardService(getDb())
}

function parseObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BoardError('BOARD_VALIDATION_ERROR', 400, 'Request body must be a JSON object')
  }
  return value as Record<string, unknown>
}

async function readBoardObject(request: Request, tooLargeCode: string, tooLargeMessage: string): Promise<Record<string, unknown>> {
  return parseObject(await readBoundedJson(
    request,
    BOARD_SCENE_MAX_JSON_BYTES,
    tooLargeCode,
    tooLargeMessage,
  ))
}

function assertTrashTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new BoardError('BOARD_VALIDATION_ERROR', 400, 'Expected a valid recycle bin timestamp')
  }
  return value
}

function parseConfirmedTrashKeys(value: unknown): BoardTrashKey[] {
  if (!Array.isArray(value)) throw new BoardError('BOARD_VALIDATION_ERROR', 400, 'Expected the confirmed Board list')
  const seen = new Set<string>()
  return value.map(item => {
    const record = parseObject(item)
    const id = assertBoardId(record.id)
    if (seen.has(id)) throw new BoardError('BOARD_VALIDATION_ERROR', 400, 'Duplicate Board in the confirmed list')
    seen.add(id)
    return { id, deletedAt: assertTrashTimestamp(record.deletedAt) }
  })
}

function readTrashAction(request: Request) {
  return readBoardObject(request, 'BOARD_REQUEST_TOO_LARGE', 'Board recycle bin request is too large.')
}

export function createBoardRoutes(getService: BoardServiceFactory = boardServiceForRequest): Hono {
  const routes = new Hono()

  routes.get('/trash', (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      return c.json({ boards: getService().listTrashedBoards() })
    } catch (error) {
      return apiErrorResponse(c, error, { code: 'BOARD_INTERNAL_ERROR', message: 'Board recycle bin could not be loaded.' })
    }
  })

  routes.post('/trash/:boardId/restore', async (c) => {
    try {
      const body = await readTrashAction(c.req.raw)
      return c.json(getService().restoreBoard(c.req.param('boardId'), assertTrashTimestamp(body.expectedDeletedAt)))
    } catch (error) {
      return apiErrorResponse(c, error, { code: 'BOARD_INTERNAL_ERROR', message: 'Board could not be restored.' })
    }
  })

  routes.delete('/trash/:boardId', async (c) => {
    try {
      const body = await readTrashAction(c.req.raw)
      const result = await getService().purgeBoard(c.req.param('boardId'), assertTrashTimestamp(body.expectedDeletedAt))
      return result.cleanupPendingAssetIds.length ? c.json(result, 202) : c.body(null, 204)
    } catch (error) {
      return apiErrorResponse(c, error, { code: 'BOARD_INTERNAL_ERROR', message: 'Board could not be permanently deleted.' })
    }
  })

  routes.delete('/trash', async (c) => {
    try {
      const body = await readTrashAction(c.req.raw)
      const result = await getService().purgeConfirmedBoards(parseConfirmedTrashKeys(body.boards))
      return result.cleanupPendingAssetIds.length ? c.json(result, 202) : c.json(result)
    } catch (error) {
      return apiErrorResponse(c, error, { code: 'BOARD_INTERNAL_ERROR', message: 'Board recycle bin could not be emptied.' })
    }
  })

  // Register before dynamic Board paths and return metadata/snippets only.
  routes.post('/search', async (c) => {
    c.header('Cache-Control', 'no-store, max-age=0')
    c.header('Pragma', 'no-cache')
    c.header('Expires', '0')
    try {
      const body = await readBoardObject(
        c.req.raw,
        'BOARD_SEARCH_REQUEST_TOO_LARGE',
        'Board search request exceeds the size limit',
      )
      return c.json({ items: getService().search(body.query, body.limit, body.offset) })
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board search failed.',
      })
    }
  })

  routes.get('/', (c) => {
    try {
      return c.json(getService().listBoards())
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board request failed.',
      })
    }
  })

  routes.post('/', async (c) => {
    try {
      const body = await readBoardObject(
        c.req.raw,
        'BOARD_REQUEST_TOO_LARGE',
        'Board request body exceeds the size limit',
      )
      const board = getService().createBoard({
        title: Object.hasOwn(body, 'title') ? body.title : undefined,
        folderId: Object.hasOwn(body, 'folderId') ? body.folderId : null,
      })
      return c.json(board, 201)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board could not be created.',
      })
    }
  })

  routes.post('/import', async (c) => {
    try {
      const body = await readBoardObject(
        c.req.raw,
        'BOARD_IMPORT_TOO_LARGE',
        'Imported Board scene exceeds the size limit',
      )
      const board = await getService().createBoardWithScene({
        boardId: body.boardId,
        title: body.title,
        folderId: body.folderId,
        scene: body.scene,
      })
      return c.json(board, 201)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board could not be imported.',
      })
    }
  })

  // Keep the metadata fallback available when a Board scene is damaged. It
  // deliberately does not mark the Board as opened.
  routes.get('/:boardId/metadata', (c) => {
    try {
      return c.json(getService().getBoardMetadata(c.req.param('boardId')))
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board metadata could not be loaded.',
      })
    }
  })

  // Embedding a Board in a Note is a read, not a visit to the Board editor.
  routes.get('/:boardId/preview', async (c) => {
    try {
      c.header('Cache-Control', 'no-store')
      return c.json(await getService().getBoardPreview(c.req.param('boardId')))
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board preview could not be loaded.',
      })
    }
  })

  routes.get('/:boardId', async (c) => {
    try {
      return c.json(await getService().getBoard(c.req.param('boardId')))
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board could not be loaded.',
      })
    }
  })

  routes.patch('/:boardId', async (c) => {
    try {
      const body = await readBoardObject(
        c.req.raw,
        'BOARD_REQUEST_TOO_LARGE',
        'Board request body exceeds the size limit',
      )
      const metadata = getService().renameBoard(c.req.param('boardId'), body.title)
      return c.json(metadata)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board could not be renamed.',
      })
    }
  })

  routes.patch('/:boardId/folder', async (c) => {
    try {
      const body = await readBoardObject(
        c.req.raw,
        'BOARD_REQUEST_TOO_LARGE',
        'Board request body exceeds the size limit',
      )
      if (!Object.hasOwn(body, 'folderId')
        || (body.folderId !== null && typeof body.folderId !== 'string')) {
        throw new BoardError('BOARD_VALIDATION_ERROR', 400, 'Board folderId must be a string or null')
      }
      return c.json(getService().moveBoardToFolder(c.req.param('boardId'), body.folderId))
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board folder could not be updated.',
      })
    }
  })

  routes.put('/:boardId/scene', async (c) => {
    try {
      const body = await readBoardObject(
        c.req.raw,
        'BOARD_SCENE_TOO_LARGE',
        'Board scene body exceeds the size limit',
      )
      if (typeof body.engine !== 'string') {
        throw new BoardError('BOARD_VALIDATION_ERROR', 400, 'Board scene engine must be a string')
      }
      const result = await getService().saveBoardScene({
        boardId: c.req.param('boardId'),
        expectedRevision: body.expectedRevision as number,
        engine: body.engine,
        sceneVersion: body.sceneVersion as number,
        scene: body.scene as BoardScene,
      })
      const payload = {
        revision: result.revision,
        updatedAt: result.updatedAt,
        ...(result.cleanupPendingAssetIds.length ? { cleanupPendingAssetIds: result.cleanupPendingAssetIds } : {}),
      }
      return result.cleanupPendingAssetIds.length ? c.json(payload, 202) : c.json(payload)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board scene could not be saved.',
      })
    }
  })

  routes.put('/:boardId/thumbnail', async (c) => {
    try {
      const body = await readBoardObject(
        c.req.raw,
        'BOARD_REQUEST_TOO_LARGE',
        'Board request body exceeds the size limit',
      )
      if (!Object.hasOwn(body, 'assetId')
        || (body.assetId !== null && typeof body.assetId !== 'string')) {
        throw new BoardError('BOARD_VALIDATION_ERROR', 400, 'Thumbnail assetId must be a UUID or null')
      }
      const result = await getService().setThumbnailAsset(
        c.req.param('boardId'),
        body.assetId as string | null,
      )
      const payload = {
        thumbnailAssetId: result.thumbnailAssetId,
        ...(result.cleanupPendingAssetIds.length ? { cleanupPendingAssetIds: result.cleanupPendingAssetIds } : {}),
      }
      return result.cleanupPendingAssetIds.length ? c.json(payload, 202) : c.json(payload)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board thumbnail could not be updated.',
      })
    }
  })

  routes.delete('/:boardId', (c) => {
    try {
      getService().deleteBoard(c.req.param('boardId'))
      return c.body(null, 204)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'BOARD_INTERNAL_ERROR',
        message: 'Board could not be moved to the recycle bin.',
      })
    }
  })

  return routes
}

export default createBoardRoutes()
