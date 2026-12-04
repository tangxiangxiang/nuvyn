import { authFetch } from './auth-session'
import { jsonOrThrow } from './api'
import type { NoteImportPreview, NoteImportResult, NoteImportStrategy } from '../../shared/noteImportProtocol'

function requestImport<T>(
  action: 'preview' | 'apply',
  folder: string,
  files: readonly File[],
  strategy: NoteImportStrategy,
  signal: AbortSignal,
  token?: string,
): Promise<T> {
  const body = new FormData()
  body.set('manifest', JSON.stringify({ folder, strategy, names: files.map(file => file.name), token }))
  for (const file of files) body.append('file', file, 'upload.md')
  return authFetch('/api/note-import/' + action, { method: 'POST', body, signal }).then(jsonOrThrow<T>)
}

export function previewNoteImport(folder: string, files: readonly File[], strategy: NoteImportStrategy, signal: AbortSignal) {
  return requestImport<NoteImportPreview>('preview', folder, files, strategy, signal)
}

export function applyNoteImport(preview: NoteImportPreview & { token: string }, files: readonly File[], signal: AbortSignal) {
  return requestImport<NoteImportResult>('apply', preview.folder, files, preview.strategy, signal, preview.token)
}
