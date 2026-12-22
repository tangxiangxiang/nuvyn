import type { HomeActivityDetail, HomeActivityYear } from '../../../shared/homeActivity'
import { diaryAuthFetch } from '../../lib/auth-session'

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await diaryAuthFetch('/api/home/activity/' + path, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Activity unavailable')
  return response.json() as Promise<T>
}
export const homeActivityApi = {
  year: (year: string, signal: AbortSignal) => read<HomeActivityYear>('year?year=' + encodeURIComponent(year), signal),
  day: (date: string, cursor: string | null, signal: AbortSignal) => read<HomeActivityDetail>('day?' + new URLSearchParams({ date, ...(cursor ? { cursor } : {}) }), signal),
}
