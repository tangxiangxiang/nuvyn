// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { analyzeMarkdownDependencies } from '../../../shared/markdown/markdownDependencies'
import { renderWithHeadingSources } from '../markdown'
import { MarkdownResourceError, type MarkdownResourceResolver } from '../../../shared/markdown/markdownResources'
import { findIntegrityReferenceOffset } from '../integrityReferenceLocation'

const resources = (files: Record<string, string> = {}): MarkdownResourceResolver => ({
  async read({ kind, path }) {
    if (!(path in files)) throw new MarkdownResourceError('resource-unavailable', 404)
    return { kind, path, content: files[path]! }
  },
})

describe('Markdown dependencies from the Reader token pipeline', () => {
  it('keeps real links in nested content with exact positions and skips literal examples', async () => {
    const raw = [
      '---', 'title: Guide', '---', '',
      '::: details Open', '', '> [!NOTE]', '> - [[other#锚点|别名]] and [reference][ref]', '', ':::',
      '', '[ref]: ./other.md#%E9%94%9A%E7%82%B9', '',
      '~~~md', '[[fence]]', '![fence](fence.png)', '~~~', '',
      '`[[code]]` and \\[[escaped]] then [[actual]]', '',
      '<!-- [[comment]] -->', '',
      '$[[math]]$', '',
      '$$', '<<< ./not-code.ts', '[[math-block]]', '$$', '',
      '[External](https://example.invalid/private?token=secret)', '',
      '![External](https://example.invalid/private.png)', '',
      '[Encoded](./%6Fther.md)', '',
      '| a | b |', '|---|---|', '| [[same]] | [[same]] |',
    ].join('\r\n')
    const result = await analyzeMarkdownDependencies(raw, 'inbox/guide', resources())
    expect(result.unmapped).toBe(false)
    expect(result.resourceIssues).toEqual([])
    expect(result.dependencies.map(item => [item.source.line, item.source.column, item.source.raw, item.target])).toEqual([
      [8, 5, '[[other#锚点|别名]]', 'other'],
      [8, 25, '[reference][ref]', './other'],
      [19, 34, '[[actual]]', 'actual'],
      [34, 1, '[Encoded](./%6Fther.md)', './other'],
      [38, 3, '[[same]]', 'same'],
      [38, 14, '[[same]]', 'same'],
    ])
  })

  it('uses the Reader IDs and real included source lines, including range selections and repeated Includes', async () => {
    const raw = '# Root\n\n## **中文**\n\n<!--@include: ./part.md {3-5}-->\n\n<!--@include: ./part.md {3-5}-->'
    const resolver = resources({
      'docs/part.md': 'Unused\n\n## **中文**\n## Custom {#chosen}\n\n[[missing]]',
    })
    const analyzed = await analyzeMarkdownDependencies(raw, 'docs/root', resolver)
    const reader = await renderWithHeadingSources(raw, { sourcePath: 'docs/root', resourceResolver: resolver })
    expect([...analyzed.headingIds]).toEqual([...new Set(reader.headingSources.map(heading => heading.id))])
    expect(reader.headingSources.find(heading => heading.id === 'chosen')).toMatchObject({ sourcePath: 'docs/part.md', sourceLine: 4 })
    expect(analyzed.resourceIssues).toEqual([])
    expect(analyzed.dependencies.map(item => item.kind)).toEqual(['include', 'include'])
  })

  it('attributes nested Include failures to the selected lines of their real source', async () => {
    const result = await analyzeMarkdownDependencies(
      '<!--@include: ./nested/part.md {3,}-->', 'docs/page',
      resources({ 'docs/nested/part.md': '# Skip\n\n<!--@include: ../page.md-->\n<<< ../../demo.ts#never', 'demo.ts': 'const a = 1' }),
    )
    expect(result.resourceIssues).toMatchObject([
      { code: 'include-cycle', line: 3, sourcePath: 'docs/nested/part.md', includeChain: ['docs/nested/part.md'] },
      { code: 'resource-selection-rejected', line: 4, sourcePath: 'docs/nested/part.md' },
    ])
  })

  it('moves a reference only when its old position is verified or its new occurrence is unique', () => {
    const ref = { path: 'guide', line: 2, column: 1, raw: '[[missing]]' }
    expect(findIntegrityReferenceOffset('Intro\n[[missing]]\n[[missing]]', ref, true)).toBe(6)
    expect(findIntegrityReferenceOffset('Changed\n\n[[missing]]', ref, false)).toBe(9)
    expect(findIntegrityReferenceOffset('Intro\n[[missing]]\n[[missing]]', ref, false)).toBeNull()
    expect(findIntegrityReferenceOffset('---\ntitle: "[[missing]]"\n---\nOther', ref, false)).toBeNull()
  })

  it('classifies references as navigation or rendered content dependencies', async () => {
    const result = await analyzeMarkdownDependencies(
      ['[Note](./target.md)', '[Heading](#heading)', '[Image file](@/assets/one.png)',
        '![Image](./two.svg)', '![Board](board:bad-id)', '![App logo](/logo.svg)'].join('\n'),
      'docs/page', resources(),
    )
    expect(result.dependencies.map(item => [item.relation, item.kind, item.target])).toEqual([
      ['navigation', 'link', './target'], ['navigation', 'anchor', 'docs/page'],
      ['content', 'attachment', 'assets/one.png'], ['content', 'image', 'docs/two.svg'], ['content', 'board', 'board:bad-id'],
    ])
  })
})
