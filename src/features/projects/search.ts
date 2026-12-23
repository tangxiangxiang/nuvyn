import { type ProjectReference, isProjectResourceId } from '../../../shared/projects'
import { createDocumentSearchProvider, type DocumentSearchPayload } from '../../lib/searchResults'
import { documentSearchSource } from '../../lib/documentSearchSource'
import { searchBoardContent } from '../board/api'
import { diaryLifeApi } from '../../lib/diary-life-api'
import { diaryTasksApi } from '../../lib/diary-tasks-api'
import { projectsApi } from './api'
import { classifyDiaryPath } from '../../../shared/diaryProtocol'

export type ProjectPickerKind = 'note' | 'board' | 'todo' | 'event' | 'ledger' | 'attachment-file'
export function createProjectSearch() {
  const notes = createDocumentSearchProvider(documentSearchSource)
  return async (kind: ProjectPickerKind, query: string, cursor: string | null, signal: AbortSignal):
    Promise<{ results: ProjectReference[]; cursor: string | null }> => {
    if (kind === 'attachment-file') return projectsApi.searchAttachments(query, cursor, signal)
    if (kind === 'ledger') return projectsApi.searchLedger(query, cursor, signal)
    if (kind === 'note') {
      const section = await notes(query)
      signal.throwIfAborted()
      const results = section.results.flatMap(result => {
        const { documentId, path } = result.payload as DocumentSearchPayload
        return isProjectResourceId(documentId) && classifyDiaryPath(path) === 'outside'
          ? [{ kind: 'note' as const, id: documentId, title: result.title }] : []
      })
      return { results, cursor: null }
    }
    if (kind === 'board') {
      const { items } = await searchBoardContent(query, 20, signal)
      return { results: items.map(item => ({ kind, id: item.boardId, title: item.title })), cursor: null }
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
