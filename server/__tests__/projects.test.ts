import { zipSync, strToU8 } from 'fflate'
import { hasLinkedVaultAttachmentInPrefix, projectAttachmentReferences } from '../attachments/vaultAttachmentIdentity.js'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import app from '../index.js'
import { applyMigrations } from '../db.js'
import { LATEST_SCHEMA_VERSION } from '../databaseSchema.js'
import { createLedgerService } from '../ledger/service.js'
import { parseAccountCreateRequest, parseTransactionCreateRequest } from '../ledger/validation.js'
import type { LedgerAccountDto, LedgerTransactionDto } from '../../shared/ledgerProtocol.js'
import { checkDatabase } from '../migration/database.js'
import { CONTENT_DIR, setContentDir } from '../paths.js'
import { deleteDocumentMetadata, moveDocumentMetadataReplacingDestination, saveDocumentMetadata } from '../documentMetadata.js'
import { createAuthenticatedTestContext, closeAuthTestContext, jsonRequest,
  unlockDiaryAccessForTesting, withDiaryCapability, withAuthCookie, type AuthenticatedTestContext } from './helpers/auth.js'

const originalRoot = CONTENT_DIR
let db: Database.Database
let boardReads = 0
let auth: AuthenticatedTestContext
let vault: string
let id: string
let project: string
function call(method: string, route: string, body?: unknown, capability?: string) {
  const request = jsonRequest(route, { method, body, origin: auth.runtime.config.publicOrigin })
  return app.fetch(capability ? withDiaryCapability(auth, request, capability) : withAuthCookie(auth, request))
}
const ref = (kind: string, target: string) => project + '/references/' + kind + '/' + target
async function editProject(url: string, changes: object) {
  const expected = (await (await call('GET', url)).json()).project
  return call('PATCH', url, { ...changes, expected })
}
const references = async () => (await (await call('GET', project)).json()).references

beforeEach(async () => {
  vault = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-project-tests-'))
  await mkdir(path.join(vault, 'inbox'))
  await mkdir(path.join(vault, 'archive'))
  db = new Database(':memory:', { verbose: sql => {
    if (typeof sql === 'string' && /^\s*SELECT\b[\s\S]*\bFROM\s+boards\b/i.test(sql)) boardReads++
  } })
  auth = createAuthenticatedTestContext({ db })
  setContentDir(vault)
  const created = await call('POST', '/api/projects', { name: 'Trip', description: 'Planning notes' })
  expect(created.status).toBe(201)
  id = (await created.json()).project.id
  project = '/api/projects/' + id
})
afterEach(async () => {
  setContentDir(originalRoot)
  closeAuthTestContext(auth)
  db.close()
  await rm(vault, { recursive: true, force: true })
})

describe('Minimal Projects', () => {
  it('browses project candidates without content, omits linked/deleted records and paginates', async () => {
    const boards = Array.from({ length: 24 }, (_, i) => ({ id: randomUUID(), title: 'Board ' + i }))
    const insert = db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,?)')
    boards.forEach((row, index) => insert.run(row.id, row.title, index + 1))
    expect((await call('PUT', ref('board', boards[0]!.id))).status).toBe(204)
    db.prepare('UPDATE boards SET deleted_at=1 WHERE id=?').run(boards[1]!.id)
    const read = async (query: string, capability?: string) => {
      const response = await call('GET', project + '/candidates?' + query, undefined, capability)
      expect(response.status, await response.clone().text()).toBe(200)
      return response.json()
    }
    const first = await read('kind=board')
    expect(first.results).toHaveLength(20)
    expect(first.results[0].id).toBe(boards.at(-1)!.id)
    const next = await read('kind=board&cursor=' + first.cursor)
    expect(new Set([...first.results, ...next.results].map(row => row.id)).size).toBe(22)
    expect(next.cursor).toBeNull()
    expect([...first.results, ...next.results].some(row => row.id === boards[0]!.id || row.id === boards[1]!.id)).toBe(false)
    expect(first.results[0]).not.toHaveProperty('thumbnailAssetId')
    const note = randomUUID()
    const stale = randomUUID()
    await mkdir(path.join(vault, 'inbox/design'))
    await writeFile(path.join(vault, 'inbox/design/alpha.md'), '# Private body not for picker')
    saveDocumentMetadata(db, { id: note, title: 'Architecture', path: 'inbox/design/alpha' })
    saveDocumentMetadata(db, { id: stale, title: 'Missing file', path: 'inbox/design/stale' })
    const result = await read('kind=note&directory=inbox%2Fdesign')
    expect(result.results).toEqual([{ kind: 'note', id: note, title: 'Architecture', directory: 'inbox/design', updatedAt: expect.any(Number) }])
    expect(result.directories).toContain('inbox/design')
    expect(JSON.stringify(result)).not.toContain('Private body')
    expect((await read('kind=note&q=arch')).results[0].id).toBe(note)
  })

  it('returns only the first three pinned projects and counts only live public targets', async () => {
    db.prepare('UPDATE projects SET pinned=1, updated_at=10 WHERE id=?').run(id)
    const insert = db.prepare('INSERT INTO projects (id,name,description,pinned,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    const extra = Array.from({ length: 4 }, () => randomUUID())
    extra.forEach((key, index) => insert.run(key, 'Other ' + index, '', Number(index !== 0), 1, index))
    const board = randomUUID()
    const note = randomUUID()
    db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Public board')
    await writeFile(path.join(vault, 'inbox/linked.md'), '# Note')
    saveDocumentMetadata(db, { id: note, path: 'inbox/linked', title: 'Public note' })
    for (let i = 0; i < 2; i++) {
      expect((await call('PUT', ref('note', note))).status).toBe(204)
      expect((await call('PUT', ref('board', board))).status).toBe(204)
    }
    const summary = async () => (await (await call('GET', '/api/projects/home')).json()).projects
    expect(await summary()).toEqual([
      { id, name: 'Trip', description: 'Planning notes', pinned: true, status: 'active', counts: { note: 1, board: 1, ledger: 0, attachments: 0 } },
      { id: extra[3], name: 'Other 3', description: '', pinned: true, status: 'active', counts: { note: 0, board: 0, ledger: 0, attachments: 0 } },
      { id: extra[2], name: 'Other 2', description: '', pinned: true, status: 'active', counts: { note: 0, board: 0, ledger: 0, attachments: 0 } },
    ])
    const full = (await (await call('GET', '/api/projects/home?scope=all')).json()).projects
    expect(full.map((row: { id: string }) => row.id)).toEqual([id, extra[3], extra[2], extra[1], extra[0]])
    expect(full[0].counts).toEqual((await summary())[0].counts)
    await rm(path.join(vault, 'inbox/linked.md'))
    db.prepare('UPDATE boards SET deleted_at=2 WHERE id=?').run(board)
    expect((await summary())[0].counts).toEqual({ note: 0, board: 0, ledger: 0, attachments: 0 })
    expect(db.prepare('SELECT count(*) FROM projects WHERE pinned=1').pluck().get()).toBe(4)
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(2)
  })

  it('keeps concurrent profile and pin changes independent and rejects stale edits', async () => {
    const original = (await (await call('GET', project)).json()).project
    const edited = { name: 'Trip 2', description: 'Updated', status: 'completed' }
    expect((await call('PATCH', project, { ...edited, expected: original })).status).toBe(200)
    const pin = await call('PATCH', project, { pinned: true })
    expect((await pin.json()).project).toEqual({ id, ...edited, pinned: true })
    for (const stale of [{ ...original, pinned: true }, { name: 'Lost update', expected: original }]) {
      const response = await call('PATCH', project, stale)
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ code: 'project-changed' })
    }
    const next = await call('PATCH', project, { name: 'New', expected: edited })
    expect((await next.json()).project).toEqual({ ...edited, name: 'New', id, pinned: true })
    expect((await call('PATCH', project, {})).status).toBe(400)
  })

  it('validates the four project statuses and excludes ended projects before applying the Home limit', async () => {
    const board = randomUUID()
    db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Board')
    expect((await call('PUT', ref('board', board))).status).toBe(204)
    const source = db.prepare('SELECT * FROM boards WHERE id=?').get(board)
    const originalRefs = db.prepare('SELECT * FROM project_references WHERE project_id=?').all(id)
    const active = await call('PATCH', project, { name: 'Trip', pinned: true })
    expect((await active.json()).project.status).toBe('active')
    const list = async () => (await (await call('GET', '/api/projects/home')).json()).projects
    expect((await list()).map((row: { id: string }) => row.id)).toEqual([id])
    for (const status of ['completed', 'failed', 'closed']) {
      const changed = await editProject(project, { name: 'Trip', pinned: true, status })
      expect(changed.status).toBe(200)
      expect((await changed.json()).project).toMatchObject({ id, status, pinned: true })
      expect(await list()).toEqual([])
      const all = (await (await call('GET', '/api/projects/home?scope=all')).json()).projects
      expect(all[0]).toMatchObject({ id, status, counts: { board: 1 } })
      expect((await (await call('GET', project)).json()).project.status).toBe(status)
      // A legacy-style update without a status payload must not reopen a project.
      expect((await (await call('PATCH', project, { name: 'Trip', pinned: true })).json()).project.status).toBe(status)
      expect(db.prepare('SELECT * FROM project_references WHERE project_id=?').all(id)).toEqual(originalRefs)
      expect(db.prepare('SELECT * FROM boards WHERE id=?').get(board)).toEqual(source)
    }
    for (const status of ['paused', '', null, 1]) {
      expect((await call('POST', '/api/projects', { name: 'Invalid', status })).status).toBe(400)
      expect((await call('PATCH', project, { name: 'Trip', pinned: true, status })).status).toBe(400)
    }
    expect((await (await call('GET', project)).json()).project.status).toBe('closed')
    for (const status of ['completed', 'failed', 'closed']) {
      expect((await call('POST', '/api/projects', { name: status, pinned: true, status })).status).toBe(201)
    }
    const reopened = await editProject(project, { name: 'Trip', pinned: true, status: 'active' })
    expect((await reopened.json()).project.status).toBe('active')
    const second = await call('POST', '/api/projects', { name: 'Another active', pinned: true })
    const secondId = (await second.json()).project.id
    expect((await list()).map((row: { id: string }) => row.id).sort()).toEqual([id, secondId].sort())
    expect(db.prepare('SELECT * FROM project_references WHERE project_id=?').all(id)).toEqual(originalRefs)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  })

  it('enforces a shared three-active-pin limit on create, patch and reopening without evicting projects', async () => {
    const pin = async (key: string, name: string, status = 'active', pinned = true) =>
      editProject('/api/projects/' + key, { name, status, pinned })
    const create = async (name: string, pinned = true, status = 'active') =>
      call('POST', '/api/projects', { name, pinned, status })
    expect((await pin(id, 'Trip')).status).toBe(200)
    const second = (await (await create('Second')).json()).project.id
    // Two requests compete for the last slot. Exactly one may succeed.
    const competing = await Promise.all([create('Third A'), create('Third B')])
    expect(competing.map(response => response.status).sort()).toEqual([201, 409])
    const third = (await competing.find(response => response.status === 201)!.json()).project.id
    expect(await competing.find(response => response.status === 409)!.json()).toEqual({ code: 'project-pin-limit' })
    const ordinary = (await (await create('Fourth', false)).json()).project.id
    const ended = (await (await create('Paused', true, 'closed')).json()).project.id
    const snapshot = () => db.prepare('SELECT * FROM projects ORDER BY id').all()
    const before = snapshot()
    for (const response of [
      await create('Over limit'),
      await pin(ordinary, 'Fourth'),
      await pin(ended, 'Paused'),
    ]) {
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ code: 'project-pin-limit' })
    }
    expect(snapshot()).toEqual(before)
    expect((await pin(id, 'Trip renamed')).status).toBe(200)
    expect((await pin(second, 'Second', 'completed')).status).toBe(200)
    expect((await pin(ended, 'Paused')).status).toBe(200)
    const home = (await (await call('GET', '/api/projects/home')).json()).projects
    expect(home.map((row: { id: string }) => row.id).sort()).toEqual([id, third, ended].sort())
    expect((await (await call('GET', '/api/projects/' + second)).json()).project).toMatchObject({ pinned: true, status: 'completed' })
    expect((await pin(second, 'Second', 'active', false)).status).toBe(200)
    expect(db.prepare("SELECT count(*) FROM projects WHERE status='active' AND pinned=1").pluck().get()).toBe(3)
    expect((await call('DELETE', '/api/projects/' + third)).status).toBe(204)
    expect((await pin(ordinary, 'Fourth')).status).toBe(200)
  })

  it('normalizes v91 excess active pins without changing visible Home order or resource identity', () => {
    const old = new Database(':memory:')
    try {
      old.pragma('foreign_keys = ON')
      applyMigrations(old, 91)
      expect(checkDatabase(old, 91)).toBe(91)
      const ids = Array.from({ length: 7 }, () => randomUUID())
      const insert = old.prepare('INSERT INTO projects (id,name,description,pinned,created_at,updated_at,status) VALUES (?,?,?,?,?,?,?)')
      ids.forEach((key, index) => insert.run(key, 'Project ' + index, 'Original', index === 5 ? 0 : 1, 1, index, index === 6 ? 'closed' : 'active'))
      const board = randomUUID()
      old.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Board')
      old.prepare('INSERT INTO project_references VALUES (?,?,?,?)').run(ids[0], 'board', board, 1)
      const visible = old.prepare("SELECT id FROM projects WHERE status='active' AND pinned=1 ORDER BY updated_at DESC,id LIMIT 3").all()
      const before = old.prepare('SELECT * FROM projects ORDER BY id').all() as Array<{ id: string; pinned: number }>
      const refs = old.prepare('SELECT * FROM project_references').all()
      applyMigrations(old)
      applyMigrations(old)
      expect(checkDatabase(old)).toBe(LATEST_SCHEMA_VERSION)
      expect(old.prepare("SELECT id FROM projects WHERE status='active' AND pinned=1 ORDER BY updated_at DESC,id").all()).toEqual(visible)
      expect(old.prepare('SELECT * FROM projects ORDER BY id').all()).toEqual(before.map(row =>
        ids.slice(0, 2).includes(row.id) ? { ...row, pinned: 0 } : row))
      expect(old.prepare('SELECT * FROM project_references').all()).toEqual(refs)
    } finally { old.close() }
  })

  it('upgrades v90 projects to active without deleting references or changing pinned and timestamp identity', () => {
    const old = new Database(':memory:')
    try {
      old.pragma('foreign_keys = ON')
      applyMigrations(old, 90)
      expect(checkDatabase(old, 90)).toBe(90)
      const projectId = randomUUID(), board = randomUUID()
      old.prepare('INSERT INTO projects (id,name,description,pinned,created_at,updated_at) VALUES (?,?,?,?,?,?)')
        .run(projectId, 'Existing project', 'Original description', 1, 42, 73)
      old.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Existing board')
      old.prepare('INSERT INTO project_references VALUES (?,?,?,?)').run(projectId, 'board', board, 81)
      const before = old.prepare('SELECT * FROM projects').get() as object
      const refs = old.prepare('SELECT * FROM project_references').all()
      applyMigrations(old)
      applyMigrations(old)
      expect(checkDatabase(old)).toBe(LATEST_SCHEMA_VERSION)
      expect(old.prepare('SELECT * FROM projects').get()).toEqual({ ...before, status: 'active' })
      expect(old.prepare('SELECT * FROM project_references').all()).toEqual(refs)
      expect(() => old.prepare("UPDATE projects SET status='unknown'").run()).toThrow()
      expect(old.prepare('SELECT status FROM projects').pluck().get()).toBe('active')
    } finally { old.close() }
  })

  it('links a PDF generation once across projects, protects the original and refuses replacement downloads', async () => {
    await mkdir(path.join(vault,'inbox/trip'))
    const relative = 'inbox/trip/itinerary.pdf'
    const original = Buffer.from('%PDF-1.4\n% original document\n%%EOF\n')
    await writeFile(path.join(vault, relative), original)
    const search = await call('GET', '/api/projects/attachment-search?q=itinerary.pdf')
    expect(search.status).toBe(200)
    const candidates = (await search.json()).results
    expect(candidates).toHaveLength(1)
    const candidate = candidates[0].attachmentCandidate
    expect((await call('POST', project + '/attachments', candidate)).status).toBe(204)
    expect((await call('POST', project + '/attachments', candidate)).status).toBe(204)
    const [row] = await references()
    expect(row).toMatchObject({kind:'attachment-file', title:'itinerary.pdf', attachment:{available:true, mimeType:'application/pdf'}})
    const second = (await (await call('POST', '/api/projects', {name:'Second',description:''})).json()).project.id
    expect((await call('POST', '/api/projects/' + second + '/attachments', candidate)).status).toBe(204)
    expect(db.prepare('SELECT count(*) FROM vault_attachment_identities').pluck().get()).toBe(1)
    expect(await hasLinkedVaultAttachmentInPrefix(db,vault,'inbox/trip')).toBe(true)
    expect(projectAttachmentReferences(db,vault).get('vault-file:'+relative)).toHaveLength(2)
    db.prepare('UPDATE projects SET pinned=1 WHERE id=?').run(id)
    const home = async () => (await (await call('GET','/api/projects/home')).json()).projects.find((p:any)=>p.id===id)
    expect((await home()).counts.attachments).toBe(1)
    expect((await call('DELETE','/api/folders/inbox/trip?recursive=true')).status).toBe(409)
    expect(db.prepare("SELECT count(*) FROM project_references WHERE kind='attachment-file'").pluck().get()).toBe(2)
    const download = project + '/attachments/' + row.kind + '/' + row.id + '/download'
    const file = await call('GET', download)
    expect(file.status).toBe(200)
    expect(file.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(Buffer.from(await file.arrayBuffer())).toEqual(original)
    await rename(path.join(vault,relative), path.join(vault,'inbox/old.pdf'))
    await writeFile(path.join(vault,relative), Buffer.from('%PDF-1.4\n% replacement\n%%EOF\n'))
    expect((await references())[0].attachment.available).toBe(false)
    expect((await home()).counts.attachments).toBe(0)
    expect((await call('GET', download)).status).toBe(409)
    expect((await call('POST', project + '/attachments', candidate)).status).toBe(409)
    const fresh = (await (await call('GET','/api/projects/attachment-search?q=itinerary.pdf')).json()).results[0].attachmentCandidate
    expect((await call('POST', project + '/attachments', fresh)).status).toBe(204)
    expect((await references()).map((r:any)=>r.attachment.available).sort()).toEqual([false,true])
    expect((await call('DELETE', ref(row.kind,row.id))).status).toBe(204)
    expect(db.prepare("SELECT count(*) FROM project_references WHERE target_id=?").pluck().get(row.id)).toBe(1)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  })

  it('does not expose protected Diary paths and recognizes PowerPoint attachments', async () => {
    await mkdir(path.join(vault, 'diary'), {recursive:true})
    await writeFile(path.join(vault,'diary/private.pdf'), '%PDF-1.4')
    const deck = zipSync({
      '[Content_Types].xml':strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'),
      '_rels/.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'),
      'ppt/presentation.xml':strToU8('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'),
    })
    await writeFile(path.join(vault,'inbox/slides.pptx'), deck)
    const result = await call('GET','/api/projects/attachment-search?q=slides.pptx')
    expect(result.status).toBe(200)
    const selected = (await result.json()).results[0]
    expect(selected.attachment.mimeType).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    expect((await call('POST',project+'/attachments',selected.attachmentCandidate)).status).toBe(204)
    const [linked] = await references()
    const download = await call('GET',project+'/attachments/'+linked.kind+'/'+linked.id+'/download')
    expect(Buffer.from(await download.arrayBuffer())).toEqual(Buffer.from(deck))
    expect((await call('GET','/api/attachments/file-download?path=diary%2Fprivate.pdf')).status).toBe(404)
    expect((await (await call('GET','/api/projects/attachment-search?q=private.pdf')).json()).results).toEqual([])
    expect((await call('POST',project+'/attachments',{resource:{kind:'vault-file',path:'diary/private.pdf'},generation:'a'.repeat(64)})).status).toBe(409)
  })

  it('blocks recycling a linked Note image and releases only the link on project deletion', async () => {
    const imageId = randomUUID()
    const relative = 'attachments/images/' + imageId + '.svg'
    await mkdir(path.dirname(path.join(vault,relative)),{recursive:true})
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="4"/></svg>'
    await writeFile(path.join(vault,relative),svg)
    const response = await call('GET','/api/projects/attachment-search?q='+imageId)
    expect(response.status).toBe(200)
    const candidate = (await response.json()).results[0]
    expect((await call('POST',project+'/attachments',candidate.attachmentCandidate)).status).toBe(204)
    expect((await references())[0]).toMatchObject({kind:'attachment-note-image',id:imageId})
    const { AttachmentReferenceIndex } = await import('../attachments/references.js')
    const { AttachmentTrash } = await import('../attachments/trash.js')
    const index = new AttachmentReferenceIndex(db,{root:()=>vault})
    await index.refresh()
    const resource = {kind:'vault-file' as const,path:relative}
    const bin = new AttachmentTrash(db,vault)
    expect((await bin.preview(await index.preview(resource),1,true)).quarantineReason).toBe('in-use')
    expect((await call('DELETE',project)).status).toBe(204)
    expect(projectAttachmentReferences(db,vault).get('vault-file:'+relative)).toBeUndefined()
    expect(db.prepare('SELECT 1 FROM note_image_identity WHERE resource_id=?').get(imageId)).toBeTruthy()
  })

  it('mirrors Board asset links into the existing reference ownership and clears only the removed project', () => {
    db.pragma('foreign_keys = ON')
    const assetId = randomUUID(), second = randomUUID()
    db.prepare('INSERT INTO assets VALUES(?,?,?,?,?,?)').run(assetId,'image/png',4,'a'.repeat(64),assetId,1)
    db.prepare('INSERT INTO projects (id,name,description,pinned,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(second,'Other','','0',1,1)
    db.prepare("INSERT INTO project_references VALUES(?, 'attachment-asset', ?, 1)").run(id,assetId)
    db.prepare("INSERT INTO project_references VALUES(?, 'attachment-asset', ?, 1)").run(second,assetId)
    expect(db.prepare('SELECT count(*) FROM asset_references WHERE asset_id=?').pluck().get(assetId)).toBe(2)
    expect(()=>db.prepare('DELETE FROM assets WHERE id=?').run(assetId)).toThrow()
    db.prepare('DELETE FROM projects WHERE id=?').run(id)
    expect(db.prepare('SELECT count(*) FROM asset_references WHERE asset_id=?').pluck().get(assetId)).toBe(1)
    expect(()=>db.prepare('DELETE FROM assets WHERE id=?').run(assetId)).toThrow()
    db.prepare('DELETE FROM projects WHERE id=?').run(second)
    expect(db.prepare('SELECT count(*) FROM asset_references WHERE asset_id=?').pluck().get(assetId)).toBe(0)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  })

  it('preserves link order across a batch of boards and omits trashed and unrelated boards', async () => {
    const ids = Array.from({ length: 105 }, () => randomUUID())
    const board = db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,?)')
    const link = db.prepare("INSERT INTO project_references VALUES(?,'board',?,?)")
    ids.forEach((key, i) => {
      board.run(key, String(i), i + 1)
      link.run(id, key, i + 1)
    })
    board.run(randomUUID(), 'Unrelated', 300)
    db.prepare('UPDATE boards SET deleted_at=200 WHERE id=?').run(ids[1])
    boardReads = 0
    expect((await references()).map((row: { id: string }) => row.id)).toEqual(ids.filter((_, i) => i !== 1))
    expect(boardReads).toBe(1)
  })

  it('keeps shared Note and Board counts aligned through deletion, recovery and project removal', async () => {
    const second = (await (await call('POST','/api/projects',{name:'Shared',pinned:true})).json()).project.id
    await call('PATCH',project,{name:'Trip',pinned:true})
    const note = randomUUID(), board = randomUUID()
    const source = 'inbox/shared-note'
    await writeFile(path.join(vault,source+'.md'),'# Shared note')
    saveDocumentMetadata(db,{id:note,path:source,title:'Shared note'})
    db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board,'Shared Board')
    for (const projectId of [id,second]) {
      for (const [kind,target] of [['note',note],['board',board]]) {
        expect((await call('PUT','/api/projects/'+projectId+'/references/'+kind+'/'+target)).status).toBe(204)
      }
    }
    async function assertViews(noteCount:number,boardCount:number,ids=[id,second]) {
      const home = (await (await call('GET','/api/projects/home')).json()).projects
      for (const projectId of ids) {
        const item = home.find((row:any)=>row.id===projectId)
        const detail = (await (await call('GET','/api/projects/'+projectId)).json()).references
        expect(item.counts).toMatchObject({note:noteCount,board:boardCount})
        expect(detail.filter((r:any)=>r.kind==='note')).toHaveLength(noteCount)
        expect(detail.filter((r:any)=>r.kind==='board')).toHaveLength(boardCount)
      }
    }
    await assertViews(1,1)
    await rm(path.join(vault,source+'.md'))
    deleteDocumentMetadata(db,source)
    db.prepare('UPDATE boards SET deleted_at=2 WHERE id=?').run(board)
    await assertViews(0,0)
    await writeFile(path.join(vault,source+'.md'),'# Restored note')
    saveDocumentMetadata(db,{id:note,path:source,title:'Restored note'})
    db.prepare('UPDATE boards SET deleted_at=NULL WHERE id=?').run(board)
    await assertViews(1,1)
    expect((await call('DELETE',project)).status).toBe(204)
    await assertViews(1,1,[second])
    db.prepare('DELETE FROM boards WHERE id=?').run(board)
    await assertViews(1,0,[second])
    expect(db.prepare('SELECT count(*) FROM project_references WHERE target_id=?').pluck().get(board)).toBe(0)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  })

  it('pages broad Board and PDF searches without dropping matching identities', async () => {
    const targets = Array.from({length:45},()=>randomUUID())
    for (let index=0;index<targets.length;index++) {
      db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(targets[index], 'Closure board '+index)
      await writeFile(path.join(vault,'inbox/closure-'+index+'.pdf'),'%PDF-1.4')
    }
    const boardIds = new Set<string>()
    for (let offset=0;offset<45;offset+=20) {
      const page=await call('POST','/api/board/search',{query:'Closure board',limit:20,offset})
      expect(page.status).toBe(200)
      const {items}=await page.json()
      for (const row of items) { expect(boardIds.has(row.boardId)).toBe(false); boardIds.add(row.boardId) }
    }
    expect(boardIds).toEqual(new Set(targets))
    expect((await call('POST','/api/board/search',{query:'Closure board',limit:20,offset:-1})).status).toBe(400)
    const files=new Set<string>()
    let cursor:string|null=null
    do {
      const page=await call('GET','/api/projects/attachment-search?'+new URLSearchParams({q:'closure-',...(cursor?{cursor}:{})}))
      expect(page.status).toBe(200)
      const result=await page.json()
      for (const row of result.results) { expect(files.has(row.id)).toBe(false); files.add(row.id) }
      cursor=result.cursor
    } while(cursor)
    expect(files.size).toBe(45)
  })

  it('upgrades v78 in-place without modifying the historical fingerprint or data', () => {
    const old = new Database(':memory:')
    try {
      applyMigrations(old, 78)
      expect(checkDatabase(old, 78)).toBe(78)
      old.prepare("INSERT INTO settings VALUES ('project-test-unrelated', 'retained')").run()
      applyMigrations(old)
      applyMigrations(old)
      expect(checkDatabase(old)).toBe(LATEST_SCHEMA_VERSION)
      expect(old.prepare('SELECT * FROM projects').all()).toEqual([])
      expect(old.prepare("SELECT value FROM settings WHERE key='project-test-unrelated'").pluck().get()).toBe('retained')
    } finally { old.close() }
  })

  it('upgrades v87 with existing project references intact and keeps the original purge triggers', () => {
    const old = new Database(':memory:')
    try {
      old.pragma('foreign_keys = ON')
      applyMigrations(old, 87)
      const projectId = randomUUID()
      const board = randomUUID()
      old.prepare('INSERT INTO projects (id,name,description,pinned,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(projectId, 'Old project', '', 1, 1, 2)
      old.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Existing board')
      old.prepare('INSERT INTO project_references VALUES (?,?,?,?)').run(projectId, 'board', board, 3)
      const before = old.prepare('SELECT * FROM project_references').all()
      expect(checkDatabase(old, 87)).toBe(87)
      applyMigrations(old)
      expect(checkDatabase(old)).toBe(LATEST_SCHEMA_VERSION)
      expect(old.prepare('SELECT * FROM project_references').all()).toEqual(before)
      old.prepare('DELETE FROM boards WHERE id=?').run(board)
      expect(old.prepare('SELECT * FROM project_references').all()).toEqual([])
    } finally { old.close() }
  })

  it('links logical Ledger records by identity, searches live transactions and preserves trash/restore semantics', async () => {
    const now = Date.UTC(2026, 11, 23, 12)
    const service = createLedgerService(db, undefined, { now: () => now })
    expect(service.createSettings({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }, 'project-ledger-settings').responseStatus).toBe(201)
    function account(name: string, liability = false): LedgerAccountDto {
      const result = service.createAccount(parseAccountCreateRequest({
        name, type: liability ? 'loan' : 'bank', nature: liability ? 'liability' : 'asset',
        openingBalanceMinor: liability ? 200_000 : 500_000, openingDate: '2026-01-01', currency: 'CNY', note: '',
      }), name)
      expect(result.responseStatus).toBe(201)
      return JSON.parse(result.responseBodyJson)
    }
    const bank = account('Project payment')
    const loan = account('Project debt', true)
    const category = service.listCategories('expense', false).find(row => !row.systemKey)!
    const expenseTime = Date.UTC(2026, 11, 22, 16, 15) // Dec 23 in the configured timezone
    function expense(index: number): LedgerTransactionDto {
      const result = service.createTransaction(parseTransactionCreateRequest({
        type: 'expense', amountMinor: 1000, occurredAt: expenseTime, accountId: bank.id,
        categoryId: category.id, payee: 'Project supplier ' + index, note: '', location: '',
      }), 'project-expense-' + index)
      expect(result.responseStatus).toBe(201)
      return JSON.parse(result.responseBodyJson)
    }
    const expenseRows = Array.from({ length: 21 }, (_, index) => expense(index))
    const original = expenseRows[0]!
    const parent = JSON.parse(service.createTransaction(parseTransactionCreateRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 5000, feeMinor: 300,
      fromAccountId: bank.id, toAccountId: loan.id, occurredAt: expenseTime, payee: 'Project repayment', note: '',
    }), 'project-repayment').responseBodyJson) as LedgerTransactionDto
    expect(parent.type).toBe('transfer')
    const companion = db.prepare("SELECT id FROM ledger_transactions WHERE group_id=? AND type='expense'").pluck().get(parent.groupId) as string
    expect(companion).toBeTruthy()
    expect((await call('PUT', ref('ledger', companion))).status).toBe(404)
    expect((await call('PUT', ref('ledger', randomUUID()))).status).toBe(404)
    for (const tx of [original, original, parent]) expect((await call('PUT', ref('ledger', tx.id))).status).toBe(204)

    const summary = async () => (await (await call('GET', project)).json()).financeSummary
    const result = await references()
    expect(result).toHaveLength(2)
    expect(await summary()).toEqual({ currency: 'CNY', incomeMinor: 0, expenseMinor: 1300, balanceMinor: -1300 })
    expect(result).toContainEqual(expect.objectContaining({ kind: 'ledger', id: original.id, title: 'Project supplier 0',
      transaction: expect.objectContaining({ amountMinor: -1000, type: 'expense', at: expenseTime, currency: 'CNY', timezone: 'Asia/Shanghai' }) }))
    expect(result).toContainEqual(expect.objectContaining({ id: parent.id, transaction: expect.objectContaining({
      type: 'transfer', transferKind: 'repayment', amountMinor: 5300, account: 'Project payment → Project debt',
    }) }))
    const search = async (q: string, cursor?: string) => {
      const response = await call('GET', '/api/projects/ledger-search?' + new URLSearchParams({ q, ...(cursor ? { cursor } : {}) }))
      expect(response.status, await response.clone().text()).toBe(200)
      return response.json()
    }
    const browse = await call('GET', '/api/projects/ledger-search?' + new URLSearchParams({ project: id, from: '2026-12-23', to: '2026-12-23', type: 'expense' }))
    expect(browse.status, await browse.clone().text()).toBe(200)
    const firstBrowse = await browse.json()
    expect(firstBrowse.results.length).toBeGreaterThan(0)
    expect(firstBrowse.results.every(row => row.id !== original.id && row.transaction.type === 'expense')).toBe(true)
    const first = await search('Project supplier')
    const next = await search('Project supplier', first.cursor)
    expect(first.results).toHaveLength(20)
    expect(next.results).toHaveLength(1)
    expect(new Set([...first.results, ...next.results].map(row => row.id)).size).toBe(21)
    expect(next.cursor).toBeNull()
    expect((await search(category.name)).results).toHaveLength(20)
    expect((await search('2026-12-23')).results).toHaveLength(20)
    expect((await search('2026-12-22')).results).toEqual([])
    expect((await search('Project repayment')).results.map(row => row.id)).toEqual([parent.id])
    expect((await (await call('GET', '/api/projects/ledger-search?type=repayment')).json()).results.map(row => row.id)).toEqual([parent.id])
    expect((await (await call('GET', '/api/projects/ledger-search?type=transfer')).json()).results).toEqual([])
    expect((await app.fetch(jsonRequest('/api/projects/ledger-search?q=Project', { method: 'GET' }))).status).toBe(401)

    await call('PATCH', project, { name: 'Trip', pinned: true })
    const count = async () => (await (await call('GET', '/api/projects/home')).json()).projects[0].counts.ledger
    expect(await count()).toBe(2)
    const other = (await (await call('POST', '/api/projects', { name: 'Shared project' })).json()).project.id
    expect((await call('PUT', '/api/projects/' + other + '/references/ledger/' + original.id)).status).toBe(204)
    service.excludeTransactionFromStatistics(original.id)
    expect(await count()).toBe(2)
    expect(await summary()).toEqual({ currency: 'CNY', incomeMinor: 0, expenseMinor: 300, balanceMinor: -300 })
    const edited = service.patchTransaction(original.id, { expectedVersion: original.version, payee: 'Updated project supplier' })
    expect(await references()).toContainEqual(expect.objectContaining({ id: original.id, title: 'Updated project supplier' }))
    service.deleteTransaction(original.id, { expectedVersion: edited.version })
    expect(await count()).toBe(1)
    expect(await references()).toHaveLength(1)
    expect(await summary()).toEqual({ currency: 'CNY', incomeMinor: 0, expenseMinor: 300, balanceMinor: -300 })
    expect((await search('Updated project supplier')).results).toEqual([])
    expect((await call('PUT', ref('ledger', original.id))).status).toBe(404)
    const command = () => {
      const item = service.listTransactionRecycleBin({ legacy: false, limit: 20, offset: 0 }).entries.find(row => row.transaction.id === original.id)!
      return { batchId: item.batchId, expectedVersion: item.transaction.version }
    }
    const restored = service.restoreDeletedTransaction(original.id, command())
    expect(await count()).toBe(2)
    expect(await references()).toHaveLength(2)
    service.deleteTransaction(original.id, { expectedVersion: restored.version })
    service.purgeDeletedTransaction(original.id, command())
    expect(db.prepare("SELECT COUNT(*) FROM project_references WHERE kind='ledger' AND target_id=?").pluck().get(original.id)).toBe(0)
    expect(await count()).toBe(1)
    expect((await call('DELETE', ref('ledger', parent.id))).status).toBe(204)
    expect(await count()).toBe(0)
    expect(await summary()).toEqual({ currency: 'CNY', incomeMinor: 0, expenseMinor: 0, balanceMinor: 0 })
    expect(service.getTransaction(parent.id).id).toBe(parent.id)
    expect((await call('PUT', ref('ledger', parent.id))).status).toBe(204)
    expect((await call('DELETE', project)).status).toBe(204)
    expect(service.getTransaction(parent.id).id).toBe(parent.id)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  })

  it('summarizes linked Ledger income, expenses and transfer contributions without double counting or including unrelated records', async () => {
    const now = Date.UTC(2026, 11, 23, 12)
    const service = createLedgerService(db, undefined, { now: () => now })
    expect(service.createSettings({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }, 'project-finance-settings').responseStatus).toBe(201)
    const account = (name: string, liability = false): LedgerAccountDto => JSON.parse(service.createAccount(parseAccountCreateRequest({
      name, type: liability ? 'loan' : 'bank', nature: liability ? 'liability' : 'asset',
      openingBalanceMinor: liability ? 200_000 : 500_000, openingDate: '2026-01-01', currency: 'CNY', note: '',
    }), name).responseBodyJson)
    const bank = account('Finance payment')
    const wallet = account('Finance wallet')
    const loan = account('Finance debt', true)
    const expenseCategory = service.listCategories('expense', false).find(row => !row.systemKey)!
    const incomeCategory = service.listCategories('income', false)[0]!
    const transaction = (name: string, fields: object): LedgerTransactionDto => {
      const result = service.createTransaction(parseTransactionCreateRequest({
        payee: name, note: '', occurredAt: now, ...fields,
      }), name)
      expect(result.responseStatus).toBe(201)
      return JSON.parse(result.responseBodyJson)
    }
    const salary = transaction('Finance salary', { type: 'income', accountId: bank.id, categoryId: incomeCategory.id,
      amountMinor: 31_000, grossAmountMinor: 32_000, deductions: [{ id: 'tax', name: 'Tax', amountMinor: 1000 }] })
    const expense = transaction('Finance outlay', { type: 'expense', accountId: bank.id, categoryId: expenseCategory.id, amountMinor: 1990 })
    const transfer = transaction('Finance transfer', { type: 'transfer', transferKind: 'general', fromAccountId: bank.id, toAccountId: wallet.id, amountMinor: 10_000 })
    const repayment = transaction('Finance rebate', { type: 'transfer', transferKind: 'repayment', fromAccountId: bank.id, toAccountId: loan.id, amountMinor: 15_000, feeMinor: -200 })
    const withdrawal = transaction('Finance withdrawal', { type: 'transfer', transferKind: 'withdrawal', fromAccountId: bank.id, toAccountId: wallet.id, amountMinor: 8000, feeMinor: 100, feeMode: 'extra' })
    transaction('Unrelated outlay', { type: 'expense', accountId: bank.id, categoryId: expenseCategory.id, amountMinor: 5000 })
    for (const row of [salary, expense, transfer, repayment, withdrawal, repayment]) {
      expect((await call('PUT', ref('ledger', row.id))).status).toBe(204)
    }
    const detail = async () => (await (await call('GET', project)).json())
    expect((await detail()).references).toHaveLength(5)
    expect((await detail()).financeSummary).toEqual({ currency: 'CNY', incomeMinor: 31_000, expenseMinor: 1890, balanceMinor: 29_110 })
    service.excludeTransactionFromStatistics(expense.id)
    expect((await detail()).financeSummary).toEqual({ currency: 'CNY', incomeMinor: 31_000, expenseMinor: -100, balanceMinor: 31_100 })
    const rebate = db.prepare("SELECT id FROM ledger_transactions WHERE group_id=? AND type='income'").pluck().get(repayment.groupId) as string
    service.excludeTransactionFromStatistics(rebate)
    expect((await detail()).financeSummary).toEqual({ currency: 'CNY', incomeMinor: 31_000, expenseMinor: 100, balanceMinor: 30_900 })
    expect((await call('DELETE', ref('ledger', withdrawal.id))).status).toBe(204)
    expect((await detail()).financeSummary).toEqual({ currency: 'CNY', incomeMinor: 31_000, expenseMinor: 0, balanceMinor: 31_000 })
    expect(service.getTransaction(withdrawal.id).id).toBe(withdrawal.id)
  })

  it('requires the owner and edits, pins and deletes only the project', async () => {
    expect((await app.fetch(jsonRequest('/api/projects', { method: 'GET' }))).status).toBe(401)
    const board = randomUUID()
    db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Board')
    expect((await call('PUT', ref('board', board))).status).toBe(204)
    expect((await editProject(project, { name: 'Trip updated', description: 'Still planning', pinned: true })).status).toBe(200)
    expect((await (await call('GET', '/api/projects')).json()).projects).toEqual([
      { id, name: 'Trip updated', description: 'Still planning', pinned: true, status: 'active' },
    ])
    expect((await call('DELETE', project)).status).toBe(204)
    expect(db.prepare('SELECT id FROM boards').pluck().get()).toBe(board)
    expect(db.prepare('SELECT * FROM project_references').all()).toEqual([])
  })

  it('binds a Note by identity across moves, recovery, and same-path reuse', async () => {
    const note = randomUUID()
    const other = randomUUID()
    const old = 'inbox/old'
    const moved = 'archive/moved'
    await writeFile(path.join(vault, old + '.md'), '# Note')
    saveDocumentMetadata(db, { id: note, path: old, title: 'Original' })
    for (let i = 0; i < 2; i++) expect((await call('PUT', ref('note', note))).status).toBe(204)
    expect(await references()).toEqual([{ kind: 'note', id: note, title: 'Original', notePath: old, updatedAt: expect.any(Number) }])
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(1)
    await rename(path.join(vault, old + '.md'), path.join(vault, moved + '.md'))
    moveDocumentMetadataReplacingDestination(db, old, moved)
    expect(await references()).toEqual([{ kind: 'note', id: note, title: 'Original', notePath: moved, updatedAt: expect.any(Number) }])
    // A temporarily unobservable file never removes the persisted association.
    await rm(path.join(vault, moved + '.md'))
    expect(await references()).toEqual([])
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(1)
    deleteDocumentMetadata(db, moved)
    await writeFile(path.join(vault, moved + '.md'), '# Replacement')
    saveDocumentMetadata(db, { id: other, path: moved, title: 'Replacement' })
    expect(await references()).toEqual([])
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    deleteDocumentMetadata(db, moved)
    saveDocumentMetadata(db, { id: note, path: moved, title: 'Recovered same identity' })
    expect(await references()).toEqual([{ kind: 'note', id: note, title: 'Recovered same identity', notePath: moved, updatedAt: expect.any(Number) }])
    expect((await call('DELETE', ref('note', note))).status).toBe(204)
    expect(db.prepare('SELECT id FROM documents WHERE path=?').pluck().get(moved)).toBe(note)
  })

  it('retains trashed Boards but cleans up when the original row is purged', async () => {
    const board = randomUUID()
    db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Board')
    expect((await call('PUT', ref('board', board))).status).toBe(204)
    db.prepare('UPDATE boards SET deleted_at=2 WHERE id=?').run(board)
    expect(await references()).toEqual([])
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    db.prepare('UPDATE boards SET deleted_at=NULL, title=? WHERE id=?').run('Restored Board', board)
    expect(await references()).toEqual([{ kind: 'board', id: board, title: 'Restored Board', updatedAt: 1, thumbnailAssetId: null }])
    db.prepare('DELETE FROM boards WHERE id=?').run(board)
    expect(db.prepare('SELECT * FROM project_references').all()).toEqual([])
  })

  it('uses the Diary capability before all private lookups and tracks series, not occurrences', async () => {
    const capability = await unlockDiaryAccessForTesting(auth)
    const event = randomUUID()
    const task = randomUUID()
    const series = randomUUID()
    const date = '2026-12-18'
    expect((await call('PUT', '/api/diary/life/events/' + event, {
      title: 'Private event', description: 'Encrypted description', emoji: '🎯', type: 'milestone',
      startDate: date, endDate: date, recurrence: 'none', allDay: true, startTime: null, endTime: null,
      isPrimary: false, showCountdown: false, expectedVersion: 0,
    }, capability)).status).toBe(200)
    expect((await call('PUT', '/api/diary/life/tasks/' + task,
      { title: 'Private todo', description: '', startDate: null, dueDate: date, dueTime: null, expectedVersion: 0 }, capability)).status).toBe(200)
    expect((await call('PUT', '/api/diary/life/task-series/' + series, {
      title: 'Private series', description: '', dueTime: null,
      recurrence: { frequency: 'daily', interval: 1, startDate: date, untilDate: null }, expectedVersion: 0,
    }, capability)).status).toBe(200)
    const candidateRoute = project + '/diary-candidates?kind='
    const before = await call('GET', candidateRoute + 'todo', undefined, capability)
    expect(before.status, await before.clone().text()).toBe(200)
    expect((await before.json()).results.map(row => row.id)).toEqual(expect.arrayContaining([task, series]))
    const events = await call('GET', candidateRoute + 'event&from=' + date + '&to=' + date, undefined, capability)
    expect((await events.json()).results).toEqual([expect.objectContaining({ kind: 'event', id: event, date })])
    expect((await call('GET', candidateRoute + 'todo')).status).toBe(423)
    for (const [kind, target] of [['event', event], ['todo', task], ['todo-series', series]]) {
      expect((await call('PUT', ref(kind!, target!), undefined, capability)).status).toBe(204)
    }
    expect((await (await call('GET', candidateRoute + 'todo&status=all', undefined, capability)).json()).results).toEqual([])
    expect((await call('PATCH', project, { name: 'Trip', pinned: true })).status).toBe(200)
    expect((await call('POST', '/api/diary/life/tasks/' + task + '/complete', { expectedVersion: 1 }, capability)).status).toBe(200)
    expect((await call('POST', '/api/diary/life/task-series/' + series + '/occurrences/' + date + '/complete', { expectedVersion: 0 }, capability)).status).toBe(200)
    expect(await references()).toEqual([])
    const privateRead = await call('GET', project + '/diary', undefined, capability)
    expect(privateRead.headers.get('cache-control')).toBe('no-store')
    expect((await privateRead.json()).references).toEqual(expect.arrayContaining([
      { kind: 'event', id: event, title: 'Private event', updatedAt: expect.any(Number), date, emoji: '🎯', eventSchedule: { date, upcoming: date >= new Date().toISOString().slice(0, 10), time: null } },
      { kind: 'todo', id: task, title: 'Private todo', completed: true, date, updatedAt: expect.any(Number) },
      { kind: 'todo-series', id: series, title: 'Private series', updatedAt: expect.any(Number) },
    ]))
    const homeDiary = '/api/projects/home/diary'
    const homePublic = await (await call('GET', '/api/projects/home', undefined, capability)).json()
    expect(homePublic.projects[0].counts).toEqual({ note: 0, board: 0, ledger: 0, attachments: 0 })
    const homePrivate = await call('GET', homeDiary, undefined, capability)
    expect(homePrivate.headers.get('cache-control')).toBe('no-store')
    expect(await homePrivate.json()).toEqual({ counts: [{ projectId: id, count: 3 }] })
    const unpinned = (await (await call('POST', '/api/projects', { name: 'Unpinned' })).json()).project.id
    expect((await call('PUT', '/api/projects/' + unpinned + '/references/event/' + event, undefined, capability)).status).toBe(204)
    expect((await (await call('GET', homeDiary + '?scope=all', undefined, capability)).json()).counts).toEqual(expect.arrayContaining([
      { projectId: id, count: 3 }, { projectId: unpinned, count: 1 },
    ]))
    expect((await (await call('GET', '/api/projects/home?scope=all')).json()).projects.every((row: { counts: object }) => !('schedule' in row.counts))).toBe(true)
    await call('DELETE', '/api/projects/' + unpinned)
    expect((await editProject(project, { name: 'Trip', pinned: true, status: 'completed' })).status).toBe(200)
    expect((await (await call('GET', homeDiary, undefined, capability)).json()).counts).toEqual([])
    expect((await (await call('GET', homeDiary + '?scope=all', undefined, capability)).json()).counts).toEqual([{ projectId: id, count: 3 }])
    expect((await (await call('GET', project + '/diary', undefined, capability)).json()).references).toHaveLength(3)
    expect((await editProject(project, { name: 'Trip', pinned: true, status: 'active' })).status).toBe(200)
    expect((await (await call('GET', homeDiary, undefined, capability)).json()).counts).toEqual([{ projectId: id, count: 3 }])
    for (const [method, endpoint] of [
      ['GET', homeDiary + '?scope=all'],
      ['GET', project + '/diary'], ['GET', '/api/projects/' + randomUUID() + '/diary'], ['GET', homeDiary],
      ['PUT', ref('event', event)], ['PUT', ref('event', randomUUID())],
      ['DELETE', ref('event', event)], ['DELETE', ref('event', randomUUID())],
    ]) {
      const result = await call(method!, endpoint!)
      expect(result.status).toBe(423)
      expect(await result.json()).toEqual({ code: 'diary-locked' })
    }
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(3)
    expect((await call('DELETE', '/api/diary/life/events/' + event, { expectedVersion: 1 }, capability)).status).toBe(200)
    expect(db.prepare("SELECT count(*) FROM project_references WHERE kind = 'event'").pluck().get()).toBe(0)
    await auth.runtime.diaryAccess.lock(auth.session.id)
    const stale = await call('GET', project + '/diary', undefined, capability)
    expect(stale.status).toBe(423)
    expect(await stale.json()).toEqual({ code: 'diary-locked' })
    expect((await call('GET', homeDiary, undefined, capability)).status).toBe(423)
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(2)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  })
})
