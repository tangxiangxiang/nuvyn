import { parseDoc } from '../../shared/markdown/frontmatter'
import { BADGE_TOKEN } from '../../shared/markdown/markdownBadges'
import { createNoteMarkdownParser } from '../../shared/markdown/noteMarkdownParser'
import type { NoteOutlineLevel } from './noteOutlineVisibility'

export interface EditorOutlineHeading {
  id: string
  text: string
  level: 1 | 2 | 3 | 4 | 5 | 6
  line: number
}

export interface EditorOutline {
  path: string
  headings: readonly (EditorOutlineHeading & { level: NoteOutlineLevel })[]
  activeId: string
  navigate: (id: string) => boolean
}

const parser = createNoteMarkdownParser()
const visibleInlineTypes = new Set(['text', 'code_inline', 'emoji', 'math_inline', BADGE_TOKEN])

export function extractEditorOutline(source: string): EditorOutlineHeading[] {
  // The Reader can prepend a title or expand includes. Neither has a
  // heading line in this model, so parse only this note's authored body.
  const { content } = parseDoc(source)
  const bodyStart = source.slice(0, source.length - content.length).split(/\r\n|\r|\n/).length
  const tokens = parser.parse(content, {})
  const headings: EditorOutlineHeading[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (token.type !== 'heading_open' || !token.map) continue
    const line = bodyStart + token.map[0]
    const inline = tokens[index + 1]
    const text = (inline?.children ?? []).map(child => {
      if (visibleInlineTypes.has(child.type)) return child.content
      return child.type === 'softbreak' || child.type === 'hardbreak' ? ' ' : ''
    }).join('').trim()
    headings.push({
      id: token.attrGet('id') || `@line-${line}`,
      text: text || inline?.content || '',
      level: Number(token.tag.slice(1)) as EditorOutlineHeading['level'],
      line,
    })
  }
  // Some parser rules (such as footnotes) can move tokens after parsing.
  return headings.sort((a, b) => a.line - b.line)
}

export function activeEditorHeading(headings: readonly Pick<EditorOutlineHeading, 'id' | 'line'>[], line: number): string {
  let start = 0
  let end = headings.length
  while (start < end) {
    const mid = start + Math.floor((end - start) / 2)
    if (headings[mid]!.line <= line) start = mid + 1
    else end = mid
  }
  return headings[start - 1]?.id ?? ''
}
