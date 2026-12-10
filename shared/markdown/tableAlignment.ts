export const TABLE_ALIGNMENTS = ['', 'left', 'center', 'right'] as const
export type TableAlignment = typeof TABLE_ALIGNMENTS[number]

/** Read only the exact declarations emitted by MarkdownIt's table parser. */
export function markdownTableTokenAlignment(style: string | null): TableAlignment | null {
  switch (style) {
    case null: return ''
    case 'text-align:left': return 'left'
    case 'text-align:center': return 'center'
    case 'text-align:right': return 'right'
    default: return null
  }
}

export function markdownTableAlignmentClass(alignment: TableAlignment | null): string | undefined {
  switch (alignment) {
    case 'left': return 'nuvyn-table-align-left'
    case 'center': return 'nuvyn-table-align-center'
    case 'right': return 'nuvyn-table-align-right'
    default: return undefined
  }
}
