import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import Database from 'better-sqlite3'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { zipSync, unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildFolderBundle } from '../../src/lib/markdownBundle'
import { createMarkdownBundleZip } from '../../src/lib/markdownBundleZip'
import { createWikiTargetResolver } from '../../shared/linkResolve'
import { analyzeMarkdownDependencies } from '../../shared/markdown/markdownDependencies'
import { readMarkdownResource } from '../markdownResources'
import { inspectFolderBundle } from '../folderBundleInventory'
import { readPortableBundle } from '../noteBundleManifest'
import { readNoteBundleArchive } from '../noteBundleZip'
import { planNoteBundle } from '../noteBundlePlan'
import { __setNoteBundleTestHook } from '../noteBundleTransaction'
import { executeNoteBundle, readBundleImportReceipt, recoverNoteImport } from '../noteImportTransaction'
import { createDocumentMetadata, getDocumentMetadata } from '../documentMetadata'
import { createAuthenticatedTestContext, closeAuthTestContext } from './helpers/auth'

const sig = () => new AbortController().signal
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')
let tmp: string
let source: string
let target: string
let origin: ReturnType<typeof createAuthenticatedTestContext>
let receiver: ReturnType<typeof createAuthenticatedTestContext>

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(tmpdir(), 'nuvyn-folder-bundle-'))
  source = path.join(tmp, 'source')
  target = path.join(tmp, 'target')
  await fs.mkdir(path.join(source, 'inbox/project'), { recursive: true })
  await fs.mkdir(path.join(target, 'inbox'), { recursive: true })
  origin = createAuthenticatedTestContext()
  receiver = createAuthenticatedTestContext()
})
afterEach(async () => {
  __setNoteBundleTestHook()
  closeAuthTestContext(origin)
  closeAuthTestContext(receiver)
  await fs.rm(tmp, { recursive: true, force: true })
})

async function put(root: string, relative: string, bytes: string | Buffer) {
  const file = path.join(root, relative)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, bytes)
}

async function exported(root: string, folder: string, db = origin.db, reads = new Map<string, number>(),
  board: import('../../src/lib/markdownBundle').MarkdownBundleSources['board'] = async () => { throw Error('Unexpected Board reference') },
) {
  const { inventory } = await inspectFolderBundle(root, db, folder, sig())
  return buildFolderBundle(inventory, {
    notePaths: inventory.notePaths,
    async read({ kind, path, signal }) {
      reads.set(path, (reads.get(path) ?? 0) + 1)
      const result = await readMarkdownResource(kind, path, signal, root, undefined, { exactBytes: true })
      return { content: result.content, verify: async () => true }
    },
    board,
  }, sig())
}

const seed = '065f0c6a-dd91-43c4-9b40-0d23b08cbe7b'
const plan = (zip: Uint8Array, strategy: 'skip' | 'keep-both' = 'keep-both') =>
  planNoteBundle(target, receiver.db, 'inbox', strategy, zip, seed, ['inbox/project/local', 'inbox/outside'], sig())

describe('Folder Bundle cross-Vault migration', () => {
  it('retains expanded content, unlinked Notes, unused sources/images, empty folders, and new metadata identity', async () => {
    await fs.mkdir(path.join(source, 'inbox/project/empty/nested'), { recursive: true })
    await put(source, 'inbox/project/start.md', [
      '# Heading', '', '[[./local#section|Local]]', '[[../outside#section|Not imported]]', '',
      '<!--@include: ../shared/common.md{1-3}-->', '', '![A](./assets/shared.png)', '',
      '<<< ../shared/shared.java{1-1}', '',
    ].join('\n'))
    await put(source, 'inbox/project/local.md', '## Section\n\n![B](./assets/shared.png)\n')
    await put(source, 'inbox/project/unlinked.md', '# Unlinked\n')
    await put(source, 'inbox/project/assets/shared.png', png)
    await put(source, 'inbox/project/assets/orphan.png', png)
    await put(source, 'inbox/project/code/Thing.java', 'class Thing {}\n')
    await put(source, 'inbox/project/unsupported.zip', 'not shared')
    await put(source, 'inbox/project/config.json', '{"test":"must not be included"}')
    await put(source, 'inbox/project/.nuvyn-import-probe.md', '# Technical')
    await put(source, 'inbox/shared/common.md', '## Common\n\nIncluded once\n\nNot selected\n')
    await put(source, 'inbox/shared/shared.java', 'class Shared {}\n// not selected\n')
    await put(source, 'inbox/outside.md', '## Section\n')
    const original = createDocumentMetadata(origin.db, { path: 'inbox/project/start', title: 'SQLite title', tags: ['Java'],
      summary: 'Project summary', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_001_000 })
    await put(target, 'inbox/project/local.md', '# Incumbent\n')
    await put(target, 'inbox/outside.md', '# Unrelated destination\n')
    const reads = new Map<string, number>()
    const archive = await exported(source, 'inbox/project', origin.db, reads)
    expect(reads.get('inbox/project/assets/shared.png')).toBe(1)
    expect(archive.manifest.excludedFiles).toEqual(['inbox/project/config.json', 'inbox/project/unsupported.zip'])
    expect(archive.manifest.unbundledNavigation).toContainEqual(expect.objectContaining({ target: '../outside' }))
    const checked = await readPortableBundle(archive.zip, sig())
    expect(checked.roots).toHaveLength(3)
    expect(checked.project?.directories).toContain('vault/inbox/project/empty/nested')
    expect(checked.resources.has('vault/inbox/project/assets/orphan.png')).toBe(true)
    expect(checked.resources.has('vault/inbox/outside.md')).toBe(false)
    const prepared = await plan(archive.zip)
    expect(prepared.preview).toMatchObject({ conflict: true, projectFolder: 'inbox/project-1', documentCount: 3, resourceCount: 5 })
    const applied = await executeNoteBundle(target, receiver.db, prepared, 'folder-test', 1, Date.now() + 30_000)
    expect(applied.projectFolder).toBe('inbox/project-1')
    expect(readBundleImportReceipt(receiver.db, 'folder-test', 1, archive.zip, 'inbox', 'keep-both')).toEqual(applied)
    expect(await fs.readdir(path.join(target, 'inbox/project-1/empty/nested'))).toEqual([])
    expect(await fs.readFile(path.join(target, 'inbox/project/local.md'), 'utf8')).toBe('# Incumbent\n')
    expect(await fs.readFile(path.join(target, 'inbox/project-1/code/Thing.java'), 'utf8')).toBe('class Thing {}\n')
    expect(await fs.readFile(path.join(target, 'inbox/project-1/assets/orphan.png'))).toEqual(png)
    const imported = getDocumentMetadata(receiver.db, 'inbox/project-1/start')
    expect(imported).toMatchObject({ title: original.title, tags: original.tags, summary: original.summary, createdAt: original.createdAt, updatedAt: original.updatedAt })
    expect(imported?.id).not.toBe(original.id)
    const document = await fs.readFile(path.join(target, 'inbox/project-1/start.md'), 'utf8')
    const report = await analyzeMarkdownDependencies(document, 'inbox/project-1/start', {
      async read({ kind, path }) {
        if (kind === 'image') throw Error('unexpected read')
        const resource = await readMarkdownResource(kind, path, sig(), target)
        if (typeof resource.content !== 'string') throw Error('unexpected bytes')
        return { kind, path, content: resource.content }
      },
    }, sig(), { portable: true })
    expect(report.resourceIssues).toEqual([])
    const resolve = createWikiTargetResolver(applied.paths.concat(['inbox/project/local', 'inbox/outside']))
    const wikilinks = report.portableReferences!.filter(ref => ref.kind === 'wiki')
    expect(wikilinks.map(ref => resolve(ref.target, 'inbox/project-1/start').target)).toEqual(['inbox/project-1/local', null])
    expect(report.portableReferences).toContainEqual(expect.objectContaining({ target: 'inbox/project-1/bundle-dependencies/inbox/shared/common.md' }))
    const second = await exported(target, 'inbox/project-1', receiver.db)
    expect(second.manifest.directories).toContain('vault/inbox/project-1/empty/nested')
    expect(second.manifest.resources.some(resource => resource.bundlePath.endsWith('/assets/orphan.png'))).toBe(true)
  })

  it('shares one Board preview and one ranged Include/Snippet source across independent roots', async () => {
    const id = randomUUID()
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="150" height="35">' +
      '<text x="3" y="20">线程死锁</text><path d="M5 29H145" fill="none" stroke="black" style="stroke-opacity:.55"/></svg>')
    const snippet = '\ufeff// #region first\r\nclass Lock {}\r\n// #endregion first\r\n' +
      '// #region second\r\nclass Thread {}\r\n// #endregion second\r\n'
    await put(source, 'inbox/shared/code.java', snippet)
    await put(source, 'inbox/shared/common.md', '### First\n\n![One](./one.png)\n\n### Second\n\n![Two](./two.png)\n')
    await put(source, 'inbox/shared/one.png', png)
    await put(source, 'inbox/shared/two.png', png)
    await put(source, 'inbox/project/nested/inner.md', '<!--@include: ../../shared/common.md{1-3}-->\n')
    await put(source, 'inbox/project/a.md',
      '<!--@include: ./nested/inner.md-->\n\n<<< ../shared/code.java#first\n\n![Board](board:' + id + ')\n')
    await put(source, 'inbox/project/b.md', '<!--@include: ../shared/common.md{5-7}-->\n\n<<< ../shared/code.java#second\n'
      + '\n![Board](board:' + id + ')\n\n[Attachment][shared]\n\n[shared]: ../shared/two.png\n')
    const reads = new Map<string, number>()
    let boards = 0
    const result = await exported(source, 'inbox/project', origin.db, reads, async value => {
      expect(value).toBe(id)
      boards++
      return { bytes: svg, revision: 9, verify: async () => true }
    })
    expect(boards).toBe(1)
    expect(reads.get('inbox/shared/common.md')).toBe(1)
    expect(reads.get('inbox/shared/code.java')).toBe(1)
    expect(reads.has('inbox/project/nested/inner.md')).toBe(false)
    const prepared = await plan(result.zip)
    const applied = await executeNoteBundle(target, receiver.db, prepared, 'shared-board', 1, Date.now() + 30_000)
    const project = applied.projectFolder!
    const results = [...prepared.results.values()]
    const staticBoard = results.find(file => file.kinds.has('board'))!
    expect(staticBoard.path).toMatch(/^attachments\/images\//u)
    const savedBoard = await fs.readFile(path.join(target, staticBoard.path), 'utf8')
    expect(savedBoard).toContain('线程死锁')
    expect(savedBoard).toContain('style="stroke-opacity:.55"')
    expect(await fs.readFile(path.join(target, project, 'bundle-dependencies/inbox/shared/code.java'), 'utf8')).toBe(snippet)
    const again = await exported(target, project, receiver.db)
    const manifest = await readPortableBundle(again.zip, sig())
    expect([...manifest.resources.values()].filter(item => item.kinds.has('image')).length).toBe(3)
    expect([...manifest.resources.values()].filter(item => item.kinds.has('board')).length).toBe(0)
  })

  it('restores a source-only project without inventing a Note', async () => {
    await put(source, 'inbox/project/example.java', 'class Example {}\n')
    const archive = await exported(source, 'inbox/project')
    const prepared = await plan(archive.zip)
    const applied = await executeNoteBundle(target, receiver.db, prepared, 'code-only', 1, Date.now() + 30_000)
    expect(applied).toMatchObject({ paths: [], resourceCount: 1, projectFolder: 'inbox/project' })
    expect(await fs.readdir(path.join(target, 'inbox/project'))).toEqual(['example.java'])
  })

  it('imports an empty project and atomically skips an occupied project', async () => {
    const archive = await exported(source, 'inbox/project')
    expect(archive.manifest.documents).toEqual([])
    const prepared = await plan(archive.zip)
    const result = await executeNoteBundle(target, receiver.db, prepared, 'empty-project', 1, Date.now() + 30_000)
    expect(result).toMatchObject({ paths: [], resourceCount: 0, projectFolder: 'inbox/project' })
    expect(await fs.readdir(path.join(target, 'inbox/project'))).toEqual([])
    const skip = await plan(archive.zip, 'skip')
    expect(skip.preview.skipped).toBe(true)
    const skipped = await executeNoteBundle(target, receiver.db, skip, 'skip-project', 1, Date.now() + 30_000)
    expect(skipped).toMatchObject({ skipped: 1, paths: [] })
    expect(skipped.projectFolder).toBeUndefined()
  })

  it('rolls back empty directories and published binary entries before the metadata boundary', async () => {
    await fs.mkdir(path.join(source, 'inbox/project/empty/nested'), { recursive: true })
    await put(source, 'inbox/project/assets/orphan.png', png)
    const archive = await exported(source, 'inbox/project')
    const prepared = await plan(archive.zip)
    __setNoteBundleTestHook(point => { if (point === 'before-metadata') throw Error('simulated interruption') })
    await expect(executeNoteBundle(target, receiver.db, prepared, 'interrupt', 1, Date.now() + 30_000)).rejects.toMatchObject({ code: 'write-failed' })
    expect(await fs.readdir(path.join(target, 'inbox'))).toEqual([])
    expect(readBundleImportReceipt(receiver.db, 'interrupt', 1, archive.zip, 'inbox', 'keep-both')).toBeNull()
    expect(receiver.db.prepare('SELECT COUNT(*) FROM note_bundle_entries').pluck().get()).toBe(0)
    __setNoteBundleTestHook()
    await expect(executeNoteBundle(target, receiver.db, prepared, 'retry', 1, Date.now() + 30_000)).resolves.toMatchObject({ projectFolder: 'inbox/project' })
  })

  it.skipIf(process.platform === 'win32').each([false, true])('recovers a real killed writer (binary resources: %s)', async binary => {
    await fs.mkdir(path.join(source, 'inbox/project/empty/nested'), { recursive: true })
    if (binary) await put(source, 'inbox/project/assets/binary.png', png)
    const output = await exported(source, 'inbox/project')
    const zip = path.join(tmp, 'project.zip')
    const dbPath = path.join(tmp, 'crash.db')
    await fs.writeFile(zip, output.zip)
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/__tests__/fixtures/note-bundle-crash-child.ts'], {
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NUVYN_IMPORT_VAULT: target,
        NUVYN_IMPORT_DB: dbPath, NUVYN_IMPORT_ZIP: zip, NUVYN_IMPORT_CRASH_POINT: 'bundle-before-metadata' },
    })
    const exited = once(child, 'exit')
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Missing durable checkpoint: ' + stderr)), 6000)
        timer.unref()
        child.stdout.on('data', () => {
          if (stdout.includes('READY:bundle-before-metadata')) {
            clearTimeout(timer)
            resolve()
          }
        })
        void exited.then(() => { clearTimeout(timer); reject(Error('Child exited before durable checkpoint: ' + stderr)) }, reject)
      })
      expect(await fs.readdir(path.join(target, 'inbox/project/empty/nested'))).toEqual([])
      if (binary) expect(await fs.readFile(path.join(target, 'inbox/project/assets/binary.png'))).toEqual(png)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
    }
    const db = new Database(dbPath)
    try {
      expect(() => db.prepare('SELECT id FROM note_import_journal').get()).not.toThrow()
      expect(db.prepare('SELECT id FROM note_import_journal').get()).toBeTruthy()
      await expect(inspectFolderBundle(target, db, 'inbox/project', sig())).rejects.toMatchObject({ code: 'resource-changed' })
      await recoverNoteImport(target, db)
      expect(await fs.readdir(path.join(target, 'inbox'))).toEqual([])
      expect(db.prepare('SELECT id FROM note_import_journal').get()).toBeUndefined()
      expect(db.prepare('SELECT COUNT(*) FROM note_bundle_entries').pluck().get()).toBe(0)
    } finally { db.close() }
  }, 10_000)

  it('detects saved snapshot changes and rejects forged directory declarations', async () => {
    const first = await inspectFolderBundle(source, origin.db, 'inbox/project', sig())
    await fs.mkdir(path.join(source, 'inbox/project/added'))
    const later = await inspectFolderBundle(source, origin.db, 'inbox/project', sig())
    expect(later.revision).not.toBe(first.revision)
    const output = await exported(source, 'inbox/project')
    const entries = unzipSync(output.zip)
    entries['manifest.json'] = Buffer.from(JSON.stringify({ ...output.manifest, directories: ['vault/inbox/project', 'vault/inbox/other'] }))
    await expect(readPortableBundle(zipSync(entries), sig())).rejects.toMatchObject({ code: 'invalid-bundle-manifest' })
  })

  it('checks credential-shaped necessary resources before reading them', async () => {
    await put(source, 'inbox/project/start.md', '<<< ./credentials.json\n')
    await put(source, 'inbox/project/credentials.json', '{"test":"not included"}')
    const reads = new Map<string, number>()
    await expect(exported(source, 'inbox/project', origin.db, reads)).rejects.toMatchObject({ code: 'protected-resource' })
    expect(reads.size).toBe(0)
  })

  it('uses the same collision and budget rules for file and directory entries', async () => {
    expect(() => createMarkdownBundleZip(new Map([['vault/project', Buffer.alloc(0)]]), sig(), ['vault/project'])).toThrow('path-collision')
    const written = await createMarkdownBundleZip(new Map([['manifest.json', Buffer.from('{}')]]), sig(), ['vault/project', 'vault/project/empty'])
    const read = await readNoteBundleArchive(written, sig())
    expect([...read.directories]).toEqual(['vault/project', 'vault/project/empty'])
    expect([...read.files.keys()]).toEqual(['manifest.json'])
  })
})
