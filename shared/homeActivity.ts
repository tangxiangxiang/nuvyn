export type HomeUpcomingItem = {
  date: string
  title: string
} & (
  | { kind: 'event'; id: string; occurrenceDate: string; emoji: string }
  | { kind: 'task'; id: string; occurrenceDate?: string }
)

export type HomeUpcoming = {
  today: string
  refreshAfterMs: number
  items: HomeUpcomingItem[]
  /** Identifies the validated displayed prefix, even on the last page. */
  cursor: string | null
  hasMore: boolean
}

export type HomeRecentItem = { kind: 'note' | 'board'; id: string; title: string; openedAt: number }

export type DiaryActivityDay = { date: string; diary: number; event: number; task: number }
export type LedgerActivityDay = { date: string; income: number; expense: number }
export type HomeActivityDay = DiaryActivityDay & LedgerActivityDay
export type HomeActivityYear = { today: string; days: HomeActivityDay[] }
