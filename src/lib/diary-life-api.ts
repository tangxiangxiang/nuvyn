import type { DiaryAnalysisExport, DiaryAnalysisRequest } from '../../shared/diaryAnalysis'
import type { DiaryHomeActivity, HomeActivityYear, HomeUpcomingItem } from '../../shared/homeActivity'
import { diaryAuthFetch } from './auth-session'
import type { DiaryDay, DiaryDaySummary, DiaryEvent, DiaryEventSearchPage, DiarySearchPage, DayFields, EventFields } from '../../shared/diaryLife'
import type { DiaryAttachment } from '../../shared/diaryAttachments'

export class DiaryLifeApiError extends Error {
  readonly status: number
  readonly code: string | null

  constructor(status: number, code: string | null, message: string) {
    super(message)
    this.name = 'DiaryLifeApiError'
    this.status = status
    this.code = code
  }
}

function createDiaryId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Web Crypto still provides random bytes on HTTP origins where randomUUID is absent.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
export function createDiaryEventId(): string { return createDiaryId() }
export function createDiaryEntryId(): string { return createDiaryId() }

async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await diaryAuthFetch(`/api/diary/life${path}`, {
    method, signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { code?: unknown } | null
    if (response.status === 403 && payload?.code === 'diary-future-date') {
      throw new DiaryLifeApiError(response.status, 'diary-future-date', '未来日期的日记只能查看。')
    }
    const code = typeof payload?.code === 'string' ? payload.code : null
    throw new DiaryLifeApiError(response.status, code, response.status === 409 ? '记录已更新，请重新打开后再编辑。' : '操作失败，请重试。')
  }
  return response.json()
}
export const diaryLifeApi = {
  homeUpcoming: (signal: AbortSignal) =>
    request<{ today: string; items: HomeUpcomingItem[] }>('/home-upcoming', 'GET', undefined, signal),
  homeActivityYear: (year: string, signal: AbortSignal) =>
    request<HomeActivityYear>(`/home-activity/year?year=${encodeURIComponent(year)}`, 'GET', undefined, signal),
  homeActivity: (start: string, end: string, signal: AbortSignal) =>
    request<{ items: DiaryHomeActivity[] }>(`/home-activity?start=${start}&end=${end}`, 'GET', undefined, signal),
  analysisExport: (input: DiaryAnalysisRequest, signal: AbortSignal) => request<DiaryAnalysisExport>('/analysis-export', 'POST', input, signal),
  async countdowns(today: string, signal?: AbortSignal): Promise<DiaryEvent[]> {
    const items: DiaryEvent[] = []
    let offset: number | null = 0
    do {
      const result: { items: DiaryEvent[]; next: number | null } = await request(`/countdowns?today=${today}&offset=${offset}`, 'GET', undefined, signal)
      items.push(...result.items)
      offset = result.next
    } while (offset !== null)
    return items
  },
  days: (start: string, end: string, signal?: AbortSignal) => request<{ days: DiaryDaySummary[] }>(`/days?start=${start}&end=${end}`, 'GET', undefined, signal),
  dayPolicy: (signal: AbortSignal) => request<{ today: string }>('/day-policy', 'GET', undefined, signal),
  day: (date: string, signal?: AbortSignal) => request<{ day: DiaryDay | null; version: number; attachments: DiaryAttachment[]; today: string }>(`/days/${date}`, 'GET', undefined, signal),
  search: (query: string, limit = 20, cursor: string | null = null, signal?: AbortSignal) => request<DiarySearchPage>('/search', 'POST', { query, limit, cursor }, signal),
  searchEvents: (query: string, limit = 20, cursor: string | null = null, signal?: AbortSignal) => request<DiaryEventSearchPage>('/events/search', 'POST', { query, limit, cursor }, signal),
  saveDay: (date: string, fields: DayFields, expectedVersion: number, attachments?: string[]) => request<{ day: DiaryDay; version: number; attachments: DiaryAttachment[] }>(`/days/${date}`, 'PUT', { ...fields, expectedVersion, ...(attachments === undefined ? {} : { attachments }) }),
  deleteDay: (date: string, expectedVersion: number) => request(`/days/${date}`, 'DELETE', { expectedVersion }),
  async events(start: string, end: string, signal?: AbortSignal): Promise<DiaryEvent[]> {
    const items: DiaryEvent[] = []
    let offset: number | null = 0
    do {
      const result: { items: DiaryEvent[]; next: number | null } = await request(`/events?start=${start}&end=${end}&offset=${offset}`, 'GET', undefined, signal)
      items.push(...result.items)
      offset = result.next
    } while (offset !== null)
    return items
  },
  event: (id: string, signal?: AbortSignal) => request<{ event: DiaryEvent }>(`/events/${encodeURIComponent(id)}`, 'GET', undefined, signal),
  saveEvent: (id: string, fields: EventFields, expectedVersion: number) => request<{ event: DiaryEvent }>(`/events/${id}`, 'PUT', { ...fields, expectedVersion }),
  deleteEvent: (id: string, expectedVersion: number) => request(`/events/${id}`, 'DELETE', { expectedVersion }),
}
