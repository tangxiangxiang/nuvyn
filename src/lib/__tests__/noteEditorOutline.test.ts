import { describe, expect, it } from 'vitest'
import { activeEditorHeading, extractEditorOutline } from '../noteEditorOutline'

describe('Note editor outline', () => {
  it('maps H1–H6, duplicates and setext to the original buffer lines', () => {
    const source = [
      '---', 'title: Synthetic title', '---', '# Main', '## **Two** &amp; `code` {#custom}',
      '### Repeat', '#### Four', '##### Five', '###### Six', '### Repeat',
      '', 'Setext heading', '------',
    ].join('\r\n')
    const headings = extractEditorOutline(source)
    expect(headings.map(({ level, line, text }) => [level, line, text])).toEqual([
      [1, 4, 'Main'], [2, 5, 'Two & code'], [3, 6, 'Repeat'], [4, 7, 'Four'],
      [5, 8, 'Five'], [6, 9, 'Six'], [3, 10, 'Repeat'], [2, 12, 'Setext heading'],
    ])
    expect(headings[1]?.id).toBe('custom')
    expect(new Set(headings.map(h => h.id)).size).toBe(headings.length)
    expect(activeEditorHeading(headings, 3)).toBe('')
    expect(activeEditorHeading(headings, 11)).toBe(headings[6]?.id)
    expect(activeEditorHeading(headings, 100)).toBe(headings[7]?.id)
  })

  it('ignores frontmatter, fenced and indented code, and raw HTML blocks', () => {
    const raw = ['---', 'title: Metadata only', '---', '```md', '# Not a heading', '```', '',
      '<pre>', '# Not a heading either', '</pre>', '', '    # Indented code', '',
      '## [[inbox/target|Wiki alias]] and [link](https://example.com) — 🚀'].join('\n')
    expect(extractEditorOutline(raw)).toEqual([
      expect.objectContaining({ line: 14, level: 2, text: 'Wiki alias and link — 🚀' }),
    ])
  })
})
