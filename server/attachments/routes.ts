import { readPublicVaultAttachment } from './vaultAttachmentIdentity.js'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Database as DatabaseT } from 'better-sqlite3'
import { Hono } from 'hono'
import type { AttachmentCatalogAdapter, AttachmentCatalogAdapters } from './catalog.js'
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
import { ATTACHMENT_TRASH_EMPTY_PATH, ATTACHMENT_TRASH_EMPTY_PREVIEW_PATH, ATTACHMENT_TRASH_PURGE_PATH, type AttachmentTrashEmptyBatch, type AttachmentTrashEmptyPreview, type AttachmentTrashEmptyResult, BOARD_ATTACHMENT_QUARANTINE_PATH, ATTACHMENT_SORTS, ATTACHMENT_WORKSPACES, type AttachmentResourceKey, type AttachmentListQuery, type AttachmentSort, type AttachmentWorkspace } from '../../shared/attachmentProtocol.js'
import { listAttachmentOperations } from './audit.js'
import { AttachmentTrash } from './trash.js'
import { createPurgeReferenceCheck, type PurgeReferenceCheck } from './purgeProtection.js'
import { isAssetId } from '../../shared/assetProtocol.js'
import { BOARD_TRASH_ID_PREFIX, previewBoardTrash, purgeBoardImage, quarantineBoardImage, restoreBoardImage } from './boardTrash.js'
import { instanceWriteBarrier } from '../migration/barrier.js'
import { MigrationError } from '../migration/errors.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { findSessionById } from '../auth/session.js'
import { managedNoteImage } from './managedNoteImage.js'
import { isBundleImageTrashIdentity } from '../noteBundleOwnership.js'
import { pendingNoteImportFence } from '../noteImportJournalRead.js'
import { withOwnedVaultSubstep, withVaultMutation } from '../vaultMutation.js'
import type { NoteDeleteResult } from '../../shared/noteApiProtocol.js'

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
      const registrations = new Map((db.prepare("SELECT path, import_id AS resource_id, byte_size, sha256 FROM note_bundle_entries WHERE kind = 'project-image'").all() as Array<{
        path: string; resource_id: string; byte_size: number; sha256: string
      }>).map(row => [row.path, row]))
      return { ...result, items: result.items.filter(item => item.key.kind !== 'vault-file' || !after(item.key.path)).map(item => {
        const registration = item.key.kind === 'vault-file' ? registrations.get(item.key.path) : undefined
        return registration && item.mimeType && isBundleImageTrashIdentity({ ...registration, mime_type: item.mimeType })
          ? { ...item, bundleImage: true as const } : item
      }) }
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

/** Runs after Note deletion, with both the instance write fence and Vault
 * mutation lock held. The existing trash service still owns reconciliation,
 * identity checks, the journal, and durable publication. */
export async function recycleDeletedNoteImages(
  db: DatabaseT,
  candidates: ReadonlySet<string>,
  sessionId: number,
  signal: AbortSignal,
): Promise<NonNullable<NoteDeleteResult['attachments']>> {
  const result = { recycled: 0, retained: candidates.size, failed: 0 }
  if (!candidates.size || signal.aborted) return result
  const index = getAttachmentReferenceIndex(db)
  const trash = new AttachmentTrash(db, CONTENT_DIR)
  const catalog = getCatalog()
  try {
    await trash.reconcile()
    await catalog.refresh(true)
    await index.refresh(true)
  } catch { return result }
  const status = index.getStatus()
  const protectedIds = index.protectedImageIds()
  if (!catalog.getIndexStatus().complete || !status.complete || !protectedIds) return result
  try {
    // Bound the exclusive request; any remaining attachments are kept.
    for (const resourcePath of [...candidates].slice(0, 100)) {
      if (signal.aborted || index.getStatus().snapshotId !== status.snapshotId
        || index.getStatus().state !== 'ready') break
      const image = managedNoteImage(resourcePath)
      if (!image || protectedIds.has(image.id.toLowerCase())) continue
      try {
        const resource = { kind: 'vault-file', path: resourcePath } as const
        if (!await catalog.hasResourceKey(attachmentResourceStableKey(resource))) continue
        const preview = await trash.preview(await index.preview(resource), sessionId, true)
        if (!preview.quarantineToken) continue
        await withOwnedVaultSubstep(CONTENT_DIR, () => trash.quarantine(
          preview.quarantineToken!, sessionId, async (snapshot) => {
            // No application writer can enter under the instance fence.
            // An invalidation (e.g. watcher activity) still fails closed.
            const current = index.getStatus()
            if (signal.aborted || current.snapshotId !== snapshot || current.state !== 'ready'
              || !current.complete) {
              throw new ApiRequestError('ATTACHMENT_TRASH_STALE', 409, 'Attachment references changed.')
            }
          },
        ))
        result.recycled++
        result.retained--
      } catch {
        result.failed++
        result.retained--
      }
    }
  } finally {
    // Also invalidate after an uncertain outcome; the trash journal owns
    // recovery and the next catalog read must not reuse pre-move data.
    if (result.recycled || result.failed) {
      catalog.invalidate()
      index.invalidate()
    }
  }
  return result
}

export function __setAttachmentCatalogForTesting(catalog: AttachmentCatalog | null): void {
  catalogOverride = catalog
  if (catalog === null) defaultCatalog = null
}

/** Discard the cached default catalog after a durable Note/Board resource
 * mutation. Test overrides remain intact. */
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

export async function listPublicAttachmentCatalog(query: AttachmentListQuery) {
  const index = getReferenceIndex()
  try { await index.ensureLibraryReady(query.workspace === 'note') } catch { /* browsing remains available */ }
  return getCatalog().list(query, index.getCatalogProjection() ?? undefined)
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
  const emptyPlans = new Map<number, {
    token: string
    auth: ReturnType<typeof getAuthRuntime>
    trash: AttachmentTrash
    expires: number
    count: number
    after: string
    batch: number
    busy: boolean
    result: AttachmentTrashEmptyResult
    receipt?: AttachmentTrashEmptyBatch
  }>()
  const emptyBatchSize = 32
  const maxEmptyPlans = 4

  function staleEmptyPlan(): never {
    throw new ApiRequestError('ATTACHMENT_TRASH_STALE', 409, 'The recycle bin confirmation expired or the batch changed.')
  }

  function forgetEmptyPlan(sessionId: number) {
    const plan = emptyPlans.get(sessionId)
    if (!plan) return
    if (plan.trash.db.open && (!plan.receipt || plan.receipt.nextBatch !== null)) {
      plan.trash.discardEmptySnapshot(plan.token)
    }
    emptyPlans.delete(sessionId)
  }

  async function libraryProjection(index = resolveIndex(), requireNoteLinks = false) {
    // An empty or incomplete Note index is not proof that a thumbnail has
    // no direct Note usage. Keep browsing available when indexing fails.
    try { await index.ensureLibraryReady(requireNoteLinks) } catch { /* Keep unverified resources visible. */ }
    return index.getCatalogProjection() ?? undefined
  }

  function trash(): AttachmentTrash { return new AttachmentTrash(getDb(), CONTENT_DIR) }
  function session(c: any): number {
    const id = c.get('authSessionId')
    if (!Number.isSafeInteger(id)) throw new ApiRequestError('auth-session-required', 401, 'Owner session required.')
    return id
  }

  async function withAttachmentWriteFence(sessionId: number, client: AbortSignal, operation: (signal: AbortSignal) => Promise<void>, timeoutMs = 45_000) {
    const auth = getAuthRuntime()
    const signal = AbortSignal.any([client, AbortSignal.timeout(timeoutMs)])
    instanceWriteBarrier.requireOpenAdmission()
    await instanceWriteBarrier.freeze(signal, () => withVaultMutation(CONTENT_DIR, async () => {
      signal.throwIfAborted()
      if (!auth || getAuthRuntime() !== auth || findSessionById(auth.db, sessionId).status !== 'valid') {
        throw new ApiRequestError('auth-session-required', 401, 'Owner session required.')
      }
      try { await operation(signal) }
      catch (error) {
        // A durable claim can change visibility before physical cleanup ends.
        if (error instanceof ApiRequestError && error.code === 'ATTACHMENT_PURGE_PENDING') {
          resolveCatalog().invalidate()
          resolveIndex().invalidate()
        }
        throw error
      }
      resolveCatalog().invalidate()
      resolveIndex().invalidate()
    }))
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

  routes.post(BOARD_ATTACHMENT_QUARANTINE_PATH.slice('/api/attachments'.length), async (c) => {
    try {
      const sessionId = session(c)
      const { token } = await readReferenceRequest(c.req.raw)
      await withAttachmentWriteFence(sessionId, c.req.raw.signal,
        signal => quarantineBoardImage(getDb(), resolveIndex(), token, sessionId, CONTENT_DIR, signal))
      return c.json({ recycled: true })
    } catch (error) {
      if (error instanceof MigrationError) return c.json({ code: error.code, error: 'Instance maintenance is in progress.' }, 503)
      return apiErrorResponse(c, error, { code: 'ATTACHMENT_TRASH_FAILED', message: 'Image could not be recycled. Refresh and try again.' })
    }
  })

  async function purgeEntry(id: string, validate: PurgeReferenceCheck, signal: AbortSignal) {
    if (id.startsWith(BOARD_TRASH_ID_PREFIX)) await purgeBoardImage(getDb(), id, validate, signal)
    else await trash().purge(id, (path, resourceId) => validate({ kind: 'vault-file', path }, resourceId), signal)
  }

  routes.post(ATTACHMENT_TRASH_EMPTY_PREVIEW_PATH.slice('/api/attachments'.length), (c) => {
    try {
      const sessionId = session(c)
      const snapshotTrash = trash()
      const auth = getAuthRuntime()
      const now = Date.now()
      for (const [id, plan] of emptyPlans) {
        if (!plan.busy && (plan.expires <= now || plan.trash.db !== snapshotTrash.db
          || plan.trash.root !== snapshotTrash.root || plan.auth !== auth)) forgetEmptyPlan(id)
      }
      if (emptyPlans.get(sessionId)?.busy) return staleEmptyPlan()
      forgetEmptyPlan(sessionId)
      if (emptyPlans.size >= maxEmptyPlans) {
        throw new ApiRequestError('ATTACHMENT_EMPTY_BUSY', 409, 'Other recycle bin confirmations are active. Try again shortly.')
      }
      const token = randomUUID()
      const { count, readyCount } = snapshotTrash.snapshotForEmpty(token)
      emptyPlans.set(sessionId, {
        token, auth, trash: snapshotTrash, expires: now + 120_000, count, after: '', batch: 0, busy: false,
        result: { deleted: 0, retained: 0, skipped: 0, failed: 0, pending: 0 },
      })
      return c.json({ token, count, readyCount } satisfies AttachmentTrashEmptyPreview)
    } catch (error) { return apiErrorResponse(c, error, { code: 'ATTACHMENT_EMPTY_UNAVAILABLE', message: 'The recycle bin could not be checked.' }) }
  })

  routes.post(ATTACHMENT_TRASH_EMPTY_PATH.slice('/api/attachments'.length), async (c) => {
    try {
      const sessionId = session(c)
      const { token, confirm, batch } = await readReferenceRequest(c.req.raw)
      if (!isAssetId(token) || confirm !== true || typeof batch !== 'number' || !Number.isSafeInteger(batch) || batch < 0) {
        throw new ApiRequestError('ATTACHMENT_PURGE_INVALID', 400, 'Confirm the recycle bin plan and batch.')
      }
      const plan = emptyPlans.get(sessionId)
      if (!plan || plan.token !== token || plan.expires <= Date.now() || plan.trash.root !== CONTENT_DIR
        || plan.trash.db !== getDb() || plan.auth !== getAuthRuntime() || plan.busy) return staleEmptyPlan()
      if (plan.receipt && batch === plan.batch - 1) return c.json(plan.receipt)
      if (batch !== plan.batch || plan.receipt?.nextBatch === null) return staleEmptyPlan()
      plan.busy = true
      try {
        const client = c.req.raw.signal
        await withAttachmentWriteFence(sessionId, client, async (signal) => {
          if (plan.trash.root !== CONTENT_DIR || plan.trash.db !== getDb() || Date.now() >= plan.expires) return staleEmptyPlan()
          // First explicit confirmation starts a bounded execution window.
          if (batch === 0) plan.expires = Date.now() + 30 * 60_000
          const validate = createPurgeReferenceCheck(resolveIndex(), signal)
          const result = plan.result
          const deadline = Math.min(Date.now() + 4_000, plan.expires)
          const rows = plan.trash.emptySnapshotBatch(token, plan.after, emptyBatchSize)
          let processed = 0
          for (const row of rows) {
            if (signal.aborted || Date.now() >= plan.expires || (processed && Date.now() >= deadline)) break
            if (!row.ready) result.skipped++
            else {
              try {
                await purgeEntry(row.id, validate, signal)
                result.deleted++
              } catch (error) {
                const code = error instanceof ApiRequestError ? error.code : null
                if (code === 'ATTACHMENT_PURGE_PENDING') result.pending++
                else if (signal.aborted) break
                else if (code === 'ATTACHMENT_TRASH_STALE' || code === 'ATTACHMENT_TRASH_NOT_FOUND') result.skipped++
                else if (code === 'ATTACHMENT_TRASH_IN_USE' || code === 'ATTACHMENT_TRASH_REFERENCES_UNVERIFIED') result.retained++
                else result.failed++
              }
            }
            plan.after = row.id
            processed++
          }
          const remaining = plan.count - (result.deleted + result.retained + result.skipped + result.failed + result.pending)
          const continueLater = remaining > 0 && processed > 0 && !signal.aborted && Date.now() < plan.expires
          plan.batch++
          plan.receipt = { ...result, remaining, nextBatch: continueLater ? plan.batch : null }
          if (!continueLater) {
            // Finished or interrupted: replay the last receipt, never execute again.
            plan.expires = Date.now() + 120_000
            plan.trash.discardEmptySnapshot(token)
          }
        }, 12_000)
        return c.json(plan.receipt!)
      } finally { plan.busy = false }
    } catch (error) {
      if (error instanceof MigrationError) return c.json({ code: error.code, error: 'Instance maintenance is in progress.' }, 503)
      return apiErrorResponse(c, error, { code: 'ATTACHMENT_EMPTY_FAILED', message: 'The recycle bin could not be emptied.' })
    }
  })

  routes.post(ATTACHMENT_TRASH_PURGE_PATH.slice('/api/attachments'.length), async (c) => {
    try {
      const sessionId = session(c)
      const { id, confirm } = await readReferenceRequest(c.req.raw)
      if (typeof id !== 'string' || !isAssetId(id.startsWith(BOARD_TRASH_ID_PREFIX) ? id.slice(BOARD_TRASH_ID_PREFIX.length) : id) || confirm !== true) {
        throw new ApiRequestError('ATTACHMENT_PURGE_INVALID', 400, 'Confirm one recycled attachment.')
      }
      await withAttachmentWriteFence(sessionId, c.req.raw.signal,
        signal => purgeEntry(id, createPurgeReferenceCheck(resolveIndex(), signal), signal))
      return c.json({ purged: true })
    } catch (error) {
      if (error instanceof MigrationError) return c.json({ code: error.code, error: 'Instance maintenance is in progress.' }, 503)
      return apiErrorResponse(c, error, { code: 'ATTACHMENT_PURGE_FAILED', message: 'Attachment could not be permanently deleted.' })
    }
  })

  routes.post('/trash/restore', async (c) => {
    try {
      session(c)
      const input = await readReferenceRequest(c.req.raw)
      if (typeof input.id === 'string' && input.id.startsWith(BOARD_TRASH_ID_PREFIX)) {
        await withVaultMutation(CONTENT_DIR, async () => restoreBoardImage(getDb(), input.id as string))
      } else {
        await trash().restore(input.id as string)
      }
      resolveCatalog().invalidate()
      resolveIndex().invalidate()
      return c.json({ restored: true })
    } catch (error) { return apiErrorResponse(c, error, { code: 'ATTACHMENT_RESTORE_FAILED', message: 'Image could not be restored. The original path may be occupied.' }) }
  })

  routes.get('/', async (c) => {
    try {
      const index = resolveIndex()
      const query = parseListQuery(new URL(c.req.url))
      const projection = await libraryProjection(index, query.workspace === 'note')
      const result = await resolveCatalog().list(query, projection)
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

  routes.get('/file-download', async c => {
    const relative = c.req.query('path') ?? ''
    try {
      const result = await readPublicVaultAttachment(getDb(), CONTENT_DIR, relative, undefined, c.req.raw.signal)
      if (!result) return c.json({code:'ATTACHMENT_UNAVAILABLE'}, 404)
      return c.body(new Uint8Array(result.bytes), 200, {
        'Content-Type':'application/octet-stream',
        'Content-Disposition':"attachment; filename*=UTF-8''" + encodeURIComponent(path.posix.basename(relative)).replace(/['()*]/g, value => '%' + value.charCodeAt(0).toString(16)),
        'X-Content-Type-Options':'nosniff','Cache-Control':'no-store',
      })
    } catch { return c.json({code:'ATTACHMENT_UNAVAILABLE'}, 404) }
  })

  routes.get('/summary', async (c) => {
    try {
      const summary = await resolveCatalog().getSummary(await libraryProjection())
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
        summary: await catalog.getSummary(await libraryProjection()),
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
      const sessionId = session(c)
      const notFound = () => new ApiRequestError('ATTACHMENT_RESOURCE_NOT_FOUND', 404, 'Attachment resource is unavailable')
      if (!await index.hasResource(resource)) throw notFound()
      const result = await withVaultMutation(CONTENT_DIR, async () => {
        if (resource.kind === 'asset') return previewBoardTrash(getDb(), index, resource.id, sessionId, CONTENT_DIR)
        const bin = trash()
        await bin.reconcile()
        if (resource.kind !== 'vault-file' || !bin.supports(resource.path)) {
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
