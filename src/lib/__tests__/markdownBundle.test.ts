import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { buildMarkdownBundle, type MarkdownBundleSources } from '../markdownBundle'
import { assertBundlePath, assertUniqueBundlePaths, createMarkdownBundleZip } from '../markdownBundleZip'
import type { DocumentExportSnapshot } from '../documentExport'

const boardId = '8a1c2544-dad0-4f20-a593-7bbc59882921'
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNkAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64'))
const root = (raw: string, path = 'inbox/chapter') => ({
  raw, path, title: 'Test note', filename: 'chapter.md', origin: 'editor',
}) satisfies DocumentExportSnapshot
const signal = () => new AbortController().signal
const utf8 = (data: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(data)
const authPath = '/api/markdown-resources?kind=image&path=attachments%2Fdiagram.png'

function setup(resources: Record<string, string | Uint8Array> = {}, paths: string[] = []) {
  const verify = vi.fn(async () => true)
  const read = vi.fn<MarkdownBundleSources['read']>(async ({ path }) => {
    if (!(path in resources)) throw new Error('missing')
    return { content: resources[path]!, verify }
  })
  const board = vi.fn(async () => ({ bytes: svg, revision: 7, verify }))
  return { read, board, notePaths: paths, verify }
}

describe('Markdown Bundle', () => {
  it('preserves original bytes, limits dependency closure to effective Include ranges, and validates the final extracted graph', async () => {
    const raw = [
      '\uFEFF---', 'title: Sample', '---', '正文',
      '', '[[secret-note]]', '[Other](./other.md)', '',
      '![One][diagram] and [Open][diagram]', '', '[diagram]: @/attachments/diagram.png "Title"',
      '', '![Two](' + authPath + ')', '![Remote](https://images.example.org/public.png?signature=secret)',
      '', '<!--@include: ./chapters/part.md{1-3}-->', '', '<<< ./code/example.java{2-2}',
      '', '![Board](board:' + boardId + ')', '![Again](board:' + boardId + ')',
      '', '```md', '![not executed](./not-read.png)', '```', '<!-- ordinary comment -->', '',
    ].join('\r\n')
    const part = [
      '![Relative](../../attachments/diagram.png)',
      '<!--@include: ./deep.md-->',
      '',
      '![Ignored](./missing-outside-selection.png)', '',
    ].join('\n')
    const deep = '![Same name](./diagram.png)\n'
    const snippet = '\uFEFF// original\r\nclass Example {}\r\n// retained\r\n'
    const sources = setup({
      'attachments/diagram.png': png,
      'inbox/chapters/diagram.png': png,
      'inbox/chapters/part.md': part,
      'inbox/chapters/deep.md': deep,
      'inbox/code/example.java': snippet,
    }, ['inbox/chapter', 'inbox/secret-note', 'inbox/other'])
    const output = await buildMarkdownBundle(root(raw), sources, signal())
    const arch = unzipSync(output.zip)
    expect(Object.keys(arch).sort()).toEqual([
      'README.md', 'boards/' + boardId + '.svg', 'manifest.json', 'vault/attachments/diagram.png',
      'vault/inbox/chapter.md', 'vault/inbox/chapters/deep.md', 'vault/inbox/chapters/diagram.png',
      'vault/inbox/chapters/part.md', 'vault/inbox/code/example.java',
    ])
    expect(utf8(arch['vault/inbox/chapter.md']!)).toBe(raw
      .replace('@/attachments/diagram.png', '../attachments/diagram.png')
      .replace(authPath, '../attachments/diagram.png')
      .replaceAll('board:' + boardId, '../../boards/' + boardId + '.svg'))
    expect(utf8(arch['vault/inbox/chapters/part.md']!)).toBe(part)
    expect(utf8(arch['vault/inbox/chapters/deep.md']!)).toBe(deep)
    expect(utf8(arch['vault/inbox/code/example.java']!)).toBe(snippet)
    expect(arch['vault/attachments/diagram.png']).toEqual(png)
    expect(output.manifest).toMatchObject({
      formatVersion: 1, entry: 'vault/inbox/chapter.md', rootSnapshot: 'editor',
      externalResources: [{ url: 'https://images.example.org/public.png' }],
      unbundledNavigation: [{ target: 'secret-note' }, { target: './other' }],
    })
    expect(output.manifest.resources).toContainEqual(expect.objectContaining({ sourceId: boardId, revision: 7, representation: 'static-svg' }))
    for (const entry of output.manifest.resources) {
      const bytes = arch[entry.bundlePath]!
      expect(bytes).toHaveLength(entry.bytes)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
    }
    expect(sources.read).toHaveBeenCalledTimes(5)
    expect(sources.board).toHaveBeenCalledExactlyOnceWith(boardId, expect.any(AbortSignal))
    expect(sources.verify).toHaveBeenCalledTimes(6)
    expect(JSON.stringify(output.manifest)).not.toContain('signature=secret')
    if (process.env.NUVYN_BUNDLE_EXAMPLE) writeFileSync(process.env.NUVYN_BUNDLE_EXAMPLE, output.zip)
  })

  it.each(['', '# 中文\r\n\r\nOnly text'])('keeps an empty or plain Note and a Unicode filename', async raw => {
    const result = await buildMarkdownBundle(root(raw, 'archive/中文'), setup(), signal())
    expect(result.filename).toBe('中文.zip')
    expect(utf8(unzipSync(result.zip)['vault/archive/中文.md']!)).toBe(raw)
  })

  it('preserves a supported data URI without fetching it or producing a separate file', async () => {
    const raw = '![Inline](data:image/png;base64,' + Buffer.from(png).toString('base64') + ')'
    const source = setup()
    const result = await buildMarkdownBundle(root(raw), source, signal())
    expect(utf8(unzipSync(result.zip)['vault/inbox/chapter.md']!)).toBe(raw)
    expect(source.read).not.toHaveBeenCalled()
  })

  it.each([
    ['![X](./missing.png)', {}, 'resource-unavailable'],
    ['<!--@include: ./chapter.md-->', {}, 'include-cycle'],
    ['<!--@include: ./a.md-->', { 'inbox/a.md': '<!--@include: ./chapter.md-->' }, 'include-cycle'],
    ['<<< ./foo.ts{30-40}', { 'inbox/foo.ts': 'const x = 1' }, 'resource-selection-rejected'],
    ['![X](/api/markdown-resources?kind=image&path=inbox/x.png&path=inbox/y.png)', {}, 'invalid-resource-path'],
    ['<!--@include: @/diary/2026-02-01.md-->', {}, 'protected-resource'],
    ['<img src="./maybe.png">', {}, 'unverifiable-reference'],
    ['![X][image]\n\n<!--@include: ./defs.md-->', { 'inbox/defs.md': '[image]: @/attachments/diagram.png', 'attachments/diagram.png': png }, 'unverifiable-rewrite'],
  ] as const)('fails closed for %s', async (raw, resources, code) => {
    await expect(buildMarkdownBundle(root(raw), setup(resources), signal())).rejects.toMatchObject({ code })
  })

  it('hashes the final bytes locally even on a plain-HTTP NAS', async () => {
    vi.stubGlobal('crypto', undefined)
    try {
      const output = await buildMarkdownBundle(root('original'), setup(), signal())
      expect(output.manifest.resources[0]?.sha256).toBe(createHash('sha256').update('original').digest('hex'))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps unbundled navigation separate from all asset reads', async () => {
    const source = setup({}, ['inbox/known'])
    const raw = '[[known]] [[never-created]] [Web](https://example.org)'
    const output = await buildMarkdownBundle(root(raw), source, signal())
    expect(utf8(unzipSync(output.zip)['vault/inbox/chapter.md']!)).toBe(raw)
    expect(output.manifest.unbundledNavigation.map(item => item.target)).toEqual(['known', 'never-created'])
    expect(source.read).not.toHaveBeenCalled()
  })

  it('does not bind an unbundled WikiLink to an included same-basename Note', async () => {
    const sources = setup({ 'archive/same.md': '# Included' }, ['inbox/same', 'archive/same'])
    const raw = '[[same]]\n\n<!--@include: @/archive/same.md-->'
    const output = await buildMarkdownBundle(root(raw), sources, signal())
    expect(utf8(unzipSync(output.zip)['vault/inbox/chapter.md']!)).toBe(
      '[[@/inbox/same]]\n\n<!--@include: ../archive/same.md-->',
    )
    expect(output.manifest.unbundledNavigation).toMatchObject([{ target: 'same' }])
  })

  it('does not download a stale resource snapshot after a fingerprint mismatch', async () => {
    const sources = setup({ 'inbox/a.png': png })
    sources.verify.mockResolvedValue(false)
    await expect(buildMarkdownBundle(root('![X](./a.png)'), sources, signal())).rejects.toMatchObject({
      code: 'resource-changed', source: { path: 'inbox/chapter', line: 1 },
    })
  })

  it('rejects an invalid or changed Board rather than packaging a placeholder', async () => {
    const sources = setup()
    const raw = '![Board](board:' + boardId + ')'
    sources.board.mockResolvedValueOnce({ bytes: png, revision: 7, verify: sources.verify })
    await expect(buildMarkdownBundle(root(raw), sources, signal())).rejects.toMatchObject({ code: 'invalid-board' })
    sources.verify.mockResolvedValue(false)
    await expect(buildMarkdownBundle(root(raw), sources, signal())).rejects.toMatchObject({ code: 'resource-changed' })
  })

  it('stops when the signal is aborted during resource retrieval', async () => {
    const controller = new AbortController()
    const sources = setup()
    sources.read.mockImplementation(async () => { controller.abort(); return { content: png, verify: sources.verify } })
    await expect(buildMarkdownBundle(root('![X](./a.png)'), sources, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(sources.verify).not.toHaveBeenCalled()
  })
})

describe('Markdown Bundle path and ZIP limits', () => {
  it.each(['../secret', '/root.png', 'C:/a', 'a\\b', 'a/%2e', 'a//b', 'a/NUL.png', 'a/LPT².txt', 'a/end.', 'a/a\u0000b', '.git/config'])
  ('rejects unsafe entries: %s', path => expect(() => assertBundlePath(path)).toThrow('unsafe-path'))
  it.each([['a/x', 'A/y'], ['a', 'a/b'], ['a', 'a'], ['a/é', 'a/e\u0301']])('rejects portable path collisions: %s', (a, b) => {
    expect(() => assertUniqueBundlePaths([a, b])).toThrow('path-collision')
  })

  it('rejects oversized or cancelled input before starting compression', () => {
    const entries = new Map([['large', new Uint8Array(64 * 1024 * 1024 + 1)]])
    expect(() => createMarkdownBundleZip(entries, signal())).toThrow('resource-limit')
    const controller = new AbortController()
    controller.abort()
    expect(() => createMarkdownBundleZip(new Map(), controller.signal)).toThrow(/cancelled/i)
  })
})
