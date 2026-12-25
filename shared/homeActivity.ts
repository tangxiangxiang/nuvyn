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

export const homeActivityKinds = ['note', 'board', 'diary', 'event', 'task', 'ledger'] as const
export type HomeActivityKind = typeof homeActivityKinds[number]
export type HomeActivityCounts = Record<HomeActivityKind, number>
export type HomeActivityDay = HomeActivityCounts & { date: string }
export type HomeActivityYear = { today: string; ledgerDayEnd?: number; days: HomeActivityDay[] }
export const emptyHomeActivityCounts = (): HomeActivityCounts => ({ note: 0, board: 0, diary: 0, event: 0, task: 0, ledger: 0 })
export const homeActivityTotal = (counts: HomeActivityCounts) => homeActivityKinds.reduce((total, kind) => total + counts[kind], 0)

export type HomeActivityItem =
  | { kind: 'note'; id: string; at: number; summary: string; parentId: string | null; notes: { id: string; title: string; historicalPath: string }[] }
  | { kind: 'board'; id: string; title: string; at: number }
  | { kind: 'diary'; id: string; preview: string; at: number }
  | { kind: 'event'; id: string; title: string; emoji: string; at: number; occurrenceDate: string }
  | { kind: 'task'; id: string; title: string; at: number; occurrenceDate?: string; targetDate: string | null }
  | { kind: 'ledger'; id: string; at: number; title: string; type: 'income' | 'expense' | 'transfer'; transferKind?: 'general' | 'repayment' | 'withdrawal'; account: string; category: string; timezone: string; amountMinor: number; currency: string }

export type HomeActivityDetail = { today: string; date: string; counts: HomeActivityCounts; items: HomeActivityItem[]; cursor: string | null }
