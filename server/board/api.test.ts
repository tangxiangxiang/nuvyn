import Database from 'better-sqlite3'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import app from '../index.js'
import { applyMigrations } from '../db.js'
import { __setDurableArtifactTestHooksForTesting } from '../durableCreateOnlyFile.js'
import { AssetStorage } from '../assets/storage.js'
import { getAttachmentReferenceIndex } from '../attachments/references.js'
import { BoardService } from './service.js'
import {
  __setBoardServiceForTesting,
  BOARD_SCENE_MAX_JSON_BYTES,
} from './routes.js'
import {
  __setAssetServiceForTesting,
  BOARD_ASSET_MAX_BYTES,
} from '../assets/routes.js'
import { __setBoardMaterialServiceForTesting } from './materialRoutes.js'
import { BoardMaterialService } from './materialService.js'
import { BOARD_RECYCLE_BIN_RETENTION_MS, CURRENT_BOARD_SCENE_VERSION, type BoardTrashKey } from '../../shared/boardProtocol.js'
import {
  closeAuthTestContext,
  createAuthenticatedTestContext,
  type AuthenticatedTestContext,
} from '../__tests__/helpers/auth.js'

const PNG_A = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
const PNG_B = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0x01])
const GIF = Buffer.from('GIF89a')
const WEBP = Buffer.from('RIFF\x00\x00\x00\x00WEBP')
const SVG = Buffer.from('\uFEFF \n<?xml version="1.0"?>\n<!-- Board asset -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" /></svg>', 'utf8')
const AVIF = (() => {
  const data = Buffer.alloc(24)
  data.writeUInt32BE(24, 0)
  data.write('ftyp', 4, 'ascii')
  data.write('avif', 8, 'ascii')
  data.writeUInt32BE(0, 12)
  data.write('mif1', 16, 'ascii')
  data.write('miaf', 20, 'ascii')
  return data
})()

const BASE_TIME = 1_700_000_000_000

type RequestOptions = {
  method?: string
  body?: unknown
  headers?: Record<string, string>
  authenticated?: boolean
}

type RequestBody = string | Uint8Array | ReadableStream<Uint8Array>
type RequestHeaders = Record<string, string>

type BoardJson = {
  metadata: {
    id: string
    title: string
    thumbnailAssetId: string | null
    folderId: string | null
    createdAt: number
    updatedAt: number
    lastOpenedAt: number | null
  }
  sceneRecord: {
    revision: number
    scene: {
      assetRefs: string[]
      engineData: {
        elements: Array<Record<string, unknown>>
        fileMap: Record<string, string>
      }
    }
  }
}

const db = new Database(':memory:')
let root = ''
let now = BASE_TIME
let storage: AssetStorage
let boards: BoardService
let materials: BoardMaterialService
let auth: AuthenticatedTestContext

function isRawBody(value: unknown): value is RequestBody {
  return typeof value === 'string' || value instanceof Uint8Array || value instanceof ReadableStream
}

async function request(urlPath: string, options: RequestOptions = {}): Promise<Response> {
  const headers = new Headers(options.headers)
  if (options.authenticated !== false) headers.set('Cookie', auth.cookie)

  let body: RequestBody | undefined
  if (options.body !== undefined) {
    if (isRawBody(options.body)) {
      body = options.body
    } else {
      body = JSON.stringify(options.body)
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    }
  }

  const init: RequestInit & { duplex?: 'half' } = {
    method: options.method ?? 'GET',
    headers,
    body: body as any,
  }
  if (options.body instanceof ReadableStream) init.duplex = 'half'
  return app.fetch(new Request(`http://localhost${urlPath}`, init))
}

async function responseJson<T = any>(response: Response): Promise<T> {
  return response.json() as Promise<T>
}

async function createBoard(body: unknown = {}): Promise<BoardJson> {
  const response = await request('/api/board', { method: 'POST', body })
  expect(response.status).toBe(201)
  return responseJson<BoardJson>(response)
}

async function trashKeys(): Promise<BoardTrashKey[]> {
  const { boards } = await responseJson<{ boards: BoardTrashKey[] }>(await request('/api/board/trash'))
  return boards.map(({ id, deletedAt }) => ({ id, deletedAt }))
}

async function mutateTrash(boardId: string, expectedDeletedAt: number, action: 'purge' | 'restore' = 'purge') {
  return request(`/api/board/trash/${boardId}${action === 'restore' ? '/restore' : ''}`, {
    method: action === 'restore' ? 'POST' : 'DELETE',
    body: { expectedDeletedAt },
  })
}

async function purgeLatestTrash(boardId: string) {
  const board = (await trashKeys()).find(item => item.id === boardId)
  expect(board).toBeDefined()
  return mutateTrash(boardId, board!.deletedAt)
}

async function uploadAsset(
  assetId = randomUUID(),
  data: Uint8Array | ReadableStream<Uint8Array> = PNG_A,
  mimeType = 'image/png',
  headers: RequestHeaders = {},
): Promise<Response> {
  const requestHeaders: RequestHeaders = { 'Content-Type': mimeType, ...headers }
  if (data instanceof Uint8Array
    && !Object.keys(requestHeaders).some((name) => name.toLowerCase() === 'content-length')) {
    requestHeaders['Content-Length'] = String(data.byteLength)
  }
  return request(`/api/assets/${assetId}`, {
    method: 'PUT',
    body: data,
    headers: requestHeaders,
  })
}

function scene(assetRefs: readonly string[] = []) {
  const fileMap = Object.fromEntries(assetRefs.map((assetId, index) => [`file-${index}`, assetId]))
  return {
    engineData: {
      elements: assetRefs.map((_, index) => ({
        id: `image-${index}`,
        type: 'image',
        fileId: `file-${index}`,
        isDeleted: false,
      })),
      fileMap,
    },
    persistentAppState: {},
    assetRefs,
  }
}

function textScene(elements: Array<{ id: string; text: string; type?: string; isDeleted?: boolean }>) {
  return {
    engineData: {
      elements: elements.map((element) => ({ type: 'text', ...element })),
      fileMap: {},
    },
    persistentAppState: {},
    assetRefs: [],
  }
}

beforeAll(async () => {
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-board-b2-api-'))
  storage = new AssetStorage(path.join(root, 'assets'))
  boards = new BoardService(db, { storage, vault: path.join(root, 'vault'), now: () => now })
  materials = new BoardMaterialService(db, { now: () => now })
  auth = createAuthenticatedTestContext({ db, now: () => now })
  __setBoardServiceForTesting(boards)
  __setAssetServiceForTesting(boards.assets)
  __setBoardMaterialServiceForTesting(materials)
})

beforeEach(async () => {
  now = BASE_TIME
  db.exec('DELETE FROM asset_references; DELETE FROM board_scenes; DELETE FROM boards; DELETE FROM board_folders; DELETE FROM assets; DELETE FROM board_materials;')
  db.prepare('DELETE FROM settings WHERE key = ?').run('board_trash_last_deleted_at')
  await fs.rm(root, { recursive: true, force: true })
  await fs.mkdir(path.join(root, 'vault'), { recursive: true })
})

afterEach(() => {
  __setDurableArtifactTestHooksForTesting(null)
})

afterAll(async () => {
  __setDurableArtifactTestHooksForTesting(null)
  __setBoardServiceForTesting(null)
  __setAssetServiceForTesting(null)
  __setBoardMaterialServiceForTesting(null)
  closeAuthTestContext(auth)
  db.close()
  await fs.rm(root, { recursive: true, force: true })
})

describe('Board V1 HTTP authentication boundary', () => {
  it('protects Board and binary Asset APIs with the existing auth boundary', async () => {
    const board = await request('/api/board', { authenticated: false })
    expect(board.status).toBe(401)
    expect(await responseJson(board)).toMatchObject({ code: 'auth-session-required' })

    const boardImport = await request('/api/board/import', {
      method: 'POST',
      body: { boardId: randomUUID(), title: 'Unauthorized', folderId: null, scene: textScene([]) },
      authenticated: false,
    })
    expect(boardImport.status).toBe(401)
    expect(await responseJson(boardImport)).toMatchObject({ code: 'auth-session-required' })

    const asset = await request(`/api/assets/${randomUUID()}`, {
      method: 'PUT',
      body: PNG_A,
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(PNG_A.byteLength),
      },
      authenticated: false,
    })
    expect(asset.status).toBe(401)
    expect(await responseJson(asset)).toMatchObject({ code: 'auth-session-required' })
  })
})

describe('Board HTTP API', () => {
  it('counts native and idempotently imported boards in both authenticated Activity endpoints', async () => {
    const date = new Date(now).toISOString().slice(0, 10)
    const headers = { 'X-Diary-Time-Zone': 'UTC' }
    const readCounts = async () => {
      const [annual, daily] = await Promise.all([
        request('/api/home/activity/year?year=' + date.slice(0, 4), { headers }),
        request('/api/home/activity/day?date=' + date, { headers }),
      ])
      expect(annual.status).toBe(200)
      expect(daily.status).toBe(200)
      const year = await responseJson(annual)
      const day = await responseJson(daily)
      expect(year.days.find((item: { date: string }) => item.date === date)?.board ?? 0).toBe(day.counts.board)
      return day
    }
    expect((await readCounts()).counts.board).toBe(0)
    const native = await createBoard({ title: 'Native' })
    const body = { boardId: randomUUID(), title: 'Imported history', folderId: null, scene: textScene([]) }
    expect((await request('/api/board/import', { method: 'POST', body })).status).toBe(201)
    expect((await request('/api/board/import', { method: 'POST', body })).status).toBe(201)
    const result = await readCounts()
    expect(result.counts.board).toBe(2)
    const boardItems = result.items.filter((item: { kind: string }) => item.kind === 'board')
    expect(boardItems).toHaveLength(2)
    expect(boardItems).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'board', id: native.metadata.id, title: 'Native' }),
      expect.objectContaining({ kind: 'board', id: body.boardId, title: 'Imported history' }),
    ]))
    expect(boards.listBoards()).toHaveLength(2)
  })

  it('imports a complete Board atomically and makes the endpoint idempotent by generated ID', async () => {
    const folderResponse = await request('/api/board-folders', {
      method: 'POST',
      body: { name: 'Imported' },
    })
    expect(folderResponse.status).toBe(201)
    const folder = await responseJson<{ id: string; boardCount: number }>(folderResponse)
    const body = {
      boardId: randomUUID(),
      title: '  Java 并发  ',
      folderId: folder.id,
      scene: textScene([{ id: 'imported-text', text: '外部 Excalidraw 死锁图' }]),
    }

    const createdResponse = await request('/api/board/import', { method: 'POST', body })
    expect(createdResponse.status).toBe(201)
    const created = await responseJson<BoardJson>(createdResponse)
    expect(created).toMatchObject({
      metadata: { id: body.boardId, title: 'Java 并发', folderId: folder.id, lastOpenedAt: null },
      sceneRecord: { revision: 0, scene: body.scene },
    })

    const retryResponse = await request('/api/board/import', { method: 'POST', body })
    expect(retryResponse.status).toBe(201)
    expect(await responseJson<BoardJson>(retryResponse)).toEqual(created)
    expect(await responseJson<BoardJson[]>(await request('/api/board'))).toHaveLength(1)

    const rollbackBoardId = randomUUID()
    expect(() => boards.repository.createBoardWithScene(
      rollbackBoardId,
      'Should roll back',
      now,
      null,
      scene([randomUUID()]),
    )).toThrow(expect.objectContaining({ code: 'BOARD_ASSET_REFERENCE_CONFLICT' }))
    expect(boards.repository.getBoard(rollbackBoardId)).toBeNull()

    const conflictResponse = await request('/api/board/import', {
      method: 'POST',
      body: { ...body, scene: textScene([{ id: 'different-text', text: 'different content' }]) },
    })
    expect(conflictResponse.status).toBe(409)
    expect(await responseJson(conflictResponse)).toMatchObject({ code: 'BOARD_ID_CONFLICT' })

    const invalidFolderResponse = await request('/api/board/import', {
      method: 'POST',
      body: { ...body, boardId: randomUUID(), folderId: randomUUID() },
    })
    expect(invalidFolderResponse.status).toBe(404)
    expect(await responseJson<BoardJson[]>(await request('/api/board'))).toHaveLength(1)
    const updatedFolder = (await responseJson<Array<{ id: string; boardCount: number }>>(
      await request('/api/board-folders'),
    )).find((item) => item.id === folder.id)
    expect(updatedFolder?.boardCount).toBe(1)
  })

  it('searches saved Board text with authenticated, uncached results and no activity writes', async () => {
    const exact = await createBoard({ title: '死锁' })
    const partial = await createBoard({ title: 'Java 并发与死锁' })
    const bodyOlder = await createBoard({ title: 'Concurrency notes' })
    now += 10
    const olderSave = await request(`/api/board/${bodyOlder.metadata.id}/scene`, {
      method: 'PUT',
      body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: textScene([
        { id: 'older-hit', text: '死锁的四个必要条件' },
      ]) },
    })
    expect(olderSave.status).toBe(200)

    const bodyNewer = await createBoard({ title: 'Database safety' })
    now += 20
    const newerSave = await request(`/api/board/${bodyNewer.metadata.id}/scene`, {
      method: 'PUT',
      body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: textScene([
        { id: 'first-hit', text: '锁等待形成死锁的原因' },
        { id: 'second-hit', text: '如何避免死锁' },
      ]) },
    })
    expect(newerSave.status).toBe(200)

    const before = await responseJson<{ updatedAt: number; lastOpenedAt: number | null }>(
      await request(`/api/board/${bodyNewer.metadata.id}/metadata`),
    )
    const unauthenticated = await request('/api/board/search', {
      method: 'POST', body: { query: '死锁' }, authenticated: false,
    })
    expect(unauthenticated.status).toBe(401)

    const response = await request('/api/board/search', { method: 'POST', body: { query: '死锁' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(response.headers.get('Pragma')).toBe('no-cache')
    const result = await responseJson<{ items: Array<Record<string, unknown>> }>(response)
    expect(result.items.map((item) => [item.boardId, item.match])).toEqual([
      [exact.metadata.id, 'title'],
      [partial.metadata.id, 'title'],
      [bodyNewer.metadata.id, 'body'],
      [bodyOlder.metadata.id, 'body'],
    ])
    expect(result.items[2]).toMatchObject({
      title: 'Database safety',
      match: 'body',
      snippet: '锁等待形成死锁的原因',
      elementId: 'first-hit',
      revision: 1,
    })
    expect(result.items.filter((item) => item.boardId === bodyNewer.metadata.id)).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain('second-hit')

    const after = await responseJson<{ updatedAt: number; lastOpenedAt: number | null }>(
      await request(`/api/board/${bodyNewer.metadata.id}/metadata`),
    )
    expect(after).toEqual(before)
  })

  it('ranks literal Board ID matches ahead of ordinary hits and respects the recycle bin', async () => {
    const id = '550e8400-e29b-41d4-a716-446655440000'
    const partialId = 'imported-' + id
    for (const [boardId, title] of [[id, id], [partialId, 'Imported diagram']] as const) {
      expect((await request('/api/board/import', {
        method: 'POST', body: { boardId, title, folderId: null, scene: textScene([]) },
      })).status).toBe(201)
    }
    const titleExact = (await createBoard({ title: id })).metadata.id
    const titlePartial = (await createBoard({ title: `Note about ${id}` })).metadata.id
    const bodyOnly = (await createBoard({ title: 'Searchable diagram' })).metadata.id
    expect((await request(`/api/board/${bodyOnly}/scene`, {
      method: 'PUT',
      body: { expectedRevision: 0, engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        scene: textScene([{ id: 'text-element', text: id }]) },
    })).status).toBe(200)
    const search = async (query: string, limit?: number) =>
      (await responseJson<{ items: Array<{ boardId: string; match: string }> }>(
        await request('/api/board/search', { method: 'POST', body: { query, limit } }),
      )).items.map(item => [item.boardId, item.match])
    expect(await search(`  ${id.toUpperCase()}  `)).toEqual([
      [id, 'id'], [titleExact, 'title'], [partialId, 'id'], [titlePartial, 'title'], [bodyOnly, 'body'],
    ])
    expect(await search(id, 1)).toEqual([[id, 'id']])
    for (const part of ['550E8400', '446655440000']) {
      expect(await search(part)).toContainEqual([id, 'id'])
    }
    expect(await search('550e8400-nonexistent')).toEqual([])
    expect((await request(`/api/board/${id}`, { method: 'DELETE' })).status).toBe(204)
    expect(await search(id, 1)).toEqual([[titleExact, 'title']])
    const recycled = (await trashKeys()).find(row => row.id === id)!
    expect((await mutateTrash(id, recycled.deletedAt, 'restore')).status).toBe(200)
    expect(await search(id, 1)).toEqual([[id, 'id']])
  })

  it('indexes only the current successfully saved revision and removes deleted text and Boards', async () => {
    const board = await createBoard({ title: 'SQL notes' })
    const save = (expectedRevision: number, elements: Array<{ id: string; text: string }>) => request(
      `/api/board/${board.metadata.id}/scene`,
      { method: 'PUT', body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision, scene: textScene(elements) } },
    )
    const search = async (query: string) => responseJson<{ items: Array<{ boardId: string; revision: number }> }>(
      await request('/api/board/search', { method: 'POST', body: { query } }),
    )

    expect((await save(0, [{ id: 'v1', text: 'Java 死锁' }])).status).toBe(200)
    expect((await search('死锁')).items).toMatchObject([{ boardId: board.metadata.id, revision: 1 }])

    now += 100
    expect((await save(1, [{ id: 'v2', text: 'Java 线程同步' }])).status).toBe(200)
    expect((await search('线程同步')).items).toMatchObject([{ boardId: board.metadata.id, revision: 2 }])
    expect((await search('死锁')).items).toEqual([])

    const stale = await save(1, [{ id: 'stale', text: '未提交的线程安全内容' }])
    expect(stale.status).toBe(409)
    expect((await search('未提交')).items).toEqual([])
    expect((await search('线程同步')).items).toHaveLength(1)

    now += 100
    expect((await save(2, [])).status).toBe(200)
    expect((await search('线程同步')).items).toEqual([])

    const deleted = await request(`/api/board/${board.metadata.id}`, { method: 'DELETE' })
    expect(deleted.status).toBe(204)
    expect((await search('SQL notes')).items).toEqual([])
  })

  it('bounds Board search requests and avoids scanning saved Scenes for empty queries', async () => {
    const empty = await request('/api/board/search', { method: 'POST', body: { query: '  ' } })
    expect(empty.status).toBe(200)
    expect(await responseJson(empty)).toEqual({ items: [] })

    const invalidQuery = await request('/api/board/search', { method: 'POST', body: { query: 42 } })
    expect(invalidQuery.status).toBe(400)
    const longQuery = await request('/api/board/search', { method: 'POST', body: { query: 'x'.repeat(121) } })
    expect(longQuery.status).toBe(400)
    const invalidLimit = await request('/api/board/search', { method: 'POST', body: { query: 'anything', limit: 51 } })
    expect(invalidLimit.status).toBe(400)
  })

  it('matches multiline and case-insensitive text literally without searching scene element IDs or shapes', async () => {
    const board = await createBoard({ title: 'Literal search checks' })
    const response = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 0,
        scene: textScene([
          { id: 'case-sensitive-id', text: `SELECT FOR UPDATE: ${'x'.repeat(220)} a+b ${'y'.repeat(220)}` },
          { id: 'multiline-id', text: '第一行\nSecond line 中文' },
          { id: 'shape-property', type: 'rectangle', text: 'shape-only-secret' },
        ]),
      },
    })
    expect(response.status).toBe(200)

    const caseMatch = await responseJson<{ items: Array<{ snippet: string }> }>(await request(
      '/api/board/search', { method: 'POST', body: { query: 'select for update' } },
    ))
    expect(caseMatch.items).toHaveLength(1)
    expect(caseMatch.items[0]?.snippet).toContain('SELECT FOR UPDATE')

    const literalMatch = await responseJson<{ items: Array<{ snippet: string }> }>(await request(
      '/api/board/search', { method: 'POST', body: { query: 'a+b' } },
    ))
    expect(literalMatch.items).toHaveLength(1)
    expect(literalMatch.items[0]?.snippet).toContain('a+b')
    expect(Array.from(literalMatch.items[0]?.snippet ?? '')).toHaveLength(160)

    const multiline = await responseJson<{ items: Array<{ snippet: string }> }>(await request(
      '/api/board/search', { method: 'POST', body: { query: '第一行 Second line' } },
    ))
    expect(multiline.items[0]?.snippet).toBe('第一行 Second line 中文')

    for (const query of ['case-sensitive-id', 'shape-only-secret']) {
      const notIndexed = await responseJson<{ items: unknown[] }>(await request(
        '/api/board/search', { method: 'POST', body: { query } },
      ))
      expect(notIndexed.items).toEqual([])
    }
  })

  it('searches a large saved canvas across multiple Boards within a bounded response time', async () => {
    const boardCount = 40
    const textElements = Array.from({ length: 250 }, (_, index) => ({
      id: `text-${index}`,
      text: index === 249 ? 'target-marker 查询性能' : `canvas element ${index} with unrelated text`,
    }))

    for (let index = 0; index < boardCount; index += 1) {
      const board = await createBoard({ title: `Performance board ${index}` })
      const response = await request(`/api/board/${board.metadata.id}/scene`, {
        method: 'PUT',
        body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: textScene(textElements) },
      })
      expect(response.status).toBe(200)
    }

    const startedAt = Date.now()
    const response = await request('/api/board/search', {
      method: 'POST', body: { query: 'target-marker', limit: 5 },
    })
    const elapsed = Date.now() - startedAt
    expect(response.status).toBe(200)
    const result = await responseJson<{ items: Array<{ match: string; snippet: string }> }>(response)
    expect(result.items).toHaveLength(5)
    expect(result.items[0]).toMatchObject({ match: 'body', snippet: 'target-marker 查询性能' })
    expect(elapsed).toBeLessThan(5000)
  })

  it('reads the latest preview without changing last-opened activity and requires authentication', async () => {
    const board = await createBoard({ title: 'Embedded diagram' })
    const url = `/api/board/${board.metadata.id}/preview`
    expect((await request(url, { authenticated: false })).status).toBe(401)
    now += 100
    const initial = await request(url)
    expect(initial.status).toBe(200)
    expect(initial.headers.get('Cache-Control')).toBe('no-store')
    expect(await responseJson(initial)).toMatchObject({ metadata: { lastOpenedAt: null }, sceneRecord: { revision: 0 } })
    const saved = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT', body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: scene() },
    })
    expect(saved.status).toBe(200)
    const result = await responseJson(await request(url))
    expect(result).toMatchObject({ metadata: { title: 'Embedded diagram', updatedAt: now, lastOpenedAt: null }, sceneRecord: { revision: 1 } })
    expect((await request(`/api/board/${randomUUID()}/preview`)).status).toBe(404)
  })

  it('lists, creates, gets, and renames Boards through the mounted routes', async () => {
    const emptyList = await request('/api/board')
    expect(emptyList.status).toBe(200)
    expect(await responseJson(emptyList)).toEqual([])

    const created = await createBoard({})
    expect(created.metadata).toMatchObject({
      title: 'Untitled Board',
      thumbnailAssetId: null,
      folderId: null,
      lastOpenedAt: null,
    })
    expect(created.sceneRecord).toMatchObject({
      boardId: created.metadata.id,
      engine: 'excalidraw',
      sceneVersion: CURRENT_BOARD_SCENE_VERSION,
      revision: 0,
      scene: {
        engineData: { elements: [], fileMap: {} },
        persistentAppState: {},
        assetRefs: [],
      },
    })

    const whitespace = await createBoard({ title: '   ' })
    expect(whitespace.metadata.title).toBe('Untitled Board')

    const listed = await request('/api/board')
    expect(await responseJson(listed)).toHaveLength(2)
    expect(JSON.stringify(await responseJson(await request('/api/board')))).not.toContain('sceneRecord')

    const got = await request(`/api/board/${created.metadata.id}`)
    expect(got.status).toBe(200)
    const opened = await responseJson<BoardJson>(got)
    expect(opened).toMatchObject({
      ...created,
      metadata: {
        ...created.metadata,
        lastOpenedAt: now,
      },
    })
    expect(opened.metadata.updatedAt).toBe(created.metadata.updatedAt)

    const metadataOnly = await request(`/api/board/${created.metadata.id}/metadata`)
    expect(metadataOnly.status).toBe(200)
    expect(await responseJson(metadataOnly)).toMatchObject({
      id: created.metadata.id,
      title: created.metadata.title,
      lastOpenedAt: now,
      updatedAt: created.metadata.updatedAt,
    })

    const renamed = await request(`/api/board/${created.metadata.id}`, {
      method: 'PATCH',
      body: { title: '  New Title  ' },
    })
    expect(renamed.status).toBe(200)
    expect(await responseJson(renamed)).toMatchObject({ title: 'New Title' })

    const resetTitle = await request(`/api/board/${created.metadata.id}`, {
      method: 'PATCH',
      body: { title: '   ' },
    })
    expect(resetTitle.status).toBe(200)
    expect(await responseJson(resetTitle)).toMatchObject({ title: 'Untitled Board' })

    const missing = await request(`/api/board/${randomUUID()}`)
    expect(missing.status).toBe(404)
    expect(await responseJson(missing)).toMatchObject({ code: 'BOARD_NOT_FOUND' })
  })

  it('creates folders, creates and moves Boards within them, and deletes folders without deleting Boards', async () => {
    const rootBoard = await createBoard({ title: 'Root board' })
    const folderAResponse = await request('/api/board-folders', {
      method: 'POST',
      body: { name: '  Work  ' },
    })
    expect(folderAResponse.status).toBe(201)
    const folderA = await responseJson<{ id: string; name: string; boardCount: number }>(folderAResponse)
    expect(folderA).toMatchObject({ name: 'Work', boardCount: 0 })

    const folderBResponse = await request('/api/board-folders', {
      method: 'POST',
      body: { name: 'Learning' },
    })
    expect(folderBResponse.status).toBe(201)
    const folderB = await responseJson<{ id: string; name: string; boardCount: number }>(folderBResponse)

    const inA = await createBoard({ title: 'In A', folderId: folderA.id })
    expect(inA.metadata.folderId).toBe(folderA.id)
    const originalUpdatedAt = inA.metadata.updatedAt

    const renamed = await request(`/api/board-folders/${folderA.id}`, {
      method: 'PATCH',
      body: { name: '  Projects  ' },
    })
    expect(renamed.status).toBe(200)
    expect(await responseJson(renamed)).toMatchObject({ id: folderA.id, name: 'Projects', boardCount: 1 })

    const movedIntoA = await request(`/api/board/${rootBoard.metadata.id}/folder`, {
      method: 'PATCH',
      body: { folderId: folderA.id },
    })
    expect(movedIntoA.status).toBe(200)
    expect(await responseJson(movedIntoA)).toMatchObject({ id: rootBoard.metadata.id, folderId: folderA.id })

    const movedIntoB = await request(`/api/board/${inA.metadata.id}/folder`, {
      method: 'PATCH',
      body: { folderId: folderB.id },
    })
    expect(movedIntoB.status).toBe(200)
    expect(await responseJson(movedIntoB)).toMatchObject({ folderId: folderB.id, updatedAt: originalUpdatedAt })

    const movedToRoot = await request(`/api/board/${inA.metadata.id}/folder`, {
      method: 'PATCH',
      body: { folderId: null },
    })
    expect(movedToRoot.status).toBe(200)
    expect(await responseJson(movedToRoot)).toMatchObject({ folderId: null, updatedAt: originalUpdatedAt })

    const invalidMove = await request(`/api/board/${inA.metadata.id}/folder`, {
      method: 'PATCH',
      body: { folderId: randomUUID() },
    })
    expect(invalidMove.status).toBe(404)
    expect(await responseJson(invalidMove)).toMatchObject({ code: 'BOARD_FOLDER_NOT_FOUND' })

    const folders = await responseJson<Array<{ id: string; boardCount: number }>>(await request('/api/board-folders'))
    expect(folders.find((folder) => folder.id === folderA.id)?.boardCount).toBe(1)
    expect(folders.find((folder) => folder.id === folderB.id)?.boardCount).toBe(0)

    const beforeDelete = await responseJson<BoardJson>(await request(`/api/board/${rootBoard.metadata.id}`))
    const deleted = await request(`/api/board-folders/${folderA.id}`, { method: 'DELETE' })
    expect(deleted.status).toBe(204)
    const afterDelete = await responseJson<BoardJson>(await request(`/api/board/${rootBoard.metadata.id}`))
    expect(afterDelete.metadata.folderId).toBeNull()
    expect(afterDelete.sceneRecord).toEqual(beforeDelete.sceneRecord)
    const foldersAfterDelete = await responseJson<Array<{ id: string }>>(await request('/api/board-folders'))
    expect(foldersAfterDelete.some((folder) => folder.id === folderA.id)).toBe(false)
    expect((await request(`/api/board/${inA.metadata.id}`)).status).toBe(200)
  })

  it('rejects invalid folder names and creates a root Board when folderId is null', async () => {
    const empty = await request('/api/board-folders', { method: 'POST', body: { name: '   ' } })
    expect(empty.status).toBe(400)
    expect(await responseJson(empty)).toMatchObject({ code: 'BOARD_VALIDATION_ERROR' })

    const tooLong = await request('/api/board-folders', { method: 'POST', body: { name: 'x'.repeat(81) } })
    expect(tooLong.status).toBe(400)

    const nested = await request('/api/board-folders', { method: 'POST', body: { name: 'Nested', parentId: randomUUID() } })
    expect(nested.status).toBe(400)

    const root = await createBoard({ title: 'Explicit root', folderId: null })
    expect(root.metadata.folderId).toBeNull()
  })

  it('saves scenes, enforces revision CAS, ignores client-owned fields, and fails atomically for missing Assets', async () => {
    const board = await createBoard()
    const assetId = randomUUID()
    expect((await uploadAsset(assetId)).status).toBe(200)

    now += 100
    const saved = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 0,
        revision: 999,
        serverRevision: 999,
        owner_type: 'attacker-controlled',
        owner_id: 'attacker-controlled',
        purpose: 'attacker-controlled',
        updatedAt: 1,
        createdAt: 1,
        scene: scene([assetId]),
      },
    })
    expect(saved.status).toBe(200)
    expect(await responseJson(saved)).toEqual({ revision: 1, updatedAt: now })

    const stale = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 0,
        scene: scene([]),
      },
    })
    expect(stale.status).toBe(409)
    expect(await responseJson(stale)).toMatchObject({ code: 'BOARD_SCENE_REVISION_CONFLICT' })

    const before = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    const missingAssetId = randomUUID()
    const missing = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 1,
        scene: scene([missingAssetId]),
      },
    })
    expect(missing.status).toBe(404)
    expect(await responseJson(missing)).toMatchObject({ code: 'ASSET_NOT_FOUND' })

    const after = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    expect(after.sceneRecord).toEqual(before.sceneRecord)
    expect(after.metadata.updatedAt).toBe(before.metadata.updatedAt)
  })

  it('rejects an invalid Scene asset invariant without changing revision or references', async () => {
    const board = await createBoard()
    const assetId = randomUUID()
    expect((await uploadAsset(assetId)).status).toBe(200)

    const saved = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 0,
        scene: scene([assetId]),
      },
    })
    expect(saved.status).toBe(200)
    const before = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))

    const invalid = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 1,
        scene: {
          engineData: {
            elements: [{ id: 'image-invalid', type: 'image', fileId: 'file-a', isDeleted: false }],
            fileMap: { 'file-a': assetId },
          },
          persistentAppState: {},
          assetRefs: [],
        },
      },
    })
    expect(invalid.status).toBe(400)
    expect(await responseJson(invalid)).toMatchObject({ code: 'BOARD_VALIDATION_ERROR' })

    const after = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    expect(after.sceneRecord).toEqual(before.sceneRecord)
    expect(after.metadata.updatedAt).toBe(before.metadata.updatedAt)
    expect((await request(`/api/assets/${assetId}`)).status).toBe(200)
  })

  it('persists a material-instantiated SVG Asset through reload after the source Material is deleted', async () => {
    const board = await createBoard({ title: 'Material lifecycle' })
    const materialResponse = await request('/api/board-materials', {
      method: 'POST',
      body: { name: 'MySQL', svg: SVG.toString('utf8') },
    })
    expect(materialResponse.status).toBe(201)
    const material = await responseJson<{ id: string; name: string; svg: string }>(materialResponse)
    expect(material).toMatchObject({ name: 'MySQL', svg: SVG.toString('utf8') })

    const assetId = randomUUID()
    expect((await uploadAsset(assetId, SVG, 'image/svg+xml')).status).toBe(200)
    const engineFileId = 'material-file-1'
    const persistedScene = {
      engineData: {
        elements: [{ id: 'material-image-1', type: 'image', fileId: engineFileId, isDeleted: false, version: 1 }],
        fileMap: { [engineFileId]: assetId },
      },
      persistentAppState: {},
      assetRefs: [assetId],
    }

    now += 100
    const saved = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 0,
        scene: persistedScene,
      },
    })
    expect(saved.status).toBe(200)
    expect(await responseJson(saved)).toEqual({ revision: 1, updatedAt: now })

    const firstReload = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    const firstSceneJson = JSON.stringify(firstReload.sceneRecord.scene)
    expect(firstReload.sceneRecord.revision).toBe(1)
    expect(firstReload.sceneRecord.scene.assetRefs).toEqual([assetId])
    expect(firstReload.sceneRecord.scene.engineData).toMatchObject({
      elements: [expect.objectContaining({ type: 'image', fileId: engineFileId })],
      fileMap: { [engineFileId]: assetId },
    })
    expect(firstSceneJson).not.toContain(material.id)
    expect(firstSceneJson).not.toMatch(/materialId|boardMaterialId|sourceMaterialId/)

    const asset = await request(`/api/assets/${assetId}`)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('Content-Type')).toBe('image/svg+xml')
    expect(new Uint8Array(await asset.arrayBuffer())).toEqual(new Uint8Array(SVG))

    expect((await request(`/api/board-materials/${material.id}/archive`, { method: 'POST' })).status).toBe(200)
    expect((await request(`/api/board-materials/${material.id}`, { method: 'DELETE' })).status).toBe(204)

    now += 100
    const afterSourceDelete = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    expect(afterSourceDelete.sceneRecord).toEqual(firstReload.sceneRecord)
    expect(JSON.stringify(afterSourceDelete.sceneRecord.scene)).not.toContain(material.id)
    const assetAfterSourceDelete = await request(`/api/assets/${assetId}`)
    expect(assetAfterSourceDelete.status).toBe(200)
    expect(assetAfterSourceDelete.headers.get('Content-Type')).toBe('image/svg+xml')
  })

  it('keeps Board revision, updatedAt, and thumbnail stable across Material mutations and upload', async () => {
    const board = await createBoard({ title: 'Material isolation' })
    const sceneAssetId = randomUUID()
    const thumbnailAssetId = randomUUID()
    expect((await uploadAsset(sceneAssetId, PNG_A)).status).toBe(200)
    expect((await uploadAsset(thumbnailAssetId, PNG_B)).status).toBe(200)

    now += 100
    const saved = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: {
        engine: 'excalidraw',
        sceneVersion: CURRENT_BOARD_SCENE_VERSION,
        expectedRevision: 0,
        scene: {
          engineData: {
            elements: [{ id: 'scene-image-1', type: 'image', fileId: 'scene-file-1', isDeleted: false }],
            fileMap: { 'scene-file-1': sceneAssetId },
          },
          persistentAppState: {},
          assetRefs: [sceneAssetId],
        },
      },
    })
    expect(saved.status).toBe(200)
    now += 100
    const thumbnail = await request(`/api/board/${board.metadata.id}/thumbnail`, {
      method: 'PUT',
      body: { assetId: thumbnailAssetId },
    })
    expect(thumbnail.status).toBe(200)

    const baseline = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    const stableMetadata = {
      revision: baseline.sceneRecord.revision,
      updatedAt: baseline.metadata.updatedAt,
      thumbnailAssetId: baseline.metadata.thumbnailAssetId,
    }
    const expectStableBoard = async (): Promise<void> => {
      const current = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
      expect({
        revision: current.sceneRecord.revision,
        updatedAt: current.metadata.updatedAt,
        thumbnailAssetId: current.metadata.thumbnailAssetId,
      }).toEqual(stableMetadata)
    }

    const materialResponse = await request('/api/board-materials', {
      method: 'POST',
      body: { name: 'Isolation', svg: SVG.toString('utf8') },
    })
    const material = await responseJson<{ id: string }>(materialResponse)
    await expectStableBoard()

    now += 100
    expect((await request(`/api/board-materials/${material.id}`, {
      method: 'PATCH',
      body: { name: 'Renamed isolation' },
    })).status).toBe(200)
    await expectStableBoard()

    now += 100
    expect((await request(`/api/board-materials/${material.id}/archive`, { method: 'POST' })).status).toBe(200)
    await expectStableBoard()

    now += 100
    expect((await request(`/api/board-materials/${material.id}/restore`, { method: 'POST' })).status).toBe(200)
    await expectStableBoard()

    now += 100
    expect((await request(`/api/board-materials/${material.id}/archive`, { method: 'POST' })).status).toBe(200)
    expect((await request(`/api/board-materials/${material.id}`, { method: 'DELETE' })).status).toBe(204)
    await expectStableBoard()
  })

  it('sets and clears thumbnails without changing Board updatedAt', async () => {
    const board = await createBoard()
    const firstId = randomUUID()
    const secondId = randomUUID()
    expect((await uploadAsset(firstId, PNG_A)).status).toBe(200)
    expect((await uploadAsset(secondId, PNG_B)).status).toBe(200)

    now += 100
    const first = await request(`/api/board/${board.metadata.id}/thumbnail`, {
      method: 'PUT',
      body: { assetId: firstId },
    })
    expect(first.status).toBe(200)
    expect(await responseJson(first)).toEqual({ thumbnailAssetId: firstId })
    const afterFirst = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    expect(afterFirst.metadata).toMatchObject({
      thumbnailAssetId: firstId,
      updatedAt: board.metadata.updatedAt,
    })

    now += 100
    const second = await request(`/api/board/${board.metadata.id}/thumbnail`, {
      method: 'PUT',
      body: { assetId: secondId },
    })
    expect(second.status).toBe(200)
    expect(await responseJson(second)).toEqual({ thumbnailAssetId: secondId })
    expect((await request(`/api/assets/${firstId}`)).status).toBe(404)

    const cleared = await request(`/api/board/${board.metadata.id}/thumbnail`, {
      method: 'PUT',
      body: { assetId: null },
    })
    expect(cleared.status).toBe(200)
    expect(await responseJson(cleared)).toEqual({ thumbnailAssetId: null })
    const afterClear = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    expect(afterClear.metadata).toMatchObject({
      thumbnailAssetId: null,
      updatedAt: board.metadata.updatedAt,
    })
    expect((await request(`/api/assets/${secondId}`)).status).toBe(404)
  })

  it('hides a recycled Board from normal lists and blocks stale writes while preserving its scene and thumbnail', async () => {
    const folder = boards.createBoardFolder({ name: 'Source' })
    const { metadata: { id } } = await createBoard({ title: 'Recyclable', folderId: folder.id })
    const assetId = randomUUID()
    const thumbnailId = randomUUID()
    expect((await uploadAsset(assetId)).status).toBe(200)
    expect((await uploadAsset(thumbnailId, PNG_B)).status).toBe(200)
    const originalScene = scene([assetId])
    const save = { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: originalScene }
    expect((await request(`/api/board/${id}/scene`, { method: 'PUT', body: save })).status).toBe(200)
    expect((await request(`/api/board/${id}/thumbnail`, { method: 'PUT', body: { assetId: thumbnailId } })).status).toBe(200)
    const original = await responseJson<BoardJson>(await request(`/api/board/${id}/preview`))
    const deletedAt = ++now
    expect((await request(`/api/board/${id}`, { method: 'DELETE' })).status).toBe(204)
    now++
    expect((await request(`/api/board/${id}`, { method: 'DELETE' })).status).toBe(204)
    expect(await responseJson(await request('/api/board/trash'))).toEqual({ boards: [{ ...original.metadata, deletedAt }] })
    expect(await responseJson(await request('/api/board'))).toEqual([])
    expect(await responseJson(await request('/api/board/search', { method: 'POST', body: { query: 'Recyclable' } }))).toEqual({ items: [] })
    expect(boards.listBoardFolders()[0]?.boardCount).toBe(0)
    expect(await responseJson(await request(`/api/board/${id}/preview`))).toMatchObject({ code: 'BOARD_IN_TRASH' })
    expect((await request(`/api/board/${id}/scene`, { method: 'PUT', body: { ...save, expectedRevision: 1 } })).status).toBe(404)
    expect((await request(`/api/board/${id}/thumbnail`, { method: 'PUT', body: { assetId: null } })).status).toBe(404)
    expect((await request('/api/board/import', { method: 'POST', body: {
      boardId: id, title: 'Recyclable', folderId: folder.id, scene: originalScene,
    } })).status).toBe(409)
    expect((await request(`/api/assets/${thumbnailId}/unreferenced`, { method: 'DELETE' })).status).toBe(409)

    expect(await responseJson(await mutateTrash(id, deletedAt, 'restore'))).toEqual(original.metadata)
    expect(await responseJson(await request(`/api/board/${id}/preview`))).toEqual(original)
    expect((await mutateTrash(id, deletedAt)).status).toBe(409)
    boards.deleteBoard(id)
    boards.deleteBoardFolder(folder.id)
    expect(boards.restoreBoard(id, boards.repository.boardDeletedAt(id)!)).toMatchObject({ id, folderId: null, createdAt: original.metadata.createdAt })
  })

  it('expires only Boards recycled for at least 30 days', async () => {
    const stale = (await createBoard()).metadata.id
    const recent = (await createBoard()).metadata.id
    const active = (await createBoard()).metadata.id
    boards.deleteBoard(stale)
    now += BOARD_RECYCLE_BIN_RETENTION_MS - 1
    boards.deleteBoard(recent)
    expect(await boards.purgeExpiredBoards()).toMatchObject({ purgedCount: 0 })
    now++
    expect(await boards.purgeExpiredBoards()).toMatchObject({ purgedCount: 1 })
    expect(boards.listTrashedBoards().map(row => row.id)).toEqual([recent])
    expect(boards.listBoards().map(row => row.id)).toEqual([active])
  })

  it('rejects both stale operations and duplicate permanent deletion across same-tick lifecycles', async () => {
    const id = (await createBoard()).metadata.id
    expect((await request(`/api/board/${id}`, { method: 'DELETE' })).status).toBe(204)
    const [first] = await trashKeys()
    expect((await request(`/api/board/trash/${id}`, { method: 'DELETE', body: {} })).status).toBe(400)
    expect((await mutateTrash(id, first!.deletedAt, 'restore')).status).toBe(200)
    expect(await responseJson(await mutateTrash(id, first!.deletedAt))).toMatchObject({ code: 'BOARD_TRASH_CHANGED' })
    // Keep the same clock tick and recreate the service, as after restart.
    boards = new BoardService(db, { now: () => now, vault: path.join(root, 'vault'), storage })
    __setBoardServiceForTesting(boards)
    expect((await request(`/api/board/${id}`, { method: 'DELETE' })).status).toBe(204)
    const [second] = await trashKeys()
    expect(second!.deletedAt).toBeGreaterThan(first!.deletedAt)
    for (const action of ['purge', 'restore'] as const) {
      const conflict = await mutateTrash(id, first!.deletedAt, action)
      expect(conflict.status).toBe(409)
      expect(await responseJson(conflict)).toMatchObject({ code: 'BOARD_TRASH_CHANGED' })
    }
    expect(await trashKeys()).toEqual([second])
    const simultaneous = await Promise.all([mutateTrash(id, second!.deletedAt), mutateTrash(id, second!.deletedAt)])
    expect(simultaneous.map(response => response.status).sort()).toEqual([204, 409])
    expect(await trashKeys()).toEqual([])
  })

  it('clears only the confirmed set and rejects a stale batch without deleting any part', async () => {
    const active = (await createBoard()).metadata.id
    const first = (await createBoard()).metadata.id
    const second = (await createBoard()).metadata.id
    const newcomer = (await createBoard()).metadata.id
    boards.deleteBoard(first)
    boards.deleteBoard(second)
    const confirmed = await trashKeys()
    const clear = (keys: BoardTrashKey[]) => request('/api/board/trash', { method: 'DELETE', body: { boards: keys } })
    expect((await request('/api/board/trash', { method: 'DELETE', authenticated: false })).status).toBe(401)
    expect((await request('/api/board/trash', { method: 'DELETE', body: {} })).status).toBe(400)
    expect((await clear([confirmed[0]!, confirmed[0]!])).status).toBe(400)
    boards.deleteBoard(newcomer)
    const old = confirmed.find(key => key.id === first)!
    expect((await mutateTrash(first, old.deletedAt, 'restore')).status).toBe(200)
    boards.deleteBoard(first)
    const current = await trashKeys()
    const stale = await clear(confirmed)
    expect(stale.status).toBe(409)
    expect(await responseJson(stale)).toMatchObject({ code: 'BOARD_TRASH_CHANGED' })
    expect(await trashKeys()).toEqual(current)
    expect(await responseJson(await clear(current.filter(key => key.id !== newcomer)))).toMatchObject({ purgedCount: 2 })
    expect(await trashKeys()).toEqual(current.filter(key => key.id === newcomer))
    expect(boards.listBoards().map(row => row.id)).toEqual([active])
  })

  it('does not let the automatic sweep purge a row restored and deleted during reference verification', async () => {
    const { metadata: { id } } = await createBoard()
    expect(boards.repository.trashBoard(id, now - BOARD_RECYCLE_BIN_RETENTION_MS)).toBe(true)
    const [first] = await trashKeys()
    const refresh = vi.spyOn(getAttachmentReferenceIndex(db, path.join(root, 'vault')), 'refreshForCleanup')
      .mockImplementationOnce(async () => {
        expect((await mutateTrash(id, first!.deletedAt, 'restore')).status).toBe(200)
        expect((await request(`/api/board/${id}`, { method: 'DELETE' })).status).toBe(204)
        return true
      })
    try {
      expect(await boards.purgeExpiredBoards()).toMatchObject({ purgedCount: 0 })
      expect(await trashKeys()).toEqual([{ id, deletedAt: now }])
    } finally { refresh.mockRestore() }
  })

  it('never removes a directly referenced Note image when the last Board is purged', async () => {
    const { metadata: { id } } = await createBoard()
    const assetId = randomUUID()
    expect((await uploadAsset(assetId)).status).toBe(200)
    const saved = await request(`/api/board/${id}/scene`, {
      method: 'PUT',
      body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: scene([assetId]) },
    })
    expect(saved.status).toBe(200)
    const inbox = path.join(root, 'vault', 'inbox')
    await fs.mkdir(inbox)
    await fs.writeFile(path.join(inbox, 'note.md'), `![Retain](/api/assets/${assetId})`)
    boards.deleteBoard(id)
    expect((await purgeLatestTrash(id)).status).toBe(204)
    expect((await request(`/api/assets/${assetId}`)).status).toBe(200)
  })

  it('retains shared Assets until the last Board is permanently deleted', async () => {
    const first = await createBoard({ title: 'First' })
    const second = await createBoard({ title: 'Second' })
    const assetId = randomUUID()
    expect((await uploadAsset(assetId)).status).toBe(200)

    for (const boardId of [first.metadata.id, second.metadata.id]) {
      const saved = await request(`/api/board/${boardId}/scene`, {
        method: 'PUT',
        body: {
          engine: 'excalidraw',
          sceneVersion: CURRENT_BOARD_SCENE_VERSION,
          expectedRevision: 0,
          scene: scene([assetId]),
        },
      })
      expect(saved.status).toBe(200)
    }

    expect((await request(`/api/board/${first.metadata.id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await request(`/api/board/${first.metadata.id}`)).status).toBe(404)
    expect((await request(`/api/assets/${assetId}`)).status).toBe(200)

    expect((await request(`/api/board/${second.metadata.id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await request(`/api/board/${second.metadata.id}`)).status).toBe(404)
    expect((await request(`/api/assets/${assetId}`)).status).toBe(200)
    expect((await purgeLatestTrash(first.metadata.id)).status).toBe(204)
    expect((await request(`/api/assets/${assetId}`)).status).toBe(200)
    expect((await purgeLatestTrash(second.metadata.id)).status).toBe(204)
    expect((await request(`/api/assets/${assetId}`)).status).toBe(404)
  })
})

describe('Asset HTTP API', () => {
  it.each([
    ['image/png', PNG_A],
    ['image/jpeg', JPEG],
    ['image/gif', GIF],
    ['image/webp', WEBP],
    ['image/avif', AVIF],
    ['image/svg+xml', SVG],
  ] as const)('accepts a valid %s signature and returns exact bytes', async (mimeType, data) => {
    const assetId = randomUUID()
    const uploaded = await uploadAsset(assetId, data, `${mimeType}; charset=binary`)
    expect(uploaded.status).toBe(200)
    const metadata = await responseJson<Record<string, unknown>>(uploaded)
    expect(metadata).toMatchObject({
      id: assetId,
      mimeType,
      byteSize: data.byteLength,
    })
    expect(metadata).not.toHaveProperty('storageKey')
    expect(metadata).not.toHaveProperty('createdAt')

    const read = await request(`/api/assets/${assetId}`)
    expect(read.status).toBe(200)
    expect(read.headers.get('Content-Type')).toBe(mimeType)
    expect(read.headers.get('Content-Length')).toBe(String(data.byteLength))
    expect(read.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable')
    expect(read.headers.get('ETag')).toMatch(/^"[0-9a-f]{64}"$/)
    if (mimeType === 'image/svg+xml') {
      expect(read.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:")
    } else {
      expect(read.headers.get('Content-Security-Policy')).toBeNull()
    }
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(new Uint8Array(data))
  })

  it('serves sanitized SVG only from the dedicated preview read while preserving the original Asset', async () => {
    const assetId = randomUUID()
    const originalSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" /></svg>')
    expect((await uploadAsset(assetId, originalSvg, 'image/svg+xml')).status).toBe(200)

    const preview = await request(`/api/assets/${assetId}/preview`)
    expect(preview.status).toBe(200)
    expect(preview.headers.get('cache-control')).toBe('no-store')
    expect(preview.headers.get('content-security-policy')).toContain("script-src 'none'")
    const safeText = await preview.text()
    expect(safeText).toContain('<rect')
    expect(safeText).not.toContain('<script')
    expect(safeText).not.toContain('onload')

    const original = await request(`/api/assets/${assetId}`)
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(new Uint8Array(originalSvg))

    const unsafeId = randomUUID()
    const unsafeSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10" /></svg>')
    expect((await uploadAsset(unsafeId, unsafeSvg, 'image/svg+xml')).status).toBe(200)
    const unsafePreview = await request(`/api/assets/${unsafeId}/preview`)
    expect(unsafePreview.status).toBe(422)
    expect(await unsafePreview.json()).toMatchObject({ code: 'ASSET_PREVIEW_UNSAFE' })
  })

  it('cleans only unreferenced Assets and treats missing Assets as already clean', async () => {
    const orphanId = randomUUID()
    expect((await uploadAsset(orphanId)).status).toBe(200)
    expect((await request(`/api/assets/${orphanId}/unreferenced`, { method: 'DELETE' })).status).toBe(204)
    expect((await request(`/api/assets/${orphanId}`)).status).toBe(404)
    expect((await request(`/api/assets/${orphanId}/unreferenced`, { method: 'DELETE' })).status).toBe(204)

    const sceneBoard = await createBoard({ title: 'Referenced scene asset' })
    const sceneAssetId = randomUUID()
    expect((await uploadAsset(sceneAssetId)).status).toBe(200)
    expect((await request(`/api/board/${sceneBoard.metadata.id}/scene`, {
      method: 'PUT',
      body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: scene([sceneAssetId]) },
    })).status).toBe(200)
    expect((await request(`/api/assets/${sceneAssetId}/unreferenced`, { method: 'DELETE' })).status).toBe(409)
    expect((await request(`/api/assets/${sceneAssetId}`)).status).toBe(200)

    const thumbnailBoard = await createBoard({ title: 'Referenced thumbnail asset' })
    const thumbnailAssetId = randomUUID()
    expect((await uploadAsset(thumbnailAssetId, PNG_B)).status).toBe(200)
    expect((await request(`/api/board/${thumbnailBoard.metadata.id}/thumbnail`, {
      method: 'PUT',
      body: { assetId: thumbnailAssetId },
    })).status).toBe(200)
    expect((await request(`/api/assets/${thumbnailAssetId}/unreferenced`, { method: 'DELETE' })).status).toBe(409)
    expect((await request(`/api/assets/${thumbnailAssetId}`)).status).toBe(200)
  })

  it('rejects invalid IDs before persistence', async () => {
    const persist = vi.spyOn(boards.assets, 'persistAsset')
    const response = await request('/api/assets/not-a-uuid', {
      method: 'PUT',
      body: PNG_A,
      headers: { 'Content-Type': 'image/png' },
    })
    expect(response.status).toBe(400)
    expect(await responseJson(response)).toMatchObject({ code: 'INVALID_ASSET_ID' })
    expect(persist).not.toHaveBeenCalled()
    persist.mockRestore()
  })

  it('rejects MIME mismatches, unsupported MIME types, and empty bodies', async () => {
    const mismatch = await uploadAsset(randomUUID(), JPEG, 'image/png')
    expect(mismatch.status).toBe(415)
    expect(await responseJson(mismatch)).toMatchObject({ code: 'ASSET_MIME_MISMATCH' })

    const svgMismatch = await uploadAsset(randomUUID(), Buffer.from('plain text, not SVG'), 'image/svg+xml')
    expect(svgMismatch.status).toBe(415)
    expect(await responseJson(svgMismatch)).toMatchObject({ code: 'ASSET_MIME_MISMATCH' })

    const unsupported = await uploadAsset(randomUUID(), PNG_A, 'image/bmp')
    expect(unsupported.status).toBe(415)
    expect(await responseJson(unsupported)).toMatchObject({ code: 'UNSUPPORTED_ASSET_MIME' })

    const empty = await uploadAsset(randomUUID(), Buffer.alloc(0), 'image/png')
    expect(empty.status).toBe(400)
    expect(await responseJson(empty)).toMatchObject({ code: 'ASSET_EMPTY_BODY' })
  })

  it('supports idempotent replay but never overwrites different content', async () => {
    const assetId = randomUUID()
    const first = await uploadAsset(assetId, PNG_A)
    const firstBody = await responseJson(first)
    expect(first.status).toBe(200)

    const replay = await uploadAsset(assetId, PNG_A, 'image/png')
    expect(replay.status).toBe(200)
    expect(await responseJson(replay)).toEqual(firstBody)

    const conflict = await uploadAsset(assetId, PNG_B)
    expect(conflict.status).toBe(409)
    expect(await responseJson(conflict)).toMatchObject({ code: 'ASSET_ID_CONFLICT' })
    expect(new Uint8Array(await (await request(`/api/assets/${assetId}`)).arrayBuffer())).toEqual(new Uint8Array(PNG_A))
  })

  it('rejects known and unknown oversized request bodies before persistence', async () => {
    const knownId = randomUUID()
    const known = await uploadAsset(knownId, PNG_A, 'image/png', {
      'Content-Length': String(BOARD_ASSET_MAX_BYTES + 1),
    })
    expect(known.status).toBe(413)
    expect(await responseJson(known)).toMatchObject({ code: 'ASSET_TOO_LARGE' })
    expect(boards.assets.getAssetMetadata(knownId)).toBeNull()

    const unknownId = randomUUID()
    const unknownBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(BOARD_ASSET_MAX_BYTES))
        controller.enqueue(new Uint8Array([0]))
        controller.close()
      },
    })
    const unknown = await uploadAsset(unknownId, unknownBody, 'image/png')
    expect(unknown.status).toBe(413)
    expect(await responseJson(unknown)).toMatchObject({ code: 'ASSET_TOO_LARGE' })
    expect(boards.assets.getAssetMetadata(unknownId)).toBeNull()
  })

  it('keeps an orphan binary fail-closed at the HTTP boundary', async () => {
    const assetId = randomUUID()
    await storage.createAssetBinary(assetId, PNG_A)

    const response = await uploadAsset(assetId, PNG_A)
    expect(response.status).toBe(409)
    expect(await responseJson(response)).toMatchObject({ code: 'ASSET_BINARY_CONFLICT' })
    expect(boards.assets.getAssetMetadata(assetId)).toBeNull()
    expect(await fs.readFile(storage.pathForAssetId(assetId))).toEqual(PNG_A)
  })

  it('fails closed when GET finds metadata without a physical binary', async () => {
    const assetId = randomUUID()
    expect((await uploadAsset(assetId)).status).toBe(200)
    await fs.unlink(storage.pathForAssetId(assetId))

    const response = await request(`/api/assets/${assetId}`)
    expect(response.status).toBe(500)
    const body = await responseJson(response)
    expect(body).toEqual({ error: 'Asset binary is unavailable.', code: 'ASSET_BINARY_MISSING' })
    expect(JSON.stringify(body)).not.toContain(root)
  })

  it('reports pending cleanup after a Board scene is committed and allows a retry', async () => {
    const board = await createBoard()
    const assetId = randomUUID()
    expect((await uploadAsset(assetId)).status).toBe(200)
    expect((await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: scene([assetId]) },
    })).status).toBe(200)

    __setDurableArtifactTestHooksForTesting({
      beforeDurableArtifactUnlink: () => { throw new Error('cleanup unavailable') },
    })
    const response = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 1, scene: scene([]) },
    })
    expect(response.status).toBe(202)
    const body = await responseJson(response)
    expect(body).toMatchObject({ revision: 2, cleanupPendingAssetIds: [assetId] })
    expect(await responseJson(await request(`/api/board/${board.metadata.id}`))).toMatchObject({
      sceneRecord: { revision: 2, scene: { assetRefs: [] } },
    })
    expect((await request(`/api/assets/${assetId}`)).status).toBe(404)
    expect(await fs.readFile(storage.pathForAssetId(assetId))).toEqual(PNG_A)
    __setDurableArtifactTestHooksForTesting(null)
    expect((await request(`/api/assets/${assetId}/unreferenced`, { method: 'DELETE' })).status).toBe(204)
    await expect(fs.stat(storage.pathForAssetId(assetId))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('journals permanent Board cleanup and permits a retry after a binary deletion fails', async () => {
    const board = await createBoard()
    const assetId = randomUUID()
    expect((await uploadAsset(assetId)).status).toBe(200)
    expect((await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: { engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0, scene: scene([assetId]) },
    })).status).toBe(200)
    __setDurableArtifactTestHooksForTesting({
      beforeDurableArtifactUnlink: () => { throw new Error('cleanup unavailable') },
    })

    expect((await request(`/api/board/${board.metadata.id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await request(`/api/assets/${assetId}`)).status).toBe(200)
    const response = await purgeLatestTrash(board.metadata.id)

    expect(response.status).toBe(202)
    expect(await responseJson(response)).toEqual({ deleted: true, cleanupPendingAssetIds: [assetId] })
    expect((await request(`/api/board/${board.metadata.id}`)).status).toBe(404)
    expect((await request(`/api/assets/${assetId}`)).status).toBe(404)
    __setDurableArtifactTestHooksForTesting(null)
    expect((await request(`/api/assets/${assetId}/unreferenced`, { method: 'DELETE' })).status).toBe(204)
    await expect(fs.stat(storage.pathForAssetId(assetId))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('maps malformed JSON and enforces the Scene JSON body limit before parsing', async () => {
    const board = await createBoard()
    const malformed = await request(`/api/board/${board.metadata.id}/thumbnail`, {
      method: 'PUT',
      body: '{not-json',
      headers: { 'Content-Type': 'application/json' },
    })
    expect(malformed.status).toBe(400)
    expect(await responseJson(malformed)).toMatchObject({ code: 'INVALID_JSON' })

    const oversized = await request(`/api/board/${board.metadata.id}/scene`, {
      method: 'PUT',
      body: '{also-not-parsed',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(BOARD_SCENE_MAX_JSON_BYTES + 1),
      },
    })
    expect(oversized.status).toBe(413)
    expect(await responseJson(oversized)).toMatchObject({ code: 'BOARD_SCENE_TOO_LARGE' })
    const current = await responseJson<BoardJson>(await request(`/api/board/${board.metadata.id}`))
    expect(current.sceneRecord.revision).toBe(0)
  })
})
