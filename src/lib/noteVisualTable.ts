import { parseDoc } from '../../shared/markdown/frontmatter'
import { BADGE_TOKEN, MARKDOWN_BADGE_TYPES } from '../../shared/markdown/markdownBadges'
import { createNoteMarkdownParser } from '../../shared/markdown/noteMarkdownParser'

export const VISUAL_TABLE_LIMITS = { document: 150_000, rows: 80, columns: 16, cells: 480, source: 32_000 } as const
export type TableBadgeType = typeof MARKDOWN_BADGE_TYPES[number]
export const TABLE_ALIGNMENTS = ['', 'left', 'center', 'right'] as const
export type TableAlignment = typeof TABLE_ALIGNMENTS[number]
export interface TableDraft {
  rows: string[][]
  alignments: TableAlignment[]
  rowOrigins?: (number | null)[]
  columnsChanged?: boolean
}

type RowSource = { leading: string; parts: string[]; trailing: string }
export interface VisualTable {
  source: string
  start: number
  end: number
  startLine: number
  endLine: number
  newline: string
  draft: TableDraft
  bodyRows: RowSource[]
  separator: RowSource
  references?: Record<string, { href: string; title: string }>
}

let parser: ReturnType<typeof createNoteMarkdownParser> | undefined
const tableParser = () => parser ??= createNoteMarkdownParser()

// This scans offsets within a row already recognized by MarkdownIt. A pipe
// immediately after a backslash is literal in MarkdownIt's GFM table rule,
// even if that backslash is itself preceded by another backslash.
function scanRow(raw: string): RowSource {
  const leadingSpace = raw.match(/^[ \t]*/u)![0]
  const trailingSpace = raw.slice(leadingSpace.length).match(/[ \t]*$/u)![0]
  const content = raw.slice(leadingSpace.length, raw.length - trailingSpace.length)
  let end = 0
  const parts: string[] = []
  for (let i = 0; i < content.length; i++) {
    if (content[i] !== '|' || content[i - 1] === '\\') continue
    parts.push(content.slice(end, i))
    end = i + 1
  }
  parts.push(content.slice(end))
  const pipeStart = parts.length > 1 && parts[0] === ''
  const pipeEnd = parts.length > 1 && parts.at(-1) === ''
  if (pipeStart) parts.shift()
  if (pipeEnd) parts.pop()
  // Outer whitespace is also cell whitespace when the outer pipe is absent.
  if (!pipeStart && parts.length) parts[0] = leadingSpace + parts[0]
  if (!pipeEnd && parts.length) parts[parts.length - 1] += trailingSpace
  return { leading: pipeStart ? leadingSpace + '|' : '', parts, trailing: pipeEnd ? '|' + trailingSpace : '' }
}

export function tableCellInlineSource(raw: string): string {
  return raw.trim().replace(/\\\|/gu, '|')
}

export function escapeTableCellPipes(raw: string): string {
  return raw.replace(/(?<!\\)\|/gu, '\\|')
}

export function standaloneTableBadge(raw: string): { label: string; type: TableBadgeType } | null {
  const tokens = tableParser().parseInline(tableCellInlineSource(raw), {})[0]?.children
  const token = tokens?.[0]
  if (tokens?.length !== 1 || token?.type !== BADGE_TOKEN || !MARKDOWN_BADGE_TYPES.includes(token.info as TableBadgeType)) return null
  return { label: token.content, type: token.info as TableBadgeType }
}

export function isStandaloneTableLink(raw: string): boolean {
  const tokens = tableParser().parseInline(tableCellInlineSource(raw), {})[0]?.children
  return !!tokens && tokens[0]?.type === 'link_open' && tokens.at(-1)?.type === 'link_close'
    && tokens.filter(token => token.type === 'link_open').length === 1
}

function sourceLines(body: string) {
  const lines: { start: number; end: number; text: string; eol: string }[] = []
  const match = /[^\r\n]*(?:\r\n?|\n|$)/uy
  for (let start = 0; start < body.length;) {
    match.lastIndex = start
    const raw = match.exec(body)![0]
    const eol = raw.match(/\r\n?$|\n$/u)?.[0] ?? ''
    lines.push({ start, end: start + raw.length - eol.length, text: raw.slice(0, raw.length - eol.length), eol })
    start += raw.length
  }
  return lines
}

export function findVisualTable(raw: string, cursorLine: number): VisualTable | null {
  if (raw.length > VISUAL_TABLE_LIMITS.document) return null
  const { content } = parseDoc(raw)
  const bodyStart = raw.length - content.length
  const precedingLines = (raw.slice(0, bodyStart).match(/\r\n|\r|\n/gu) ?? []).length
  const line = cursorLine - precedingLines - 1
  if (line < 0) return null
  const env: { references?: VisualTable['references'] } = {}
  const tokens = tableParser().parse(content, env)
  const tokenIndex = tokens.findIndex(token => token.type === 'table_open' && token.level === 0
    && token.map && line >= token.map[0] && line < token.map[1])
  if (tokenIndex < 0) return null
  const [startLine, endLine] = tokens[tokenIndex]!.map!
  const range = sourceLines(content).slice(startLine, endLine)
  const first = range[0]
  const last = range.at(-1)
  if (!first || !last || range.length !== endLine - startLine
    || range.length < 2 || range.length - 1 > VISUAL_TABLE_LIMITS.rows
    || last.end - first.start > VISUAL_TABLE_LIMITS.source
    || !/^\r?\n$/u.test(first.eol)
    || range.slice(0, -1).some(r => r.eol !== first.eol)) return null
  const rowSources = range.map(r => scanRow(r.text))
  const separator = rowSources.splice(1, 1)[0]!
  const columns = separator.parts.length
  if (!columns || columns > VISUAL_TABLE_LIMITS.columns || columns * rowSources.length > VISUAL_TABLE_LIMITS.cells
    || rowSources.some((row, i) => row.parts.length !== columns
      || !range[i === 0 ? 0 : i + 1]!.text.includes('|'))) return null

  const alignments: TableAlignment[] = []
  const tokenRows: string[][] = []
  let row: string[] | undefined
  for (let i = tokenIndex + 1; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type === 'table_close') break
    if (token.type === 'tr_open') tokenRows.push(row = [])
    if (token.type === 'th_open') {
      const align = token.attrGet('style')?.replace('text-align:', '') ?? ''
      if (!TABLE_ALIGNMENTS.includes(align as TableAlignment)) return null
      alignments.push(align as TableAlignment)
    }
    if (token.type === 'inline') row?.push(token.content)
  }

  // Reject auto-filled, truncated or context-dependent rows instead of
  // silently canonicalizing them. The token stream owns table semantics.
  if (alignments.length !== columns || tokenRows.length !== rowSources.length
    || rowSources.some(({ parts }, r) => parts.some((part, c) => tableCellInlineSource(part) !== tokenRows[r]?.[c]))) return null
  const start = first.start + bodyStart
  const end = last.end + bodyStart
  return {
    start, end, source: raw.slice(start, end), newline: first.eol,
    startLine: startLine + precedingLines + 1, endLine: endLine + precedingLines,
    bodyRows: rowSources, separator, references: env.references,
    draft: { rows: rowSources.map(row => row.parts.map(part => part.trim())), alignments },
  }
}

const alignmentSource = { '': '---', left: ':---', center: ':---:', right: '---:' } as const

function replaceCell(raw: string, value: string) {
  if (raw.trim() === value) return raw
  const leading = raw.match(/^[ \t]*/u)![0]
  const trailing = raw.slice(leading.length).match(/[ \t]*$/u)![0]
  return leading + value + (value.endsWith('\\') && !trailing ? ' ' : trailing)
}

function formatRow(row: RowSource, values: string[]): string {
  return row.leading + values.map((value, i) => replaceCell(row.parts[i]!, value)).join('|') + row.trailing
}

function canonicalRow(values: string[]) {
  return '| ' + values.join(' | ') + ' |'
}

/** Return the one safe source replacement, or null if the edit changes shape or context unexpectedly. */
export function serializeVisualTable(document: string, original: VisualTable, draft: TableDraft, structural: boolean): string | null {
  if (document.slice(original.start, original.end) !== original.source) return null
  const { rows, alignments } = draft
  if (!rows.length || rows.length > VISUAL_TABLE_LIMITS.rows || !alignments.length
    || alignments.length > VISUAL_TABLE_LIMITS.columns || alignments.length * rows.length > VISUAL_TABLE_LIMITS.cells
    || alignments.some(align => !TABLE_ALIGNMENTS.includes(align))
    || rows.some(row => row.length !== alignments.length || row.some(cell => /[\r\n\0]/u.test(cell)))) return null
  const normalized = rows.map(row => row.map(cell => escapeTableCellPipes(cell.trim())))
  const sameShape = rows.length === original.draft.rows.length && alignments.length === original.draft.alignments.length
  if (sameShape && alignments.every((align, i) => align === original.draft.alignments[i])
    && normalized.every((row, r) => row.every((cell, c) => cell === original.draft.rows[r]?.[c]))) return original.source
  if (!sameShape && !structural) return null

  const preserveColumns = !structural || (draft.rowOrigins?.length === normalized.length
    && !draft.columnsChanged && alignments.length === original.draft.alignments.length)
  const rendered = normalized.map((row, i) => {
    const origin = structural ? draft.rowOrigins?.[i] : i
    const source = preserveColumns && origin != null ? original.bodyRows[origin] : undefined
    return source ? formatRow(source, row) : canonicalRow(row)
  })
  const alignSource = alignments.map((align, i) =>
    preserveColumns && align === original.draft.alignments[i] ? original.separator.parts[i]!.trim() : alignmentSource[align])
  rendered.splice(1, 0, preserveColumns ? formatRow(original.separator, alignSource) : canonicalRow(alignSource))
  const replacement = rendered.join(original.newline)
  if (replacement.length > VISUAL_TABLE_LIMITS.source) return null
  const candidate = document.slice(0, original.start) + replacement + document.slice(original.end)
  const checked = findVisualTable(candidate, original.startLine)
  if (!checked || checked.start !== original.start || checked.end !== original.start + replacement.length
    || checked.draft.rows.length !== normalized.length || checked.draft.alignments.length !== alignments.length
    || checked.draft.alignments.some((align, i) => align !== alignments[i])
    || checked.draft.rows.some((row, r) => row.some((cell, c) => cell !== normalized[r]?.[c]))) return null
  return replacement
}

/** Read-only recovery preview. Never use this to apply a table without validation. */
export function visualTableDraftSource(draft: TableDraft, newline: string): string {
  const lines = draft.rows.map(row => canonicalRow(row.map(escapeTableCellPipes)))
  lines.splice(1, 0, canonicalRow(draft.alignments.map(align => alignmentSource[align])))
  return lines.join(newline)
}
