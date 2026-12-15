import { describe, expect, it, vi } from 'vitest'
import { analyzeDirectMarkdownReferences, analyzeMarkdownDependencies } from '../../shared/markdown/markdownDependencies'
import { createNoteRelocationReferencePlanner } from '../noteRelocationReferences'

describe('safe Note relocation with the Reader grammar', () => {
  it('preserves BOM, CRLF, link titles and inactive definitions while rewriting shared path ranges', async () => {
    const raw = [
      '\uFEFF---', 'example: "[[target]]"', '---', '',
      '🙂 [one][Ref] and [Ref][] and [Ref] and ![asset][image]', '',
      '[ref]:', '  <./%74arget.md#section> "leave this title"', '',
      '[REF]: ./other.md "inactive duplicate"', '', '[image]: ./a.png', '',
      'An [inline](<./target.md> "a title") and [multiline](', '  ./target.md#section)', '',
      '$[[target]]$', '', '~~~mermaid', '[[target]]', '~~~', '', '<!-- [[target]] -->',
    ].join('\r\n')
    const direct = analyzeDirectMarkdownReferences(raw, 'inbox/source')
    const shared = direct.references.slice(0, 3).map(reference => reference.rewrite)
    expect(shared).toEqual(Array(3).fill({
      startOffset: raw.indexOf('./%74arget.md'),
      endOffset: raw.indexOf('./%74arget.md') + './%74arget.md'.length,
      expectedText: './%74arget.md',
    }))
    const rewrite = createNoteRelocationReferencePlanner([
      { source: 'inbox/target', destination: 'archive/target', kind: 'file' },
    ], ['inbox/source', 'inbox/target', 'inbox/other'], async () => false)
    expect(await rewrite(raw, 'inbox/source')).toBe(raw
      .replace('./%74arget.md', '../archive/target.md')
      .replace('<./target.md>', '<../archive/target.md>')
      .replace('  ./target.md#section)', '  ../archive/target.md#section)'))
  })

  it('does not expand a direct Include and preserves nested usage, directive suffixes and attachment identity', async () => {
    const raw = [
      '> [one][Ref]', '>', '> [Ref]: ./target.md', '',
      '![][asset]', '', '[download][asset]', '', '[asset]: ./image.png "same attachment"', '',
      '<<< ./demo.ts{2-4 typescript:line-numbers=10} [Example]',
      '<!--@include: ./part.md {1-3}-->', '',
      '[asset from trash](/api/markdown-resources?kind=image&path=attachments%2Fimages%2Ftest.png)',
    ].join('\n')
    const exists = vi.fn(async (p: string) => p === 'inbox/image.png' || p === 'inbox/demo.ts' || p === 'inbox/part.md')
    const rewrite = createNoteRelocationReferencePlanner(
      { source: 'inbox/source', destination: 'archive/source', kind: 'file' },
      ['inbox/source', 'inbox/target', 'inbox/part'], exists,
    )
    const after = await rewrite(raw, 'inbox/source')
    expect(after).toBe(raw.replaceAll('./target.md', '../inbox/target.md').replaceAll('./image.png', '../inbox/image.png')
      .replaceAll('./demo.ts', '../inbox/demo.ts').replaceAll('./part.md', '../inbox/part.md'))
    expect(exists).toHaveBeenCalledWith('inbox/part.md')
    expect(analyzeDirectMarkdownReferences(after, 'archive/source').references.map(ref => ref.source.path)).toEqual(Array(6).fill('archive/source'))
    const expanded = await analyzeMarkdownDependencies(after, 'archive/source', {
      async read({ path, kind }) { return { path, kind, content: kind === 'include' ? '## Included\n\n[[target]]' : 'first\nsecond\nthird\nfourth' } },
    })
    expect(expanded.dependencies.some(ref => ref.source.path === 'inbox/part' && ref.target === 'target')).toBe(true)
  })

  it('maps shared destinations past a masked directive into the original CRLF source', async () => {
    const raw = [
      '\uFEFF---', 'title: Fixture', '---', '',
      '<!--@include: ./part.md {1-3}-->', '',
      '> ![image][shared] and [download][Shared]', '>',
      '> [shared]:', '>   <./album/image.svg> "keep title"', '',
      '[SHARED]: ./album/image.svg "keep duplicate"',
    ].join('\r\n')
    const target = './album/image.svg'
    const from = raw.indexOf(target)
    const direct = analyzeDirectMarkdownReferences(raw, 'inbox/source', { portable: true })
    expect(direct.unmapped).toBe(false)
    const shared = direct.references.filter(row => row.target === 'inbox/album/image.svg')
    expect(shared).toHaveLength(2)
    expect(shared.map(row => row.rewrite)).toEqual(Array(2).fill({
      startOffset: from, endOffset: from + target.length, expectedText: target,
    }))

    const rewrite = createNoteRelocationReferencePlanner(
      { source: 'inbox/album', destination: 'archive/album', kind: 'folder' },
      ['inbox/source', 'inbox/part'], async path => path === 'inbox/album/image.svg',
    )
    expect(await rewrite(raw, 'inbox/source')).toBe(raw.replace(target, '../archive/album/image.svg'))
  })

  it('rewrites only an authenticated resource path query value, and rejects unproven source placement', async () => {
    const rewrite = createNoteRelocationReferencePlanner(
      { source: 'inbox/album', destination: 'archive/album', kind: 'folder' },
      ['inbox/source'], async path => path === 'inbox/album/asset.svg',
    )
    const href = '/api/markdown-resources?kind=image&path=inbox%2Falbum%2Fasset.svg'
    const raw = '[open](' + href + ' "original title")'
    expect(await rewrite(raw, 'inbox/source')).toBe(raw.replace('inbox%2Falbum', 'archive%2Falbum'))
    const entityEncoded = '[open](' + href.replace('&', '&amp;') + ')'
    await expect(rewrite(entityEncoded, 'inbox/source')).rejects.toMatchObject({
      source: 'inbox/source', line: 1, reason: 'unmapped-source',
    })
  })

  it('does not let a physical resource move silently activate an originally missing attachment', async () => {
    const rewrite = createNoteRelocationReferencePlanner(
      { source: 'inbox/album', destination: 'archive/album', kind: 'folder' },
      ['inbox/source'], async candidate => candidate === 'inbox/album/image.svg',
    )
    await expect(rewrite('[open](@/archive/album/image.svg)', 'inbox/source')).rejects.toMatchObject({
      reason: 'would-bind-unresolved-target',
    })
  })

  it('fails closed if an unresolved WikiLink would become bound or its existing candidates become ambiguous', async () => {
    const binds = createNoteRelocationReferencePlanner({ source: 'inbox/target', destination: 'archive/future', kind: 'file' },
      ['inbox/source', 'inbox/target'], async () => false)
    await expect(binds('[[future]]', 'inbox/source')).rejects.toMatchObject({ reason: 'would-bind-unresolved-target' })
    const unchanged = createNoteRelocationReferencePlanner({ source: 'inbox/unrelated', destination: 'archive/unrelated', kind: 'file' },
      ['inbox/source', 'inbox/unrelated', 'one/target', 'two/target'], async () => false)
    expect(await unchanged('[[target]]', 'inbox/source')).toBe('[[target]]')
  })
})
