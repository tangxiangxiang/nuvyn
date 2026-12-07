import type { FolderBundleInventory } from '../../shared/folderBundleProtocol'
import { authFetch } from './auth-session'
import { getPost, jsonOrThrow } from './api'
import { getBoardPreview } from '../features/board/api'
import { loadBoardPreview } from '../features/board/preview'
import { buildFolderBundle, buildMarkdownBundle, MarkdownBundleError } from './markdownBundle'
import { type DocumentExportSnapshot } from './documentExport'
import { imageMimeTypeForPath, MarkdownResourceError, type MarkdownResourceReadRequest } from '../../shared/markdown/markdownResources'
import { assertImageDecodes, HTML_EXPORT_LIMITS, validateImage } from './htmlExportResources'

async function readBundleResource({ kind, path, signal }: MarkdownResourceReadRequest) {
  const url = '/api/markdown-resources?' + new URLSearchParams({ kind, path, bundle: '1' }).toString()
  const options: RequestInit = { signal, redirect: 'error', cache: 'no-store' }
  const response = await authFetch(url, options)
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { code?: unknown } | null
    throw new MarkdownResourceError(typeof body?.code === 'string' ? body.code : 'resource-unavailable')
  }
  const digest = response.headers.get('X-Nuvyn-Resource-SHA256')
  if (!digest || !/^[a-f0-9]{64}$/u.test(digest)) throw new MarkdownResourceError('resource-unverifiable')
  const verify = async (currentSignal = signal) => (await authFetch(url + '&verify=' + digest, { ...options, signal: currentSignal })).status === 204
  if (kind === 'image') {
    const content = new Uint8Array(await response.arrayBuffer())
    const mime = imageMimeTypeForPath(path)
    if (!mime || content.length > HTML_EXPORT_LIMITS.resourceBytes) throw new MarkdownResourceError('invalid-image')
    if (mime !== 'image/svg+xml') {
      try {
        validateImage(content, mime)
        if (typeof Image !== 'undefined') await assertImageDecodes(content, mime, signal ?? new AbortController().signal)
      } catch {
        signal?.throwIfAborted()
        throw new MarkdownResourceError('invalid-image')
      }
    }
    return { content, verify }
  }
  const body = await response.json() as { content?: unknown }
  if (typeof body.content !== 'string') throw new MarkdownResourceError('resource-invalid-response')
  return { content: body.content, verify }
}

async function verifyPortableArchive(zip: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
  const response = await authFetch('/api/note-bundle-export/validate', {
    method: 'POST', body: new Blob([zip], { type: 'application/zip' }), signal, redirect: 'error',
  })
  if (response.ok) return
  const body = await response.json().catch(() => null) as { code?: unknown } | null
  throw new MarkdownBundleError(typeof body?.code === 'string' ? body.code : 'zip-failed')
}

export async function exportAuthenticatedMarkdownBundle(snapshot: DocumentExportSnapshot, notePaths: readonly string[], signal: AbortSignal) {
  return buildMarkdownBundle(snapshot, {
    notePaths,
    read: readBundleResource,
    board: readBoard,
    verifyArchive: verifyPortableArchive,
    verifyRoot: snapshot.origin === 'saved' ? async () => (await getPost(snapshot.path, signal)).raw === snapshot.raw : undefined,
  }, signal)
}

async function readBoard(id: string, signal: AbortSignal) {
  const preview = await loadBoardPreview(id, signal, { assets: HTML_EXPORT_LIMITS.widgets, bytes: HTML_EXPORT_LIMITS.resourceBytes })
  if (!preview.image || preview.image.size > HTML_EXPORT_LIMITS.resourceBytes) throw new Error('Board preview unavailable')
  return {
    bytes: new Uint8Array(await preview.image.arrayBuffer()),
    revision: preview.revision,
    verify: async (currentSignal = signal) => (await getBoardPreview(id, currentSignal)).sceneRecord.revision === preview.revision,
  }
}

export async function exportAuthenticatedFolderBundle(folder: string, signal: AbortSignal) {
  const url = '/api/note-folder-export/inventory?' + new URLSearchParams({ folder })
  const request = { cache: 'no-store' as const, signal, redirect: 'error' as const }
  const { inventory, revision } = await authFetch(url, request).then(jsonOrThrow<{ inventory: FolderBundleInventory; revision: string }>)
  const archive = await buildFolderBundle(inventory, {
    notePaths: inventory.notePaths,
    read: readBundleResource,
    board: readBoard,
    verifyArchive: verifyPortableArchive,
    verifyRoot: async currentSignal => (await authFetch(url + '&verify=' + revision, { ...request, signal: currentSignal })).status === 204,
  }, signal)
  return { ...archive, documentPaths: inventory.documents.map(doc => doc.path.slice(0, -3)) }
}
