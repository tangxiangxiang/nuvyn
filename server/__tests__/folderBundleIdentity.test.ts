import { promises as fs } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { unzipSync } from 'fflate'
import { createMarkdownBundleZip } from '../../src/lib/markdownBundleZip'
import { buildFolderBundle } from '../../src/lib/markdownBundle'
import { analyzeMarkdownDependencies } from '../../shared/markdown/markdownDependencies'
import { expandMarkdownResources } from '../../shared/markdown/markdownResources'
import { createNoteMarkdownParser } from '../../shared/markdown/noteMarkdownParser'
import app, { __setMetadataDbForTesting } from '../index'
import { applyMigrations } from '../db'
import { CONTENT_DIR, setContentDir } from '../paths'
import { __resetLinkIndexForTesting } from '../linkIndex'
import { run } from '../history/git'
import { setRepoRootForTesting, __resetRepoRootForTesting } from '../history/routes'
import {
  createDocumentMetadata, deleteDocumentMetadata, getDocumentMetadata,
  restoreDocumentMetadataMutation, snapshotDocumentMetadataMutation,
} from '../documentMetadata'
import {
  authenticatedRequest, closeAuthTestContext, createAuthenticatedTestContext,
} from './helpers/auth'
import { inspectFolderBundle } from '../folderBundleInventory'
import { readMarkdownResource } from '../markdownResources'
import { analyzeNoteBundleGraph } from '../noteBundleGraph'
import { readPortableBundle } from '../noteBundleManifest'
import { planNoteBundle } from '../noteBundlePlan'
import { executeNoteBundle } from '../noteImportTransaction'
import { listPostsFlat, listVaultNotePaths } from '../tree'
import { setDirectoryHidden, setDocumentHidden } from '../noteVisibility'

const signal = () => new AbortController().signal
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')
const project = 'inbox/project'
const dependency = project + '/bundle-dependencies-2/inbox/shared/common.md'
const dependencyPath = dependency.slice(0, -'.md'.length)
const common = [
  '## First', '', '![Used](./inside.png)', '',
  '## Second', '', '<!--@include: ./nested.md{1-3}-->', '',
  '## Not selected', '', '![Not used](./outside.png)', '',
].join('\n')
const nested = '## Nested\n\nNested selected content.\n\n![Unused nested](./outside.png)\n'

interface Vault { root: string; database: string; db: Database.Database }
let temp: string
let a: Vault
let b: Vault
let c: Vault

function open(dbFile: string) {
  const db = new Database(dbFile)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
  return db
}
async function fixture(name: string) {
  const root = path.join(temp, name)
  const database = path.join(temp, name + '.sqlite')
  await fs.mkdir(path.join(root, 'inbox'), { recursive: true })
  return { root, database, db: open(database) }
}
function absolute(vault: Vault, file: string) { return path.join(vault.root, file) }
async function put(vault: Vault, file: string, body: string | Buffer) {
  const target = absolute(vault, file)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, body)
}

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(tmpdir(), 'nuvyn-folder-identity-'))
  a = await fixture('source')
  b = await fixture('first')
  c = await fixture('second')
  await put(a, project + '/first.md', '# Root first\n\n<!--@include: ../shared/common.md{1-3}-->\n')
  await put(a, project + '/second.md', '# Root second\n\n<!--@include: ../shared/common.md{5-7}-->\n')
  await put(a, project + '/bundle-dependencies/ordinary.md', '# Ordinary Note in an ordinarily named folder\n')
  await put(a, 'inbox/shared/common.md', common)
  await put(a, 'inbox/shared/nested.md', nested)
  await put(a, 'inbox/shared/inside.png', png)
  await put(a, 'inbox/shared/outside.png', png)
})
afterEach(async () => {
  for (const v of [a, b, c]) if (v?.db.open) v.db.close()
  await fs.rm(temp, { recursive: true, force: true })
})

async function exported(vault: Vault, folder = project) {
  const { inventory } = await inspectFolderBundle(vault.root, vault.db, folder, signal())
  return buildFolderBundle(inventory, {
    notePaths: inventory.notePaths,
    async read({ kind, path, signal }) {
      const { content } = await readMarkdownResource(kind, path, signal, vault.root, async () => null, { exactBytes: true })
      return { content, verify: async () => true }
    },
    async board() { throw Error('Unexpected Board reference') },
  }, signal())
}

async function imported(vault: Vault, zip: Uint8Array) {
  const notes = await listVaultNotePaths(vault.root, signal())
  const plan = await planNoteBundle(vault.root, vault.db, 'inbox', 'keep-both', zip, 'identity-seed', notes, signal())
  return executeNoteBundle(vault.root, vault.db, plan, 'identity-receipt', 1, Date.now() + 30_000)
}

async function expanded(vault: Vault, relative: string) {
  const raw = await fs.readFile(absolute(vault, relative + '.md'), 'utf8')
  const resolver: Parameters<typeof analyzeMarkdownDependencies>[2] = {
    async read({ kind, path }) {
      const resource = await readMarkdownResource(kind, path, signal(), vault.root, async () => null)
      if (typeof resource.content !== 'string') throw Error('Unexpected binary')
      return { ...resource, content: resource.content }
    },
  }
  const graph = await analyzeMarkdownDependencies(raw, relative, resolver, signal(), { portable: true })
  const reader = await expandMarkdownResources(raw, {
    md: createNoteMarkdownParser(), sourcePath: relative, resourceResolver: resolver, signal: signal(),
  })
  return { ...graph, markdown: reader.markdown }
}

describe('Folder Bundle effective-range dependency identity', () => {
  it('round-trips external ranged and nested Includes through three Vaults and a database reopen', async () => {
    const first = await exported(a)
    expect(first.manifest.documents).toHaveLength(3)
    expect(first.manifest.resources.some(item => item.bundlePath.endsWith('/outside.png'))).toBe(false)
    await imported(b, first.zip)
    const dependencyText = await fs.readFile(absolute(b, dependency), 'utf8')
    expect(dependencyText).toContain('![Not used](./outside.png)')
    await expect(fs.access(absolute(b, path.posix.dirname(dependency) + '/outside.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    b.db.close()
    b.db = open(b.database)

    const second = await exported(b)
    const validated = await readPortableBundle(second.zip, signal())
    expect(validated.roots.map(item => item.path)).toEqual([
      'vault/' + project + '/bundle-dependencies/ordinary.md', 'vault/' + project + '/first.md', 'vault/' + project + '/second.md',
    ])
    expect(validated.resources.get('vault/' + dependency)?.kinds).toEqual(new Set(['include']))
    expect(second.manifest.resources.some(item => item.bundlePath.endsWith('/outside.png'))).toBe(false)
    await imported(c, second.zip)
    const third = await exported(c)
    expect(third.manifest.documents).toEqual(second.manifest.documents)
    expect(third.manifest.resources.map(({ sha256, ...rest }) => rest))
      .toEqual(second.manifest.resources.map(({ sha256, ...rest }) => rest))
    expect(await fs.readFile(absolute(c, dependency), 'utf8')).toBe(dependencyText)
    const expandedA = await expanded(a, project + '/second')
    const expandedC = await expanded(c, project + '/second')
    expect(expandedA.resourceIssues).toEqual([])
    expect(expandedC.resourceIssues).toEqual([])
    expect(expandedA.portableReferences?.filter(item => item.kind === 'include')).toHaveLength(2)
    expect(expandedC.portableReferences?.filter(item => item.kind === 'include')).toHaveLength(2)
    expect(expandedC.markdown).toBe(expandedA.markdown)
    expect(expandedC.markdown).toContain('Nested selected content.')
    expect(expandedC.markdown).not.toContain('Unused nested')
    expect(await fs.readFile(absolute(c, path.posix.dirname(dependency) + '/inside.png'))).toEqual(png)
  })

  it('includes hidden content and its resources without exporting instance-local visibility', async () => {
    const first = project + '/first'
    const original = createDocumentMetadata(a.db, { path: first, title: 'First' })
    setDocumentHidden(a.db, original.id, true)
    await setDirectoryHidden(a.db, absolute(a, project + '/bundle-dependencies'), true)
    const before = await listPostsFlat(a.root, a.db, true)
    expect(before.filter(post => post.hidden).map(post => post.path)).toEqual([
      project + '/bundle-dependencies/ordinary', first,
    ])
    const bundle = await exported(a)
    expect(bundle.manifest.documents.map(item => item.path)).toEqual(expect.arrayContaining([
      'vault/' + first + '.md', 'vault/' + project + '/bundle-dependencies/ordinary.md',
    ]))
    expect(bundle.manifest.resources.find(item => item.bundlePath.endsWith('/inside.png'))).toBeTruthy()
    expect(JSON.stringify(bundle.manifest)).not.toContain('"hidden"')
    await imported(b, bundle.zip)
    const after = await listPostsFlat(b.root, b.db, true)
    expect(after.filter(post => post.hidden)).toEqual([])
    expect(after.map(post => post.path)).toEqual(expect.arrayContaining([first, project + '/bundle-dependencies/ordinary']))
    expect((await expanded(b, first)).resourceIssues).toEqual([])
  })

  it('validates a newly selected missing dependency instead of reusing old range coverage', async () => {
    await imported(b, (await exported(a)).zip)
    const rootText = await fs.readFile(absolute(b, project + '/first.md'), 'utf8')
    expect(rootText).toContain('{1-3}')
    await put(b, project + '/first.md', rootText.replace('{1-3}', '{9-11}'))
    await expect(exported(b)).rejects.toMatchObject({ code: 'resource-unavailable' })
    await put(b, path.posix.dirname(dependency) + '/outside.png', png)
    const manifest = (await exported(b)).manifest
    expect(manifest.resources.some(item => item.bundlePath.endsWith('/outside.png'))).toBe(true)
    expect(manifest.documents.some(item => item.path === 'vault/' + dependency)).toBe(false)
  })

  it('promotes edited and orphaned Include files to ordinary strict project members', async () => {
    await imported(b, (await exported(a)).zip)
    const saved = await fs.readFile(absolute(b, dependency), 'utf8')
    await put(b, dependency, saved + '\nUser-authored independent note.\n')
    await expect(exported(b)).rejects.toMatchObject({ code: 'resource-unavailable' })
    await put(b, dependency, saved)
    await put(b, project + '/first.md', '# No longer references the shared note\n')
    await put(b, project + '/second.md', '# No longer references the shared note\n')
    await expect(exported(b)).rejects.toMatchObject({ code: 'resource-unavailable' })
    await put(b, path.posix.dirname(dependency) + '/outside.png', png)
    const manifest = (await exported(b)).manifest
    expect(manifest.documents.some(item => item.path === 'vault/' + dependency)).toBe(true)
    expect(manifest.resources.find(item => item.bundlePath === 'vault/' + dependency)?.kinds).toContain('document')
  })

  it('does not copy provenance to a new Note with the same bytes, even after deletion and a stable-ID recovery', async () => {
    await imported(b, (await exported(a)).zip)
    const saved = await fs.readFile(absolute(b, dependency), 'utf8')
    const copy = path.posix.join(path.posix.dirname(dependency), 'copy.md')
    const original = getDocumentMetadata(b.db, dependencyPath)!
    await put(b, copy, saved)
    const copied = createDocumentMetadata(b.db, { path: copy.slice(0, -3), title: original.title })
    expect(copied.id).not.toBe(original.id)
    await expect(exported(b)).rejects.toMatchObject({ code: 'resource-unavailable' })
    await fs.unlink(absolute(b, copy))
    expect(deleteDocumentMetadata(b.db, copied.path)).toBe(true)
    const snap = snapshotDocumentMetadataMutation(b.db, [dependencyPath, project + '/first'])
    expect(deleteDocumentMetadata(b.db, dependencyPath)).toBe(true)
    // Crash/transaction rollback restores the exact original stable
    // record and origin, not a look-alike opened with the same filename.
    restoreDocumentMetadataMutation(b.db, snap)
    expect(getDocumentMetadata(b.db, dependencyPath)?.id).toBe(original.id)
    await expect(exported(b)).resolves.toBeTruthy()
    expect(deleteDocumentMetadata(b.db, dependencyPath)).toBe(true)
    createDocumentMetadata(b.db, { ...original, path: dependencyPath })
    await expect(exported(b)).rejects.toMatchObject({ code: 'resource-unavailable' })
  })

  it('preserves provenance through real folder moves and History restore, but not a lone move-out', async () => {
    await imported(b, (await exported(a)).zip)
    await fs.mkdir(absolute(b, 'archive'))
    const original = getDocumentMetadata(b.db, dependencyPath)!
    setDocumentHidden(b.db, original.id, true)
    expect(await fs.readFile(absolute(b, dependency), 'utf8')).toContain('@/inbox/project/')
    const originalRoot = CONTENT_DIR
    const auth = createAuthenticatedTestContext({ db: b.db })
    __setMetadataDbForTesting(b.db)
    setContentDir(b.root)
    setRepoRootForTesting(b.root)
    __resetLinkIndexForTesting()
    const origin = 'http://127.0.0.1:3000'
    async function request(url: string, method: string, body?: unknown) {
      const response = await app.fetch(authenticatedRequest(auth, url, { method, body, origin }))
      expect(response.ok, await response.clone().text()).toBe(true)
      return response
    }
    try {
      const renamed = 'inbox/renamed-project'
      await request('/api/folders/' + project, 'PATCH', { newPath: renamed, updateReferences: true })
      const moved = 'archive/renamed-project'
      const { revision, blockedReferences } = await (await request('/api/folders/move-preview', 'POST', {
        source: renamed, destination: moved,
      })).json()
      expect(blockedReferences).toEqual([])
      await request('/api/folders/' + renamed, 'PATCH', {
        newPath: moved, operation: 'move', revision, updateReferences: true,
      })
      const movedDependency = moved + dependency.slice(project.length)
      expect(await fs.readFile(absolute(b, movedDependency), 'utf8')).toContain('@/' + moved + '/')
      expect(getDocumentMetadata(b.db, movedDependency.slice(0, -3))?.id).toBe(original.id)
      const manifest = (await exported(b, moved)).manifest
      expect(manifest.documents.some(item => item.path === 'vault/' + movedDependency)).toBe(false)
      expect(manifest.resources.find(item => item.bundlePath === 'vault/' + movedDependency)?.kinds).toEqual(['include'])
      await expect(exported(b, path.posix.dirname(movedDependency))).rejects.toMatchObject({ code: 'resource-unavailable' })
      // Drive a real Git History restore on the same stable document row.
      await run(b.root, ['init', '-q'])
      await run(b.root, ['config', 'user.name', 'Local Bundle Test'])
      await run(b.root, ['config', 'user.email', 'bundle-test@example.invalid'])
      await run(b.root, ['add', '--', movedDependency])
      await run(b.root, ['commit', '-m', 'Store original Include'])
      const previous = await fs.readFile(absolute(b, movedDependency), 'utf8')
      await put(b, movedDependency, previous + '\nEdited Note content.\n')
      await expect(exported(b, moved)).rejects.toMatchObject({ code: 'resource-unavailable' })
      await request('/api/history/restore', 'POST', { path: movedDependency, ref: 'HEAD' })
      expect(await fs.readFile(absolute(b, movedDependency), 'utf8')).toBe(previous)
      expect(getDocumentMetadata(b.db, movedDependency.slice(0, -3))?.id).toBe(original.id)
      expect((await listPostsFlat(b.root, b.db, true)).find(post => post.path === movedDependency.slice(0, -3))?.hidden).toBe(true)
      await expect(exported(b, moved)).resolves.toBeTruthy()
      await fs.mkdir(absolute(b, 'inbox/new-owner'))
      await request('/api/posts/' + movedDependency.slice(0, -3), 'PATCH', {
        targetPath: 'inbox/new-owner/common', updateReferences: true,
      })
      expect(getDocumentMetadata(b.db, 'inbox/new-owner/common')?.id).toBe(original.id)
      expect((await listPostsFlat(b.root, b.db, true)).find(post => post.path === 'inbox/new-owner/common')?.hidden).toBe(true)
      await expect(exported(b, 'inbox/new-owner')).rejects.toMatchObject({ code: 'resource-unavailable' })
    } finally {
      __resetLinkIndexForTesting()
      __resetRepoRootForTesting()
      setContentDir(originalRoot)
      __setMetadataDbForTesting(null)
      closeAuthTestContext(auth)
    }
  })

  it('refuses a claimed internal Include-only member that has no actual root edge', async () => {
    const output = await exported(a)
    const ordinary = 'vault/' + project + '/bundle-dependencies/ordinary.md'
    const files = unzipSync(output.zip)
    const manifest = {
      ...output.manifest,
      documents: output.manifest.documents.filter(item => item.path !== ordinary),
      resources: output.manifest.resources.map(item => item.bundlePath === ordinary ? { ...item, kinds: ['include'] } : item),
    }
    files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
    const zip = await createMarkdownBundleZip(new Map(Object.entries(files).filter(([name]) => !name.endsWith('/'))),
      signal(), manifest.directories)
    const next = await readPortableBundle(zip, signal())
    await expect(analyzeNoteBundleGraph(next, signal())).rejects.toMatchObject({ code: 'unreferenced-bundle-resource' })
  })

  it('upgrades v64 without invalidating existing metadata recovery snapshots', () => {
    const legacy = new Database(':memory:')
    try {
      legacy.pragma('foreign_keys = ON')
      applyMigrations(legacy, 64)
      const document = createDocumentMetadata(legacy, { path: 'inbox/legacy', title: 'Legacy' })
      const before = snapshotDocumentMetadataMutation(legacy, [document.path])
      expect(before.documents[0]).not.toHaveProperty('note_bundle_origin')
      applyMigrations(legacy, 65)
      expect(legacy.prepare('SELECT version FROM schema_version').pluck().get()).toBe(65)
      expect(snapshotDocumentMetadataMutation(legacy, [document.path])).toEqual(before)
      restoreDocumentMetadataMutation(legacy, before)
      expect(getDocumentMetadata(legacy, document.path)?.id).toBe(document.id)
      expect(legacy.prepare('SELECT note_bundle_origin FROM documents WHERE id = ?').pluck().get(document.id)).toBeNull()
    } finally { legacy.close() }
  })
})
