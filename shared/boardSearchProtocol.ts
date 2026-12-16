export type BoardSearchMatch = 'id' | 'title' | 'body'

export function foldBoardSearchText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim().toLowerCase()
}

/** The gallery and saved-scene search use the same metadata priority. */
export function matchBoardSearchMetadata(id: string, title: string, needle: string):
  { priority: number; match: 'id' | 'title' } | null {
  if (!needle) return null
  const foldedId = id.toLowerCase()
  if (foldedId === needle) return { priority: 0, match: 'id' }
  const foldedTitle = foldBoardSearchText(title)
  if (foldedTitle === needle) return { priority: 1, match: 'title' }
  if (foldedId.includes(needle)) return { priority: 2, match: 'id' }
  if (foldedTitle.includes(needle)) return { priority: 3, match: 'title' }
  return null
}

export interface BoardSearchItem {
  boardId: string
  title: string
  match: BoardSearchMatch
  revision: number
  updatedAt: number
  snippet?: string
  elementId?: string
}

export interface BoardSearchResponse {
  items: BoardSearchItem[]
}
