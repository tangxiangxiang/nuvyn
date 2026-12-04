import { createHash } from 'node:crypto'
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createWikiTargetDetailsResolver } from '../../shared/linkResolve'
import { buildMarkdownBundle } from '../../src/lib/markdownBundle'
import { analyzeNoteBundleGraph } from '../noteBundleGraph'
import { readNoteBundle } from '../noteBundleManifest'
import { rewriteNoteBundle } from '../noteBundleRewrite'

const signal = () => new AbortController().signal
const rootFile = 'project/overview'
const rootImport = 'inbox/overview/overview'
const sourceNotes = ['project/chapter-a/lock', 'project/chapter-b/lock']
const imports = ['inbox/overview/chapter-a/lock', 'inbox/overview/chapter-b/lock']
const mapping = new Map([
  ['vault/' + rootFile + '.md', rootImport + '.md'],
  ...sourceNotes.map((source, i) => ['vault/' + source + '.md', imports[i]! + '.md'] as const),
])

async function bundleFixture(raw: string, notePaths = sourceNotes) {
  const sourceFiles = Object.fromEntries(sourceNotes.map((p, i) => [p + '.md', '## Section\n\nChapter ' + (i + 1)]))
  return buildMarkdownBundle({
    path: rootFile, filename: 'overview.md', title: 'Overview', origin: 'saved',
    raw: raw + '\n\n<!--@include: ./chapter-a/lock.md-->\n\n<!--@include: ./chapter-b/lock.md-->',
  }, {
    notePaths: [rootFile, ...notePaths],
    async read({ path }) { return { content: sourceFiles[path]!, verify: async () => true } },
    async board() { throw Error('unexpected Board') },
  }, signal())
}

async function reexport(results: Awaited<ReturnType<typeof rewriteNoteBundle>>, existing: string[]) {
  const entry = results.get(rootImport + '.md')!
  return buildMarkdownBundle({
    path: rootImport, filename: 'overview.md', title: 'Overview', origin: 'saved', raw: entry.raw!,
  }, {
    notePaths: [...existing, rootImport, ...imports],
    async read({ path }) { return { content: results.get(path)!.raw!, verify: async () => true } },
    async board() { throw Error('unexpected Board') },
  }, signal())
}

async function importNavigation(raw: string, existing: string[] = [], paths = mapping, sourceInventory?: string[]) {
  const exported = await bundleFixture(raw, sourceInventory)
  const bundle = await readNoteBundle(exported.zip, signal())
  const graph = await analyzeNoteBundleGraph(bundle, signal())
  const diagnostics = { degradedNavigation: 0 }
  const results = await rewriteNoteBundle(bundle, graph, paths, existing, signal(), diagnostics)
  return { results, diagnostics, graph, raw: results.get(rootImport + '.md')!.raw! }
}

describe('bundle navigation compatibility', () => {
  it('preserves ordered bundled ambiguity, aliases and anchors through export, import and re-export', async () => {
    const { raw, graph, diagnostics, results } = await importNavigation('[[lock#section|锁机制]]')
    expect(graph.navigation).toEqual([expect.objectContaining({ ambiguous: true, path: 'vault/project/chapter-a/lock.md' })])
    expect(raw).toContain('[[lock#section|锁机制]]')
    expect(diagnostics.degradedNavigation).toBe(0)
    const bundledAgain = await readNoteBundle((await reexport(results, [])).zip, signal())
    expect((await analyzeNoteBundleGraph(bundledAgain, signal())).navigation).toEqual([
      expect.objectContaining({ ambiguous: true, path: 'vault/' + imports[0] + '.md' }),
    ])
  })

  it.each([
    ['a higher-priority match', ['lock']],
    ['an extra fallback after both bundled candidates', ['z/lock']],
    ['an extra fallback before both bundled candidates', ['a/lock']],
  ])('downgrades instead of selecting %s, keeping visible text and anchors', async (_label, existing) => {
    const nonBinding = createHash('sha256').update('lock').digest('hex').slice(0, 24)
    const collidingPath = 'nuvyn-unbundled/' + nonBinding
    const destination = [...existing, collidingPath]
    const { raw, diagnostics, results } = await importNavigation('[[lock#section|锁机制]] and [[lock#section]]', destination)
    expect(diagnostics.degradedNavigation).toBe(2)
    expect(raw).toContain('[[@/' + collidingPath + '-1#section|锁机制]]')
    expect(raw).toContain('[[@/' + collidingPath + '-1#section|lock]]')
    expect(results.size).toBe(3)
    const resolve = createWikiTargetDetailsResolver([...destination, rootImport, ...imports].sort())
    expect(resolve('@/' + collidingPath + '-1', rootImport)).toMatchObject({ target: null, candidates: [] })
    const again = await reexport(results, destination)
    expect(again.manifest.unbundledNavigation).toEqual([
      expect.objectContaining({ target: '@/' + collidingPath + '-1' }),
    ])
  })

  it('downgrades when mapping reorders both imported fallback candidates', async () => {
    const paths = new Map(mapping)
    paths.set('vault/' + sourceNotes[0] + '.md', 'inbox/overview/z/lock.md')
    paths.set('vault/' + sourceNotes[1] + '.md', 'inbox/overview/a/lock.md')
    const { raw, diagnostics } = await importNavigation('[[lock#section]]', [], paths)
    expect(diagnostics.degradedNavigation).toBe(1)
    expect(raw).toMatch(/\[\[@\/nuvyn-unbundled\/[\da-f]{24}#section\|lock\]\]/u)
  })

  it('leaves the link unresolved if only a cold index would reorder numeric paths', async () => {
    const paths = new Map(mapping)
    paths.set('vault/' + sourceNotes[0] + '.md', 'inbox/overview/chapter-10/lock.md')
    paths.set('vault/' + sourceNotes[1] + '.md', 'inbox/overview/chapter-2/lock.md')
    const { raw, diagnostics } = await importNavigation('[[lock#section]]', [], paths)
    expect(diagnostics.degradedNavigation).toBe(1)
    expect(raw).toMatch(/nuvyn-unbundled/u)
  })

  it('checks candidate identities even if the first target, count, and priority are unchanged', async () => {
    const paths = new Map(mapping)
    paths.set('vault/' + sourceNotes[1] + '.md', 'inbox/overview/chapter-b/renamed.md')
    const { raw, diagnostics } = await importNavigation('[[lock#section|Lock]]', ['z/lock'], paths)
    expect(diagnostics.degradedNavigation).toBe(1)
    expect(raw).toMatch(/\[\[@\/nuvyn-unbundled\/[\da-f]{24}#section\|Lock\]\]/u)
  })

  it('downgrades an ambiguous shared Markdown definition once for both uses', async () => {
    const original = '[First][ref] and [Second][ref].\n\n[ref]: lock.md#section "Anchor title"'
    const { raw, graph, diagnostics } = await importNavigation(original, ['z/lock'])
    expect(graph.navigation.map(item => item.ambiguous)).toEqual([true, true])
    expect(raw).toContain('[First][ref] and [Second][ref].')
    expect(raw).toMatch(/\[ref\]: @\/nuvyn-unbundled\/[\da-f]{24}\.md#section "Anchor title"/u)
    expect(diagnostics.degradedNavigation).toBe(2)
  })

  it('uses an escaped separator when preserving implicit visible text inside a table', async () => {
    const table = ['| Heading | Other |', '| --- | --- |', '| [[lock#section]] | Unchanged |'].join('\n')
    const { raw, diagnostics } = await importNavigation(table, ['other/lock'])
    expect(diagnostics.degradedNavigation).toBe(1)
    expect(raw).toMatch(/\| \[\[@\/nuvyn-unbundled\/[\da-f]{24}#section\\\|lock\]\] \| Unchanged \|/u)
  })

  it('does not preserve reversed warm Reader priority from an archive with reordered resources', async () => {
    const exported = await bundleFixture('[[lock#section]]')
    const files = unzipSync(exported.zip)
    const manifest = { ...exported.manifest, resources: [...exported.manifest.resources].reverse() }
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest))
    const archive = await readNoteBundle(zipSync(files), signal())
    const graph = await analyzeNoteBundleGraph(archive, signal())
    const diagnostics = { degradedNavigation: 0 }
    const rewritten = await rewriteNoteBundle(archive, graph, mapping, [], signal(), diagnostics)
    expect(diagnostics.degradedNavigation).toBe(1)
    expect(rewritten.get(rootImport + '.md')?.raw).toMatch(/\[\[@\/nuvyn-unbundled\/[\da-f]{24}#section\|lock\]\]/u)
  })

  it('rebinds an explicit bundled target and roots a shared omitted definition without touching labels', async () => {
    const original = [
      '[[ @/project/chapter-a/lock#section ]]',
      '',
      '[Document A][ref] and [Document B][ref].',
      '',
      '[ref]: omitted.md#section "Shared definition"',
      '',
      '[[nonexistent]]',
    ].join('\n')
    const { raw, diagnostics } = await importNavigation(original, ['inbox/overview/omitted', 'project/chapter-a/lock'])
    expect(diagnostics.degradedNavigation).toBe(0)
    expect(raw).toContain('[[ @/' + imports[0] + '#section |@/project/chapter-a/lock]]')
    expect(raw).toContain('[Document A][ref] and [Document B][ref].')
    expect(raw).toMatch(/\[ref\]: @\/nuvyn-unbundled\/[\da-f]{24}\.md#section "Shared definition"/u)
    expect(raw).toContain('[[nonexistent]]')
  })
})
