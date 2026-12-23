import { type ProjectReference, isProjectResourceId } from '../../../shared/projects'
import { createDocumentSearchProvider, type DocumentSearchPayload } from '../../lib/searchResults'
import { documentSearchSource } from '../../lib/documentSearchSource'
import { searchBoardContent } from '../board/api'
import { diaryLifeApi } from '../../lib/diary-life-api'
import { diaryTasksApi } from '../../lib/diary-tasks-api'
import { projectsApi } from './api'
import { classifyDiaryPath } from '../../../shared/diaryProtocol'

const PAGE_SIZE = 20
function searchOffset(cursor: string | null): number {
  const offset = cursor === null ? 0 : Number(cursor)
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) throw new Error('Invalid project search cursor')
  return offset
}
function nextOffset(offset: number, length: number): string | null {
  return length > PAGE_SIZE ? String(offset + PAGE_SIZE) : null
}

export type ProjectPickerKind = 'note' | 'board' | 'todo' | 'event' | 'ledger' | 'attachment-file'
export function createProjectSearch() {
  const notes = createDocumentSearchProvider(documentSearchSource)
  return async (kind: ProjectPickerKind, query: string, cursor: string | null, signal: AbortSignal):
    Promise<{ results: ProjectReference[]; cursor: string | null }> => {
    if (kind === 'attachment-file') return projectsApi.searchAttachments(query, cursor, signal)
    if (kind === 'ledger') return projectsApi.searchLedger(query, cursor, signal)
    if (kind === 'note') {
      const offset = searchOffset(cursor)
      const section = await notes(query, offset + PAGE_SIZE + 1, post =>
        classifyDiaryPath(post.path) === 'outside' && isProjectResourceId(post.documentId))
      signal.throwIfAborted()
      const page = section.results.slice(offset, offset + PAGE_SIZE + 1)
      const results = page.slice(0, PAGE_SIZE).flatMap(result => {
        const { documentId, path } = result.payload as DocumentSearchPayload
        return isProjectResourceId(documentId) && classifyDiaryPath(path) === 'outside'
          ? [{ kind: 'note' as const, id: documentId, title: result.title }] : []
      })
      return { results, cursor: nextOffset(offset, page.length) }
    }
    if (kind === 'board') {
      const offset = searchOffset(cursor)
      const { items } = await searchBoardContent(query, PAGE_SIZE + 1, signal, offset)
      signal.throwIfAborted()
      return { results: items.slice(0, PAGE_SIZE).map(item => ({ kind, id: item.boardId, title: item.title })), cursor: nextOffset(offset, items.length) }
    }
    if (kind === 'event') {
      const page = await diaryLifeApi.searchEvents(query, 20, cursor, signal)
      return { results: page.items.map(item => ({ kind, id: item.id, title: item.title })), cursor: page.nextCursor }
    }
    const page = await diaryTasksApi.searchTasks(query, 20, cursor, signal)
    return {
      results: page.items.flatMap<ProjectReference>(item => {
        if (item.kind === 'recurring') return item.seriesId
          ? [{ kind: 'todo-series' as const, id: item.seriesId, title: item.title }] : []
        return [{ kind: 'todo' as const, id: item.id, title: item.title, completed: item.completedAt !== null }]
      }),
      cursor: page.nextCursor,
    }
  }
}
