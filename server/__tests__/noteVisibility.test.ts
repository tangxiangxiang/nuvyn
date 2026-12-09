import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PostSummary, TreeNode } from '../../shared/noteApiProtocol.js'
import { getHiddenNotePaths } from '../../shared/noteVisibility.js'
import { scopeRootsFor } from '../../shared/scopeProtocol.js'
import app, { __setMetadataDbForTesting } from '../index.js'
import { __setDirectoryMoveStrategyOverrideForTesting } from '../documentFileLifecycle.js'
import { __setDbForTesting, applyMigrations } from '../db.js'
import { getDocumentMetadata } from '../documentMetadata.js'
import { inspectFolderBundle } from '../folderBundleInventory.js'
import { __resetLinkIndexForTesting } from '../linkIndex.js'
import { CONTENT_DIR, setContentDir } from '../paths.js'
import { planNoteBatch } from '../noteBatchPlan.js'
import { setDirectoryHidden } from '../noteVisibility.js'
import { authenticatedRequest, closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth.js'

const originalRoot = CONTENT_DIR
const fixtureNote = 'inbox/assets/private'
const notes = ['inbox/assets/public', fixtureNote, 'inbox/reference']
let sandbox: string
let db: Database.Database
let auth: ReturnType<typeof createAuthenticatedTestContext>

function open() {
  const connection = new Database(path.join(sandbox, 'state.sqlite'))
  applyMigrations(connection)
  __setDbForTesting(connection)
  __setMetadataDbForTesting(connection)
  return connection
}

beforeEach(async () => {
  sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-hidden-'))
  setContentDir(path.join(sandbox, 'vault'))
  db = open()
  auth = createAuthenticatedTestContext()
  for (const root of scopeRootsFor('note')) await fs.mkdir(path.join(CONTENT_DIR, root), { recursive: true })
  await fs.mkdir(path.join(CONTENT_DIR, 'inbox/assets'))
  for (const note of notes) {
    await fs.writeFile(path.join(CONTENT_DIR, note + '.md'), note === 'inbox/reference'
      ? '# Reference\n\n[[assets/private]]\n\n[Relative](./assets/private.md)'
      : '# Sample\n')
  }
})
afterEach(async () => {
  __setMetadataDbForTesting(null)
  __setDbForTesting(null)
  __setDirectoryMoveStrategyOverrideForTesting(null)
  closeAuthTestContext(auth)
  db.close()
  setContentDir(originalRoot)
  __resetLinkIndexForTesting()
  await fs.rm(sandbox, { recursive: true, force: true })
})
const call = (url: string, method = 'GET', body?: unknown) =>
  app.fetch(authenticatedRequest(auth, url, { method, ...(body === undefined ? {} : { body }) }))
const change = (path: string, kind: TreeNode['kind'], hidden = true) =>
  call('/api/tree/visibility', 'PUT', { path, kind, hidden })
async function hiddenPaths() {
  const tree = await (await call('/api/tree')).json() as TreeNode[]
  const posts = await (await call('/api/posts')).json() as PostSummary[]
  expect([...getHiddenNotePaths(tree)].sort()).toEqual(posts.filter(p => p.hidden).map(p => p.path).sort())
  expect(posts.some(p => p.path === 'inbox/reference')).toBe(true)
  return [...getHiddenNotePaths(tree)].sort()
}

describe('Note visibility', () => {
  it('keeps roots visible despite stale data and rejects attempts to hide them', async () => {
    expect(await hiddenPaths()).toEqual([])
    for (const root of scopeRootsFor('note')) {
      expect((await change(root, 'folder')).status).toBe(403)
      await setDirectoryHidden(db, path.join(CONTENT_DIR, root), true)
    }
    const tree = await (await call('/api/tree')).json() as { children: TreeNode[] }[]
    expect(tree[0]!.children.filter(node => !node.hidden).map(node => node.path))
      .toEqual(['archive', 'inbox', 'literature'])
    expect(await hiddenPaths()).toEqual([])
    expect((await change('inbox/../archive', 'folder')).status).toBe(422)
    expect((await change('inbox/missing', 'file')).status).toBe(404)
  })

  it('persists direct and inherited hiding across database reopen without excluding references or exports', async () => {
    const raw = await fs.readFile(path.join(CONTENT_DIR, fixtureNote + '.md'), 'utf8')
    expect((await change(fixtureNote, 'file')).status).toBe(200)
    expect(await hiddenPaths()).toEqual([fixtureNote])
    expect((await change('inbox/assets', 'folder')).status).toBe(200)
    expect(await hiddenPaths()).toEqual([fixtureNote, 'inbox/assets/public'])
    const doc = await (await call('/api/posts/' + fixtureNote)).json() as { raw: string }
    expect(doc.raw).toBe(raw)
    for (const action of ['delete', 'archive'] as const) {
      const plan = await planNoteBatch(CONTENT_DIR, { action, entries: [{ kind: 'folder', path: 'inbox/assets' }] })
      expect(plan.markdownPaths).toEqual(expect.arrayContaining([fixtureNote, 'inbox/assets/public']))
    }
    const { inventory } = await inspectFolderBundle(CONTENT_DIR, db, 'inbox/assets', new AbortController().signal)
    expect(inventory.notePaths).toEqual(expect.arrayContaining([fixtureNote, 'inbox/assets/public']))
    db.close()
    // New SQLite connection without rewriting Markdown.
    db = open()
    expect(await hiddenPaths()).toEqual([fixtureNote, 'inbox/assets/public'])
    expect((await change('inbox/assets', 'folder', false)).status).toBe(200)
    expect(await hiddenPaths()).toEqual([fixtureNote])
    expect((await change(fixtureNote, 'file', false)).status).toBe(200)
    expect(await hiddenPaths()).toEqual([])
  })

  it('preserves file identity on rename and does not transfer visibility to a new file or folder at the old path', async () => {
    expect((await change(fixtureNote, 'file')).status).toBe(200)
    const renamed = 'inbox/assets/renamed'
    const id = getDocumentMetadata(db, fixtureNote)?.id
    expect(id).toBeTruthy()
    const rename = await call('/api/posts/' + fixtureNote, 'PATCH', { name: 'renamed' })
    expect(rename.status, await rename.text()).toBe(200)
    expect(getDocumentMetadata(db, renamed)?.id).toBe(id)
    expect(await hiddenPaths()).toEqual([renamed])
    expect((await call('/api/posts/' + renamed, 'DELETE')).status).toBe(200)
    expect((await call('/api/posts', 'POST', { path: renamed, title: 'New' })).status).toBe(201)
    expect(await hiddenPaths()).toEqual([])
    expect((await change('inbox/assets', 'folder')).status).toBe(200)
    expect((await call('/api/folders/inbox/assets?recursive=true', 'DELETE')).status).toBe(200)
    expect((await call('/api/folders', 'POST', { path: 'inbox/assets' })).status).toBe(201)
    expect((await call('/api/posts', 'POST', { path: fixtureNote })).status).toBe(201)
    expect(await hiddenPaths()).toEqual([])
  })

  it.each(['atomic-rename', 'replayable-move'] as const)('preserves direct directory preferences with %s, but recomputes ancestry', async strategy => {
    __setDirectoryMoveStrategyOverrideForTesting(strategy)
    await fs.mkdir(path.join(CONTENT_DIR, 'inbox/assets/inner'))
    await fs.writeFile(path.join(CONTENT_DIR, 'inbox/assets/inner/nested.md'), '# Nested')
    expect((await change('inbox/assets/inner', 'folder')).status).toBe(200)
    expect((await change('inbox/assets', 'folder')).status).toBe(200)
    expect((await change(fixtureNote, 'file')).status).toBe(200)
    const response = await call('/api/folders/inbox/assets', 'PATCH', { newPath: 'inbox/renamed-assets' })
    expect(response.status, await response.text()).toBe(200)
    expect(await hiddenPaths()).toEqual(['inbox/renamed-assets/inner/nested', 'inbox/renamed-assets/private', 'inbox/renamed-assets/public'])
    expect((await change('inbox/renamed-assets', 'folder', false)).status).toBe(200)
    expect(await hiddenPaths()).toEqual(['inbox/renamed-assets/inner/nested', 'inbox/renamed-assets/private'])
  })
})
