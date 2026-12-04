import { authFetch } from './auth-session'
import { jsonOrThrow } from './api'
import type { NoteBundlePreview, NoteImportPreview, NoteImportResult, NoteImportStrategy } from '../../shared/noteImportProtocol'

function requestImport<T>(
  action: 'preview' | 'apply' | 'bundle-preview' | 'bundle-apply',
  folder: string,
  files: readonly File[],
  strategy: NoteImportStrategy,
  signal: AbortSignal,
  token?: string,
): Promise<T> {
  const body = new FormData()
  body.set('manifest', JSON.stringify({ folder, strategy, names: files.map(file => file.name), token }))
  for (const file of files) body.append('file', file, action.startsWith('bundle-') ? 'upload.zip' : 'upload.md')
  return authFetch('/api/note-import/' + action, { method: 'POST', body, signal }).then(jsonOrThrow<T>)
}

export async function previewNoteImport(folder: string, files: readonly File[], strategy: NoteImportStrategy, signal: AbortSignal): Promise<NoteImportPreview> {
  if (files.length === 1 && /\.zip$/iu.test(files[0]!.name)) {
    const { token, folder: target, strategy: chosen, ...bundle } = await requestImport<NoteBundlePreview>(
      'bundle-preview', folder, files, strategy, signal,
    )
    return { token, folder: target, strategy: chosen, entries: [], bundle,
      createCount: bundle.skipped ? 0 : bundle.documentCount, skipCount: bundle.skipped ? 1 : 0 }
  }
  return requestImport<NoteImportPreview>('preview', folder, files, strategy, signal)
}

export function applyNoteImport(preview: NoteImportPreview & { token: string }, files: readonly File[], signal: AbortSignal) {
  return requestImport<NoteImportResult>(preview.bundle ? 'bundle-apply' : 'apply', preview.folder, files, preview.strategy, signal, preview.token)
}
