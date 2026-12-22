import { shallowRef } from 'vue'
import type { HistoryRevisionSelection } from './useHistoryComparisons'
import { captureAuthSessionGeneration } from '../../lib/auth-session'

// One-shot navigation into the existing version viewer; never persisted.
export const activityHistoryIntent = shallowRef<{ noteId: string; selection: HistoryRevisionSelection; epoch: number } | null>(null)
export function requestActivityHistory(noteId: string, selection: HistoryRevisionSelection) {
  activityHistoryIntent.value = { noteId, selection, epoch: captureAuthSessionGeneration() }
}
