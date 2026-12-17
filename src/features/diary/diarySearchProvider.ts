import type { DiarySearchItem } from '../../../shared/diaryLife'
import { diaryLifeApi } from '../../lib/diary-life-api'
import type { SearchProvider, SearchResult } from '../../lib/searchResults'
import { createPagedDiarySearchProvider } from './pagedDiarySearchProvider'

export interface DiarySearchPayload extends DiarySearchItem {
  query: string
}

function makeResult(item: DiarySearchItem, query: string): SearchResult<DiarySearchPayload> {
  return {
    id: `diary:${item.date}`,
    type: 'diary-day',
    title: item.date,
    score: 0,
    payload: { ...item, query },
  }
}

export function createDiarySearchProvider(): SearchProvider {
  return createPagedDiarySearchProvider('diary', '日记',
    (query, cursor, signal) => diaryLifeApi.search(query, 20, cursor, signal), makeResult)
}
