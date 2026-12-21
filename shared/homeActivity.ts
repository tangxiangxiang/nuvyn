/** The Home reader requests one date window at a time. The protected payload
 * contains only what the view needs; no Diary body, attachment or counts. */
export const HOME_ACTIVITY_WINDOW_DAYS = 14

export type DiaryHomeActivity =
  | { kind: 'diary'; date: string }
  | { kind: 'event'; date: string; eventId: string; title: string; occurredAt: number | null }
  | { kind: 'task'; date: string; taskId: string; title: string; occurredAt: number }
  | { kind: 'task'; date: string; seriesId: string; occurrenceDate: string; title: string; occurredAt: number }
