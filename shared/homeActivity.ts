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
