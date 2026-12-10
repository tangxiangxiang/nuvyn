import type { Database as DatabaseT } from 'better-sqlite3'
import { Hono } from 'hono'
import type { AttachmentCatalogAdapter, AttachmentCatalogAdapters, AttachmentCatalogReferenceProjection } from './catalog.js'
import { AttachmentCatalog, isAttachmentReferenceStatus, isAttachmentSource, isAttachmentType } from './catalog.js'
import { listBoardAssetCatalog } from './adapters/boardAssets.js'
import { listBoardMaterialCatalog } from './adapters/boardMaterials.js'
import { scanVaultAttachments } from './adapters/vaultFiles.js'
import { CONTENT_DIR } from '../paths.js'
import { getDb } from '../db.js'
import { ApiRequestError, apiErrorResponse } from '../apiErrors.js'
import { readBoundedJson } from '../apiBody.js'
import {
  getAttachmentReferenceIndex,
  isAttachmentResourceKey,
  attachmentResourceStableKey,
  type AttachmentReferenceIndex,
} from './references.js'
import { ATTACHMENT_SORTS, ATTACHMENT_WORKSPACES, type AttachmentResourceKey, type AttachmentSort, type AttachmentWorkspace } from '../../shared/attachmentProtocol.js'
import { listAttachmentOperations } from './audit.js'
import { AttachmentTrash } from './trash.js'
import { managedNoteImage } from './managedNoteImage.js'
import { pendingNoteImportFence } from '../noteImportJournalRead.js'
import { withVaultMutation } from '../vaultMutation.js'

let defaultCatalog: { db: DatabaseT; contentDir: string; catalog: AttachmentCatalog } | null = null
let catalogOverride: AttachmentCatalog | null = null
let referenceIndexOverride: AttachmentReferenceIndex | null = null

function createDatabaseAdapter(
  source: AttachmentCatalogAdapter['source'],
  scan: AttachmentCatalogAdapter['scan'],
): AttachmentCatalogAdapter {
  return { source, scan }
}

function createDefaultCatalog(db: DatabaseT): AttachmentCatalog {
  const adapters: AttachmentCatalogAdapters = {
    boardAssets: createDatabaseAdapter('board-asset', async () => ({
      items: listBoardAssetCatalog(db),
      complete: true,
    })),
    vaultFiles: createDatabaseAdapter('vault-file', async (signal) => {
      const before = pendingNoteImportFence(db)
      const result = await scanVaultAttachments(CONTENT_DIR, signal, { isPending: before })
      const after = pendingNoteImportFence(db)
      return { ...result, items: result.items.filter(item => item.key.kind !== 'vault-file' || !after(item.key.path)) }
    }),
    boardMaterials: createDatabaseAdapter('board-material', async () => ({
      items: listBoardMaterialCatalog(db),
      complete: true,
    })),
  }
  return new AttachmentCatalog(adapters)
}

function getCatalog(): AttachmentCatalog {
  if (catalogOverride) return catalogOverride
  const db = getDb()
  if (!defaultCatalog || defaultCatalog.db !== db || defaultCatalog.contentDir !== CONTENT_DIR) {
    defaultCatalog = { db, contentDir: CONTENT_DIR, catalog: createDefaultCatalog(db) }
  }
  return defaultCatalog.catalog
}

export function __setAttachmentCatalogForTesting(catalog: AttachmentCatalog | null): void {
  catalogOverride = catalog
  if (catalog === null) defaultCatalog = null
}

/** Discard only the cached default Vault scan so a newly uploaded image is
 * included in the next Attachment Manager read. Test overrides remain intact. */
export function invalidateDefaultAttachmentCatalog(): void {
  defaultCatalog = null
}

export function __setAttachmentReferenceIndexForRoutesTesting(index: AttachmentReferenceIndex | null): void {
  referenceIndexOverride = index
}

function parseInteger(value: string | undefined, fallback: number, maximum: number, name: string): number {
  if (value === undefined) return fallback
  if (!/^\d+$/.test(value)) throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, `${name} must be a non-negative integer`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > maximum) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, `${name} is outside the supported range`)
  }
  return parsed
}

function parseListQuery(url: URL) {
  const search = url.searchParams.get('search') ?? undefined
  if (search !== undefined && search.length > 200) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'search must be at most 200 characters')
  }
  const workspace = url.searchParams.get('workspace') ?? undefined
  const sort = url.searchParams.get('sort') ?? undefined
  if (workspace !== undefined && !ATTACHMENT_WORKSPACES.some((v) => v === workspace)) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'workspace is not supported')
  }
  if (sort !== undefined && !ATTACHMENT_SORTS.some((v) => v === sort)) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'sort is not supported')
  }
  const type = url.searchParams.get('type') ?? undefined
  const source = url.searchParams.get('source') ?? undefined
  const referenceStatus = url.searchParams.get('referenceStatus') ?? undefined
  if (type !== undefined && !isAttachmentType(type)) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'type is not supported')
  }
  if (source !== undefined && !isAttachmentSource(source)) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'source is not supported')
  }
  if (referenceStatus !== undefined && !isAttachmentReferenceStatus(referenceStatus)) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'referenceStatus is not supported')
  }
  const limit = parseInteger(url.searchParams.get('limit') ?? undefined, 30, 100, 'limit')
  if (limit < 1) throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'limit must be at least 1')
  return {
    search,
    workspace: workspace as AttachmentWorkspace | undefined,
    sort: sort as AttachmentSort | undefined,
    type: type as 'image' | 'file' | 'material' | undefined,
    source: source as 'board-asset' | 'vault-file' | 'board-material' | undefined,
    referenceStatus: referenceStatus as 'referenced' | 'unreferenced' | 'unknown' | undefined,
    offset: parseInteger(url.searchParams.get('offset') ?? undefined, 0, 1_000_000, 'offset'),
    limit,
  }
}

function getReferenceIndex(): AttachmentReferenceIndex {
  return referenceIndexOverride ?? getAttachmentReferenceIndex(getDb(), CONTENT_DIR)
}

function parseResourceKey(value: unknown): AttachmentResourceKey {
  if (!isAttachmentResourceKey(value)) {
    throw new ApiRequestError('ATTACHMENT_RESOURCE_INVALID', 400, 'Resource identity is invalid')
  }
  if (value.kind === 'vault-file') return { kind: 'vault-file', path: value.path }
  return { kind: value.kind, id: value.id }
}

function parseReferenceQuery(value: unknown): { resource: AttachmentResourceKey; offset: number; limit: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'Request body must be an object')
  }
  const input = value as Record<string, unknown>
  const resource = parseResourceKey(input.resource)
  const offset = input.offset === undefined ? 0 : input.offset
  const limit = input.limit === undefined ? 30 : input.limit
  if (!Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > 1_000_000) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'offset is outside the supported range')
  }
  if (!Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 100) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'limit is outside the supported range')
  }
  return { resource, offset: Number(offset), limit: Number(limit) }
}

async function readReferenceRequest(request: Request): Promise<Record<string, unknown>> {
  const value = await readBoundedJson(request, 4096, 'ATTACHMENT_REQUEST_TOO_LARGE', 'Attachment reference request is too large')
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiRequestError('ATTACHMENT_QUERY_INVALID', 400, 'Request body must be an object')
  }
  return value as Record<string, unknown>
}

export function createAttachmentRoutes(
  resolveCatalog: () => AttachmentCatalog = getCatalog,
  resolveIndex: () => AttachmentReferenceIndex = getReferenceIndex,
): Hono {
  const routes = new Hono()

  function trash(): AttachmentTrash { return new AttachmentTrash(getDb(), CONTENT_DIR) }
  function session(c: any): number {
    const id = c.get('authSessionId')
    if (!Number.isSafeInteger(id)) throw new ApiRequestError('auth-session-required', 401, 'Owner session required.')
    return id
  }

  routes.get('/trash', async (c) => {
    try {
      session(c)
      const query = parseListQuery(new URL(c.req.url))
      return c.json(trash().list(query.search, query.offset, query.limit))
    } catch (error) { return apiErrorResponse(c, error, { code: 'ATTACHMENT_TRASH_UNAVAILABLE', message: 'Trash could not be loaded.' }) }
  })

  routes.post('/quarantine', async (c) => {
    try {
      const sessionId = session(c)
      const input = await readReferenceRequest(c.req.raw)
      const result = await trash().quarantine(input.token as string, sessionId, async (snapshot, resourcePath) => {
        const index = resolveIndex()
        if (index.getStatus().snapshotId !== snapshot || index.getStatus().state !== 'ready') {
          throw new ApiRequestError('ATTACHMENT_TRASH_STALE', 409, 'Risk preview expired. Refresh and try again.')
        }
        await resolveCatalog().refresh(true)
        await index.refresh(true)
        const preview = await index.preview({ kind: 'vault-file', path: resourcePath })
        if (!preview.stale && preview.currentFinding === 'in-use') {
          throw new ApiRequestError('ATTACHMENT_TRASH_IN_USE', 409, 'An attachment reference was added.')
        }
        if (!resolveCatalog().getIndexStatus().complete || preview.stale
          || preview.currentFinding !== 'no-current-reference' || preview.coverage.currentNotes !== 'complete'
          || preview.coverage.boardReferences !== 'complete') {
          throw new ApiRequestError('ATTACHMENT_TRASH_REFERENCES_UNVERIFIED', 409, 'Attachment references could not be verified.')
        }
      })
      // The move is already durable. Rebuilding indexes is a read concern
      // and must not delay or turn a successful mutation into a 500.
      resolveCatalog().invalidate()
      resolveIndex().invalidate()
      return c.json(result)
    } catch (error) { return apiErrorResponse(c, error, { code: 'ATTACHMENT_TRASH_FAILED', message: 'Image could not be recycled. Refresh and try again.' }) }
  })

  routes.post('/trash/restore', async (c) => {
    try {
      session(c)
      const input = await readReferenceRequest(c.req.raw)
      await trash().restore(input.id as string)
      resolveCatalog().invalidate()
      resolveIndex().invalidate()
      return c.json({ restored: true })
    } catch (error) { return apiErrorResponse(c, error, { code: 'ATTACHMENT_RESTORE_FAILED', message: 'Image could not be restored. The original path may be occupied.' }) }
  })

  routes.get('/', async (c) => {
    try {
      const index = resolveIndex()
      const query = parseListQuery(new URL(c.req.url))
      // A Note filter needs verified cross-workspace links even if nobody
      // has opened reference details in this process yet.
      if (query.workspace === 'note') {
        try { await index.ensureReady() } catch { /* Vault sources remain browseable if reference indexing is unavailable. */ }
      }
      const projection = index.getCatalogProjection()
      const result = await resolveCatalog().list(query, projection ?? undefined)
      if (query.workspace === 'note') {
        const status = index.getStatus()
        result.noteLinksComplete = status.state === 'ready' && status.complete === true
      }
      c.header('Cache-Control', 'no-store')
      return c.json(result)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'ATTACHMENT_CATALOG_UNAVAILABLE',
        message: 'Attachment catalog could not be loaded.',
      })
    }
  })

  routes.get('/summary', async (c) => {
    try {
      const projection = resolveIndex().getCatalogProjection() as AttachmentCatalogReferenceProjection | null
      const summary = await resolveCatalog().getSummary(projection ?? undefined)
      c.header('Cache-Control', 'no-store')
      return c.json(summary)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'ATTACHMENT_CATALOG_UNAVAILABLE',
        message: 'Attachment summary could not be loaded.',
      })
    }
  })

  routes.get('/index-status', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json(resolveCatalog().getIndexStatus())
  })

  routes.get('/audit', (c) => {
    const rawLimit = c.req.query('limit')
    const limit = rawLimit === undefined ? 50 : Number(rawLimit)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      return c.json({ code: 'ATTACHMENT_QUERY_INVALID', error: 'limit is outside the supported range' }, 400)
    }
    c.header('Cache-Control', 'no-store')
    return c.json({ entries: listAttachmentOperations(getDb(), limit) })
  })

  routes.post('/refresh', async (c) => {
    try {
      const catalog = resolveCatalog()
      await catalog.refresh(true)
      c.header('Cache-Control', 'no-store')
      return c.json({
        indexStatus: catalog.getIndexStatus(),
        summary: await catalog.getSummary(),
      })
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'ATTACHMENT_CATALOG_UNAVAILABLE',
        message: 'Attachment catalog could not be refreshed.',
      })
    }
  })

  routes.get('/references/status', (c) => {
    const index = resolveIndex()
    if (index.getStatus().state === 'pending') void index.refresh().catch(() => {})
    c.header('Cache-Control', 'no-store')
    return c.json(index.getStatus())
  })

  routes.post('/references/refresh', async (c) => {
    try {
      const index = resolveIndex()
      await index.refresh(true)
      c.header('Cache-Control', 'no-store')
      return c.json(index.getStatus())
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'ATTACHMENT_REFERENCES_UNAVAILABLE',
        message: 'Attachment references could not be refreshed.',
      })
    }
  })

  routes.post('/references/query', async (c) => {
    try {
      const input = parseReferenceQuery(await readReferenceRequest(c.req.raw))
      const index = resolveIndex()
      if (
        !await resolveCatalog().hasResourceKey(attachmentResourceStableKey(input.resource))
        || !await index.hasResource(input.resource)
      ) {
        throw new ApiRequestError('ATTACHMENT_RESOURCE_NOT_FOUND', 404, 'Attachment resource is unavailable')
      }
      const result = await index.query(input.resource, input.offset, input.limit)
      c.header('Cache-Control', 'no-store')
      return c.json(result)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'ATTACHMENT_REFERENCES_UNAVAILABLE',
        message: 'Attachment references could not be loaded.',
      })
    }
  })

  routes.post('/cleanup-preview', async (c) => {
    try {
      const body = await readReferenceRequest(c.req.raw)
      const resource = parseResourceKey(body.resource)
      const index = resolveIndex()
      const catalog = resolveCatalog()
      const managedImage = resource.kind === 'vault-file' && Boolean(managedNoteImage(resource.path))
      const sessionId = session(c)
      const notFound = () => new ApiRequestError('ATTACHMENT_RESOURCE_NOT_FOUND', 404, 'Attachment resource is unavailable')
      if (!await index.hasResource(resource)) throw notFound()
      const result = await withVaultMutation(CONTENT_DIR, async () => {
        const bin = trash()
        await bin.reconcile()
        if (!managedImage) {
          if (!await catalog.hasResourceKey(attachmentResourceStableKey(resource))) throw notFound()
          return bin.preview(await index.preview(resource), sessionId, false)
        }

        // Serialized with vault writes. Attempt recovery even if a previous
        // scan was partial/failed. Never turn a retained incomplete view into
        // permission; the final quarantine still performs its own fresh scan.
        if (!await index.refreshForCleanup()) return index.unavailableCleanupPreview(resource)
        if (index.getStatus().complete !== true) return bin.preview(await index.preview(resource), sessionId, false)

        try {
          await catalog.refresh()
        } catch {
          return index.unavailableCleanupPreview(resource)
        }
        const catalogComplete = catalog.getIndexStatus().complete === true
        if (catalogComplete && !await catalog.hasResourceKey(attachmentResourceStableKey(resource))) throw notFound()
        return bin.preview(await index.preview(resource), sessionId, catalogComplete)
      })
      c.header('Cache-Control', 'no-store')
      return c.json(result)
    } catch (error) {
      return apiErrorResponse(c, error, {
        code: 'ATTACHMENT_PREVIEW_UNAVAILABLE',
        message: 'Attachment cleanup risk could not be checked.',
      })
    }
  })

  return routes
}

export default createAttachmentRoutes()
