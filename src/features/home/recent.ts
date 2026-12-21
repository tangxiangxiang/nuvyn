import type { HomeRecentItem } from '../../../shared/homeActivity'
import { authFetch } from '../../lib/auth-session'

export async function readHomeRecent(signal: AbortSignal): Promise<HomeRecentItem[]> {
  const response = await authFetch('/api/home/recent', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Recent records unavailable')
  const result = await response.json() as { items: HomeRecentItem[] }
  return result.items
}

export async function recordHomeNoteVisit(id: string, signal: AbortSignal): Promise<void> {
  await authFetch('/api/home/recent/notes/' + encodeURIComponent(id), { method: 'POST', signal })
}
