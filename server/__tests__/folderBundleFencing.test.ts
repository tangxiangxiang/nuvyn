import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { buildFolderBundle } from '../../src/lib/markdownBundle'
import app, { __setMetadataDbForTesting } from '../index'
import { __resetLinkIndexForTesting } from '../linkIndex'
import { executeToolCall } from '../ai/tools'
import { recoverNoteImport } from '../noteImportTransaction'
import { isPendingNoteImportPath } from '../noteImportJournalRead'
import { CONTENT_DIR, setContentDir } from '../paths'
import { closeAuthTestContext, createAuthenticatedTestContext, authenticatedRequest, withAuthCookie } from './helpers/auth'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')

it.skipIf(process.platform === 'win32').each(['empty', 'snippet-only', 'image-only', 'note-with-empty-subtree'])(
  'fences a %s project after a killed writer and failed recovery', async fixture => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), 'nuvyn-empty-project-fence-'))
  const root = path.join(temp, 'vault')
  const priorRoot = CONTENT_DIR
  const dbPath = path.join(temp, 'nuvyn.db')
  const zipPath = path.join(temp, 'project.zip')
  const project = path.join(root, 'inbox/project')
  const nested = path.join(project, 'empty/nested')
  const parked = path.join(temp, 'parked')
  const sourceFolder = 'literature/project'
  const resources = fixture === 'snippet-only' ? [{ path: sourceFolder + '/example.java', kind: 'snippet' as const }]
    : fixture === 'image-only' ? [{ path: sourceFolder + '/image.png', kind: 'image' as const }] : []
  const documents = fixture === 'note-with-empty-subtree' ? [{ path: sourceFolder + '/overview.md', raw: '# Overview' }] : []
  const bundle = await buildFolderBundle({
    sourceFolder, directories: [sourceFolder, sourceFolder + '/empty', sourceFolder + '/empty/nested'],
    documents, resources, notePaths: documents.map(doc => doc.path.slice(0, -3)), excludedFiles: [],
  }, { notePaths: [], read: async request => ({
    content: request.kind === 'image' ? png : 'class Example {}',
    verify: async () => true,
  }), board: async () => { throw Error('unexpected Board') } },
  new AbortController().signal)
  await fs.mkdir(path.join(root, 'inbox'), { recursive: true })
  await fs.writeFile(zipPath, bundle.zip)
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/__tests__/fixtures/note-bundle-crash-child.ts'], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NUVYN_IMPORT_VAULT: root,
      NUVYN_IMPORT_DB: dbPath, NUVYN_IMPORT_ZIP: zipPath, NUVYN_IMPORT_CRASH_POINT: 'bundle-before-metadata' },
  })
  const exited = once(child, 'exit')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    await new Promise<void>((resolve, reject) => {
      let stdout = ''
      const timer = setTimeout(() => reject(Error('Missing durable checkpoint: ' + stderr)), 6000)
      timer.unref()
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk
        if (stdout.includes('READY:bundle-before-metadata')) { clearTimeout(timer); resolve() }
      })
      void exited.then(() => { clearTimeout(timer); reject(Error('Child exited before durable checkpoint: ' + stderr)) }, reject)
    })
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }

  const db = new Database(dbPath)
  const auth = createAuthenticatedTestContext({ db })
  setContentDir(root)
  __setMetadataDbForTesting(db)
  __resetLinkIndexForTesting()
  const call = (url: string, method: string, body?: unknown) => app.fetch(authenticatedRequest(auth, url, { method, body }))
  try {
    // Replace one actual owned empty directory after the kill; recovery cannot
    // prove this inode belongs to the transaction and must retain its journal.
    await fs.rename(nested, parked)
    await fs.mkdir(nested)
    await expect(recoverNoteImport(root, db)).rejects.toThrow('Bundle recovery directory changed')
    expect(db.prepare('SELECT id FROM note_import_journal').get()).toBeTruthy()
    const protectedResponse = await call('/api/folders', 'POST', { path: 'inbox/project/empty/nested/child' })
    expect(protectedResponse.status).toBe(409)
    expect(await protectedResponse.json()).toMatchObject({ code: 'NOTE_IMPORT_RECOVERY_REQUIRED' })
    expect((await call('/api/folders/inbox/project/empty', 'PATCH', { newPath: 'inbox/project/renamed' })).status).toBe(409)
    expect((await call('/api/folders/inbox/project?recursive=true', 'DELETE')).status).toBe(409)
    expect((await call('/api/posts', 'POST', { path: 'inbox/project/empty/new-note', title: 'Protected' })).status).toBe(409)
    expect((await call('/api/folders', 'POST', { path: 'inbox/project-other' })).status).toBe(201)
    expect((await call('/api/posts', 'POST', { path: 'inbox/other', title: 'Allowed' })).status).toBe(201)
    expect((await call('/api/posts/inbox/other', 'PATCH', { targetPath: 'inbox/project/empty/other' })).status).toBe(409)
    expect((await call('/api/recover/inbox/project/empty/new-note', 'PUT', { raw: 'Protected' })).status).toBe(409)
    expect((await call('/api/posts/inbox/project/empty/new-note', 'PUT', { raw: 'Protected', baseRaw: '' })).status).toBe(409)
    expect((await call('/api/metadata/documents/inbox/project/empty/new-note', 'PATCH', { title: 'Protected' })).status).toBe(409)
    const toolWrite = await executeToolCall('write_file', { path: 'inbox/project/empty/tool', content: 'Protected' },
      { db, signal: new AbortController().signal })
    expect(toolWrite.isError).toBe(true)
    expect(toolWrite.content).toContain('NOTE_IMPORT_RECOVERY_REQUIRED')
    for (const [route, name, value] of [
      ['preview', 'example.md', new Blob(['# ordinary'])], ['bundle-preview', 'project.zip', new Blob([bundle.zip])],
    ] as const) {
      const data = new FormData()
      data.set('manifest', JSON.stringify({ folder: 'inbox/project/empty', strategy: 'keep-both', names: [name] }))
      data.set('file', value, name)
      const request = new Request('http://127.0.0.1:3000/api/note-import/' + route, {
        method: 'POST', headers: { Origin: 'http://127.0.0.1:3000' }, body: data,
      })
      const preview = await app.fetch(withAuthCookie(auth, request))
      expect(preview.status).toBe(409)
      expect(await preview.json()).toMatchObject({ code: 'recovery-required' })
    }
    const batch = { action: 'move', destination: 'inbox/project/empty', entries: [{ path: 'inbox/other', kind: 'file' }] }
    expect((await call('/api/note-batch/preview', 'POST', batch)).status).toBe(409)
    const protectedBatch = await call('/api/note-batch/apply', 'POST', { request: batch, revision: 'stale' })
    expect(await protectedBatch.json()).toMatchObject({ code: 'NOTE_IMPORT_RECOVERY_REQUIRED' })
    const unaffected = { ...batch, destination: 'inbox/project-other' }
    const unaffectedPreview = await call('/api/note-batch/preview', 'POST', unaffected)
    expect(unaffectedPreview.status).toBe(200)
    const { revision } = await unaffectedPreview.json() as { revision: string }
    expect((await call('/api/note-batch/apply', 'POST', { request: unaffected, revision })).status).toBe(200)
    expect(await fs.readFile(path.join(root, 'inbox/project-other/other.md'), 'utf8')).toContain('Allowed')
    expect(JSON.stringify(await (await call('/api/tree', 'GET')).json())).not.toContain('"path":"inbox/project"')
    if (fixture === 'image-only') {
      const asset = await call('/api/markdown-resources?kind=image&path=inbox/project/image.png', 'GET')
      expect(asset.status).toBe(404)
    }
    if (fixture === 'snippet-only') {
      const asset = await call('/api/markdown-resources?kind=snippet&path=inbox/project/example.java', 'GET')
      expect(asset.status).toBe(404)
    }
    if (fixture === 'note-with-empty-subtree') {
      const visible = await call('/api/files/state', 'POST', { paths: ['inbox/project/overview'] })
      expect(await visible.json()).toEqual([{ path: 'inbox/project/overview', exists: false, mtime: 0, size: 0 }])
      expect((await call('/api/posts/inbox/project/overview', 'GET')).status).toBe(409)
    }
    expect(isPendingNoteImportPath(db, 'INBOX/PROJECT/EMPTY', true)).toBe(true)
    expect(isPendingNoteImportPath(db, 'inbox', true)).toBe(true)
    expect(isPendingNoteImportPath(db, 'inbox/project-other', true)).toBe(false)
    const pendingManifest = (db.prepare('SELECT manifest FROM note_import_journal').get() as { manifest: string }).manifest
    const updateJournal = db.prepare('UPDATE note_import_journal SET manifest = ? WHERE id = 1')
    try {
      for (const state of [undefined, 'creating'] as const) {
        const plan = JSON.parse(pendingManifest)
        for (const directory of plan.directories) {
          if (!directory.owned) continue
          directory.generation = null
          directory.creation = directory.path === 'inbox/project' ? state : undefined
        }
        for (const file of plan.files) {
          file.phase = 'planned'
          delete file.generation
        }
        updateJournal.run(JSON.stringify(plan))
        expect(isPendingNoteImportPath(db, 'inbox/project/empty/nested/new-note')).toBe(true)
        expect(isPendingNoteImportPath(db, 'inbox/project-other', true)).toBe(false)
      }
      updateJournal.run('{"version":999}')
      expect(isPendingNoteImportPath(db, 'inbox/project-other', true)).toBe(true)
    } finally { updateJournal.run(pendingManifest) }
    expect(await fs.readdir(nested)).toEqual([])
    await fs.rmdir(nested)
    await fs.rename(parked, nested)
    await recoverNoteImport(root, db)
    expect(db.prepare('SELECT id FROM note_import_journal').get()).toBeUndefined()
    expect((await call('/api/folders', 'POST', { path: 'inbox/project/empty/nested/child' })).status).toBe(201)
  } finally {
    __setMetadataDbForTesting(null)
    closeAuthTestContext(auth)
    db.close()
    setContentDir(priorRoot)
    __resetLinkIndexForTesting()
    await fs.rm(temp, { recursive: true, force: true })
  }
}, 10_000)
