import { authFetch } from './auth-session'
import { jsonOrThrow } from './api'
import { ATTACHMENT_TRASH_EMPTY_PATH, ATTACHMENT_TRASH_EMPTY_PREVIEW_PATH, ATTACHMENT_TRASH_PURGE_PATH, BOARD_ATTACHMENT_QUARANTINE_PATH } from '../../shared/attachmentProtocol'
import type {
  AttachmentIndexStatus,
  AttachmentListQuery,
  AttachmentPage,
  AttachmentReferenceIndexStatus,
  AttachmentReferencePage,
  AttachmentCleanupPreview,
  AttachmentResourceKey,
  AttachmentAuditEntry,
  AttachmentTrashPage,
  AttachmentTrashEmptyPreview,
  AttachmentTrashEmptyBatch,
} from '../../shared/attachmentProtocol'

export async function listAttachmentTrash(search = '', offset = 0, signal?: AbortSignal): Promise<AttachmentTrashPage> {
  return jsonOrThrow(await authFetch(`/api/attachments/trash?${new URLSearchParams({ search, offset: String(offset), limit: '30' })}`, { signal }))
}

export async function quarantineAttachment(token: string, kind?: AttachmentResourceKey['kind']): Promise<void> {
  await jsonOrThrow(await authFetch(kind === 'asset' ? BOARD_ATTACHMENT_QUARANTINE_PATH : '/api/attachments/quarantine', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
  }))
}

export async function previewEmptyAttachmentTrash(signal?: AbortSignal): Promise<AttachmentTrashEmptyPreview> {
  return jsonOrThrow(await authFetch(ATTACHMENT_TRASH_EMPTY_PREVIEW_PATH, { method: 'POST', signal }))
}

export async function emptyAttachmentTrash(token: string, batch: number, signal?: AbortSignal): Promise<AttachmentTrashEmptyBatch> {
  return jsonOrThrow(await authFetch(ATTACHMENT_TRASH_EMPTY_PATH, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, batch, confirm: true }), signal,
  }))
}

export async function purgeAttachment(id: string): Promise<void> {
  await jsonOrThrow(await authFetch(ATTACHMENT_TRASH_PURGE_PATH, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, confirm: true }),
  }))
}

export async function restoreAttachment(id: string): Promise<void> {
  await jsonOrThrow(await authFetch('/api/attachments/trash/restore', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
  }))
}

function queryString(query: AttachmentListQuery): string {
  const params = new URLSearchParams()
  if (query.workspace) params.set('workspace', query.workspace)
  if (query.sort) params.set('sort', query.sort)
  if (query.search) params.set('search', query.search)
  if (query.type) params.set('type', query.type)
  if (query.source) params.set('source', query.source)
  if (query.referenceStatus) params.set('referenceStatus', query.referenceStatus)
  if (query.offset !== undefined) params.set('offset', String(query.offset))
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  const value = params.toString()
  return value ? `?${value}` : ''
}

export async function listAttachments(query: AttachmentListQuery = {}, signal?: AbortSignal): Promise<AttachmentPage> {
  return jsonOrThrow<AttachmentPage>(await authFetch(`/api/attachments${queryString(query)}`, { signal }))
}

export async function listAttachmentAudit(limit = 50, signal?: AbortSignal): Promise<AttachmentAuditEntry[]> {
  const result = await jsonOrThrow<{ entries: AttachmentAuditEntry[] }>(await authFetch(
    `/api/attachments/audit?limit=${encodeURIComponent(String(limit))}`,
    { signal },
  ))
  return result.entries
}

export async function getAttachmentIndexStatus(signal?: AbortSignal): Promise<AttachmentIndexStatus> {
  return jsonOrThrow<AttachmentIndexStatus>(await authFetch('/api/attachments/index-status', { signal }))
}

export async function refreshAttachmentIndex(signal?: AbortSignal): Promise<{
  indexStatus: AttachmentIndexStatus
}> {
  return jsonOrThrow(await authFetch('/api/attachments/refresh', { method: 'POST', signal }))
}

export async function getAttachmentReferenceIndexStatus(signal?: AbortSignal): Promise<AttachmentReferenceIndexStatus> {
  return jsonOrThrow<AttachmentReferenceIndexStatus>(await authFetch('/api/attachments/references/status', { signal }))
}

export async function refreshAttachmentReferences(signal?: AbortSignal): Promise<AttachmentReferenceIndexStatus> {
  return jsonOrThrow<AttachmentReferenceIndexStatus>(await authFetch('/api/attachments/references/refresh', {
    method: 'POST',
    signal,
  }))
}

export async function queryAttachmentReferences(
  resource: AttachmentResourceKey,
  options: { offset?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<AttachmentReferencePage> {
  return jsonOrThrow<AttachmentReferencePage>(await authFetch('/api/attachments/references/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resource, offset: options.offset, limit: options.limit }),
    signal: options.signal,
  }))
}

export async function previewAttachmentCleanup(
  resource: AttachmentResourceKey,
  signal?: AbortSignal,
): Promise<AttachmentCleanupPreview> {
  return jsonOrThrow<AttachmentCleanupPreview>(await authFetch('/api/attachments/cleanup-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resource }),
    signal,
  }))
}
