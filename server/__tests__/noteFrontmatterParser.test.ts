import { describe, expect, it } from 'vitest'
import parseNoteFrontmatter from '../noteFrontmatterParser.js'

describe('Note frontmatter uses data-only engines', () => {
  it.each(['js', 'javascript', 'JavaScript'])('ignores %s metadata and preserves the body', (locale) => {
    const raw = `---${locale}\n{title: 'Not metadata'}\n---\n# Original title\n`
    expect(parseNoteFrontmatter(raw)).toMatchObject({ data: {}, content: '# Original title\n' })
  })

  it('preserves YAML dates, JSON data and ordinary Markdown', () => {
    expect(parseNoteFrontmatter('---\ncreated: 2026-12-13\n---\n# Heading').data.created)
      .toEqual(new Date('2026-12-13T00:00:00.000Z'))
    expect(parseNoteFrontmatter('---json\n{"title":"Original"}\n---\nBody')).toMatchObject({
      data: { title: 'Original' }, content: 'Body',
    })
    expect(parseNoteFrontmatter('# Plain note')).toMatchObject({ data: {}, content: '# Plain note' })
  })
})
