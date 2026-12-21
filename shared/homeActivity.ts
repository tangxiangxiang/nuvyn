/** The Home reader requests one date window at a time. The protected payload
 * contains only what the view needs; no Diary body, attachment or counts. */
export const HOME_ACTIVITY_WINDOW_DAYS = 42

export type DiaryHomeActivity =
  | { kind: 'diary'; date: string }
  | { kind: 'event'; date: string; eventId: string; title: string; emoji: string; occurredAt: number | null }
  | { kind: 'task'; date: string; taskId: string; title: string; occurredAt: number }
  | { kind: 'task'; date: string; seriesId: string; occurrenceDate: string; title: string; occurredAt: number }

export type HomeUpcomingItem = {
  date: string
  title: string
} & (
  | { kind: 'event'; id: string; occurrenceDate: string; emoji: string }
  | { kind: 'task'; id: string; occurrenceDate?: string }
)

export type HomeRecentItem = { kind: 'note' | 'board'; id: string; title: string; openedAt: number }

export type HomeActivityDay = { date: string; diary: number; event: number; task: number }
export type HomeActivityYear = { today: string; days: HomeActivityDay[] }
