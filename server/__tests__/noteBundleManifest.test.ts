import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildMarkdownBundle } from '../../src/lib/markdownBundle'
import { analyzeNoteBundleGraph } from '../noteBundleGraph'
import { readNoteBundle } from '../noteBundleManifest'
import { rewriteNoteBundle } from '../noteBundleRewrite'
import { planNoteBundle } from '../noteBundlePlan'
import { readNoteBundleZip } from '../noteBundleZip'

const signal = () => new AbortController().signal
const boardId = '8a1c2544-dad0-4f20-a593-7bbc59882921'
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64'))
const code = '\uFEFF// source\r\nclass Main {}\r\n'
const encoder = new TextEncoder()

async function fixture(append = '') {
  const assets: Record<string, string | Uint8Array> = {
    'inbox/chapter.md': '# Part\n',
    'inbox/example.java': code,
    'attachments/image.png': png,
  }
  return buildMarkdownBundle({
    path: 'inbox/sample', title: 'sample', origin: 'saved', filename: 'sample.md',
    raw: '正文\n\n<!--@include: ./chapter.md-->\n\n<<< ./example.java{2-2}\n\n![Image](@/attachments/image.png)\n\n![Board](board:' + boardId + ')' + append,
  }, {
    notePaths: ['inbox/sample', 'inbox/章节'],
    read: async ({ path }) => ({ content: assets[path]!, verify: async () => true }),
    board: async () => ({ bytes: svg, revision: 3, verify: async () => true }),
  }, signal())
}

describe('server Markdown Bundle v1 validation', () => {
  it('reads the production exporter’s stored images, deflated entries, stream descriptors', async () => {
    const result = await fixture()
    const bundle = await readNoteBundle(result.zip, signal())
    expect(bundle.archiveHash).toBe(createHash('sha256').update(result.zip).digest('hex'))
    expect(bundle.entry.path).toBe('vault/inbox/sample.md')
    expect(bundle.resources.get('vault/inbox/chapter.md')?.raw).toBe('# Part\n')
    expect(bundle.resources.get('vault/inbox/example.java')?.bytes).toEqual(encoder.encode(code))
    expect(bundle.resources.get('vault/attachments/image.png')?.bytes).toEqual(png)
    expect(bundle.resources.get('boards/' + boardId + '.svg')?.kinds).toEqual(new Set(['board']))
    expect(bundle.resources.size).toBe(5)
    const graph = await analyzeNoteBundleGraph(bundle, signal())
    expect(graph.content.map(ref => ref.path).sort()).toEqual([
      'boards/' + boardId + '.svg', 'vault/attachments/image.png', 'vault/inbox/chapter.md', 'vault/inbox/example.java',
    ])
  })

  it('accepts a Unicode filename on a plain Note', async () => {
    const result = await buildMarkdownBundle({
      path: 'inbox/中文', title: '中文', filename: '中文.md', raw: '# 中文',
    }, { notePaths: [], read: async () => { throw Error('no dependency') }, board: async () => { throw Error('no Board') } }, signal())
    const bundle = await readNoteBundle(result.zip, signal())
    expect(bundle.entry.path).toBe('vault/inbox/中文.md')
    expect(await analyzeNoteBundleGraph(bundle, signal())).toMatchObject({ content: [], navigation: [] })
  })

  it('reparses mapped resources and does not bind an omitted WikiLink to a same-name Note', async () => {
    const verified = await readNoteBundle((await fixture('\n\n[[transaction#old|Old]]')).zip, signal())
    const graph = await analyzeNoteBundleGraph(verified, signal())
    expect(graph.navigation).toEqual([expect.objectContaining({ path: null })])
    const paths = new Map([
      ['vault/inbox/sample.md', 'archive/java/sample.md'],
      ['vault/inbox/chapter.md', 'archive/java/chapter.md'],
      ['vault/inbox/example.java', 'archive/java/code/example.java'],
      ['vault/attachments/image.png', 'attachments/images/imported.png'],
      ['boards/' + boardId + '.svg', 'attachments/images/imported.svg'],
    ])
    const result = await rewriteNoteBundle(verified, graph, paths, ['archive/java/transaction'], signal())
    const root = result.get('archive/java/sample.md')?.raw
    expect(root).toContain('<!--@include: ./chapter.md-->')
    expect(root).toContain('<<< @/archive/java/code/example.java{2-2}')
    expect(root).toContain('![Board](@/attachments/images/imported.svg)')
    expect(root).toContain('![Image](@/attachments/images/imported.png)')
    expect(root).toMatch(/\[\[@\/nuvyn-unbundled\/[0-9a-f]{24}#old\|Old\]\]/u)
    expect(result.get('archive/java/code/example.java')?.bytes).toEqual(encoder.encode(code))
  })

  it('allows benign explicit directory entries, without turning them into resources', async () => {
    const { zip } = await fixture()
    const files = unzipSync(zip)
    const bundle = await readNoteBundle(zipSync({ 'vault/': new Uint8Array(), 'vault/inbox/': new Uint8Array(), ...files }), signal())
    expect(bundle.resources.size).toBe(5)
  })

  it.each([
    ['missing manifest', 'invalid-bundle-manifest', (f: Record<string, Uint8Array>) => { delete f['manifest.json'] }],
    ['missing entry', 'bundle-integrity-failed', (f: Record<string, Uint8Array>) => { delete f['vault/inbox/sample.md'] }],
    ['changed text', 'bundle-integrity-failed', (f: Record<string, Uint8Array>) => { f['vault/inbox/sample.md']![0] = 33 }],
    ['untracked file', 'invalid-bundle-manifest', (f: Record<string, Uint8Array>) => { f['vault/new.md'] = encoder.encode('untracked') }],
    ['case collision', 'invalid-bundle-path', (f: Record<string, Uint8Array>) => { f['vault/inbox/Example.java'] = encoder.encode('copy') }],
    ['broken manifest', 'invalid-bundle-manifest', (f: Record<string, Uint8Array>) => { f['manifest.json'] = encoder.encode('{') }],
  ] as const)('rejects %s', async (_label, expected, edit) => {
    const { zip } = await fixture()
    const files = unzipSync(zip)
    edit(files)
    await expect(readNoteBundle(zipSync(files), signal())).rejects.toMatchObject({ code: expected })
  })

  it('rejects an unsupported manifest version', async () => {
    const { zip, manifest } = await fixture()
    const files = unzipSync(zip)
    files['manifest.json'] = encoder.encode(JSON.stringify({ ...manifest, formatVersion: 2 }))
    await expect(readNoteBundle(zipSync(files), signal())).rejects.toMatchObject({ code: 'unsupported-bundle-version' })
  })

  it('rejects a misidentified image even when its declared digest is correct', async () => {
    const { zip, manifest } = await fixture()
    const files = unzipSync(zip)
    const name = 'vault/attachments/image.png'
    const bytes = encoder.encode('not a PNG')
    files[name] = bytes
    const resources = manifest.resources.map(record => record.bundlePath !== name ? record : {
      ...record, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    })
    files['manifest.json'] = encoder.encode(JSON.stringify({ ...manifest, resources }))
    await expect(readNoteBundle(zipSync(files), signal())).rejects.toMatchObject({ code: 'invalid-bundle-image' })
  })

  it('rejects a truncated archive and does not process a cancelled request', async () => {
    const { zip } = await fixture()
    await expect(readNoteBundleZip(zip.subarray(0, zip.length - 1), signal())).rejects.toMatchObject({ code: 'invalid-bundle-zip' })
    const controller = new AbortController()
    controller.abort()
    await expect(readNoteBundleZip(zip, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('Bundle planning without Vault writes', () => {
  it('plans a complete sibling directory, preserves conflicts, and binds the preview to its folder', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-bundle-plan-'))
    const db = new Database(':memory:')
    try {
      db.exec('CREATE TABLE documents(path TEXT); CREATE TABLE metadata_migrations(path TEXT)')
      await fs.mkdir(path.join(root, 'literature'))
      const { zip } = await fixture()
      const plan = (strategy: 'keep-both' | 'skip') => planNoteBundle(root, db, 'literature', strategy, zip, 'preview-seed', [], signal())
      const plain = await plan('keep-both')
      expect(plain.preview).toMatchObject({ entryPath: 'literature/sample/sample.md', documentCount: 2, resourceCount: 3, conflict: false })
      expect((await plan('keep-both')).revision).toBe(plain.revision)
      expect(await fs.readdir(path.join(root, 'literature'))).toEqual([])
      expect(await fs.readdir(root)).toEqual(['literature'])
      await fs.writeFile(path.join(root, 'literature', 'Sample.md'), '# Existing')
      const conflict = await plan('keep-both')
      expect(conflict.preview).toMatchObject({ entryPath: 'literature/sample-1/sample.md', conflict: true })
      expect(conflict.revision).not.toBe(plain.revision)
      expect(conflict.results.get('literature/sample-1/example.java')?.bytes).toEqual(encoder.encode(code))
      expect((await plan('skip')).preview).toMatchObject({ entryPath: null, skipped: true, conflict: true })
      expect(await fs.readdir(path.join(root, 'literature'))).toEqual(['Sample.md'])
      expect(await fs.readFile(path.join(root, 'literature', 'Sample.md'), 'utf8')).toBe('# Existing')
    } finally {
      db.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
