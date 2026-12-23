import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import app from '../index.js'
import { __setDbForTesting } from '../db.js'
import * as database from '../db.js'
import { createAssetService } from '../assets/service.js'
import { AssetStorage } from '../assets/storage.js'
import { CURRENT_BOARD_SCENE_VERSION } from '../../shared/boardProtocol.js'
import { ATTACHMENT_TRASH_EMPTY_PATH, ATTACHMENT_TRASH_EMPTY_PREVIEW_PATH, ATTACHMENT_TRASH_PURGE_PATH, BOARD_ATTACHMENT_QUARANTINE_PATH, type AttachmentCleanupPreview, type AttachmentTrashEmptyBatch } from '../../shared/attachmentProtocol.js'
import { CONTENT_DIR, setContentDir } from '../paths.js'
import { __setAttachmentCatalogForTesting, __setAttachmentReferenceIndexForRoutesTesting } from '../attachments/routes.js'
import { AttachmentCatalog, type AttachmentCatalogAdapter } from '../attachments/catalog.js'
import { AttachmentReferenceIndex } from '../attachments/references.js'
import { recordAttachmentOperation } from '../attachments/audit.js'
import { createHash, randomUUID } from 'node:crypto'
import { registerNoteImage } from '../attachments/trash.js'
import { NOTE_DELETE_ATTACHMENTS_HEADER, NOTE_DELETE_REVISION_HEADER, type NoteDeletePreview } from '../../shared/noteApiProtocol.js'
import { AttachmentTrash } from '../attachments/trash.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { initRepo, run as git } from '../history/git.js'
import { instanceWriteBarrier } from '../migration/barrier.js'
import { createSession } from '../auth/session.js'
import type { AttachmentPage, AttachmentSource } from '../../shared/attachmentProtocol.js'
import {
  authenticatedRequest,
  closeAuthTestContext,
  createAuthenticatedTestContext,
  withAuthCookie,
  type AuthenticatedTestContext,
} from './helpers/auth.js'

const originalContentDir = CONTENT_DIR
let root = ''
let db: Database.Database
let auth: AuthenticatedTestContext

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-attachments-api-'))
  await fs.mkdir(path.join(root, 'inbox'), { recursive: true })
  setContentDir(root)
  db = new Database(':memory:')
  auth = createAuthenticatedTestContext({ db })
  __setDbForTesting(db)
})

afterEach(async () => {
  __setAttachmentCatalogForTesting(null)
  __setAttachmentReferenceIndexForRoutesTesting(null)
  closeAuthTestContext(auth)
  if (db.open) db.close()
  setContentDir(originalContentDir)
  await fs.rm(root, { recursive: true, force: true })
})

describe('Attachment Manager API', () => {
  async function managedImage(): Promise<string> {
    await fs.mkdir(path.join(root, 'attachments/images'), { recursive: true })
    const resourcePath = `attachments/images/${randomUUID()}.png`
    await fs.writeFile(path.join(root, resourcePath), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    await registerNoteImage(db, root, resourcePath)
    return resourcePath
  }
  async function jsonRequest(route: string, data: unknown): Promise<Response> {
    return app.fetch(authenticatedRequest(auth, route, { method: 'POST', origin: auth.runtime.config.publicOrigin, body: data }))
  }
  async function boardImage(): Promise<{ id: string; bytes: Buffer }> {
    const id = randomUUID()
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    await createAssetService(db).persistAsset({ assetId: id, mimeType: 'image/png', data: bytes })
    return { id, bytes }
  }

  async function boardPreview(id: string): Promise<AttachmentCleanupPreview> {
    const response = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'asset', id } })
    expect(response.status, await response.clone().text()).toBe(200)
    return response.json()
  }

  it('invalidates a warm attachment catalog when a Board asset is uploaded or removed', async () => {
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const id = randomUUID()
      const catalog = () => app.fetch(authenticatedRequest(auth, '/api/attachments?search=' + id)).then(r => r.json())
      expect(await catalog()).toMatchObject({ total: 0 })
      const url = '/api/assets/' + id
      const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
      const uploaded = await app.fetch(withAuthCookie(auth, new Request(auth.runtime.config.publicOrigin + url,
        { method: 'PUT', body: bytes, headers: { 'Content-Type': 'image/png', Origin: auth.runtime.config.publicOrigin } })))
      expect(uploaded.status, await uploaded.clone().text()).toBe(200)
      expect(await catalog()).toMatchObject({ total: 1, items: [{ key: { kind: 'asset', id } }] })
      const removed = await app.fetch(authenticatedRequest(auth, url + '/unreferenced', { method: 'DELETE', origin: auth.runtime.config.publicOrigin }))
      expect(removed.status).toBe(204)
      expect(await catalog()).toMatchObject({ total: 0 })
    } finally { data.mockRestore() }
  })

  it('moves an orphaned Board image into the existing Trash without breaking its saved binary URL, then restores it', async () => {
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const { id, bytes } = await boardImage()
      const catalog = () => app.fetch(authenticatedRequest(auth, '/api/attachments?workspace=board')).then(r => r.json())
      expect(await catalog()).toMatchObject({ total: 1 })
      const preview = await boardPreview(id)
      expect(preview).toMatchObject({ quarantineAllowed: true, deletionAllowed: false })
      const replaced = await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken + 'x' })
      expect(replaced.status).toBe(409)
      const recycled = await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })
      expect(recycled.status, await recycled.clone().text()).toBe(200)
      expect(await catalog()).toMatchObject({ total: 0 })
      const trash = new AttachmentTrash(db, root)
      expect(trash.list(id, 0, 1)).toMatchObject({ total: 1, knownBytes: bytes.length, items: [{ kind: 'board-asset', resourceId: id }] })
      const held = await createAssetService(db).tryClaimUnreferencedAssetForDeletion(id)
      expect(held.claimed).toBe(false)
      const historical = await app.fetch(authenticatedRequest(auth, `/api/assets/${id}/preview`))
      expect(historical.ok).toBe(true)
      expect(Buffer.from(await historical.arrayBuffer())).toEqual(bytes)
      const committed = trash.list().items[0]!
      expect((await jsonRequest('/api/attachments/trash/restore', { id: committed.id })).status).toBe(200)
      expect(trash.list().total).toBe(0)
      expect(await catalog()).toMatchObject({ total: 1 })
      expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).status).toBe(409)
      expect(await createAssetService(db).readAssetBinary(id)).toEqual(bytes)
    } finally { data.mockRestore() }
  })

  it('keeps Board images with live or trashed Board ownership and a Note link added after preview', async () => {
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const { id } = await boardImage()
      const { id: linked } = await boardImage()
      const { id: recycled } = await boardImage()
      const existing = await boardPreview(recycled)
      expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: existing.quarantineToken })).ok).toBe(true)
      const marker = new AttachmentTrash(db, root).list(recycled).items[0]!.id
      const boardResponse = await jsonRequest('/api/board', { title: 'Reference owner' })
      expect(boardResponse.status).toBe(201)
      const { metadata: { id: boardId } } = await boardResponse.json()
      const scene = authenticatedRequest(auth, `/api/board/${boardId}/scene`, {
        method: 'PUT', origin: auth.runtime.config.publicOrigin, body: {
          engine: 'excalidraw', sceneVersion: CURRENT_BOARD_SCENE_VERSION, expectedRevision: 0,
          scene: {
            engineData: {
              elements: [
                { id: 'e', type: 'image', fileId: 'file', isDeleted: false },
                { id: 'e2', type: 'image', fileId: 'recycled', isDeleted: false },
              ],
              fileMap: { file: id, recycled },
            },
            persistentAppState: {}, assetRefs: [id, recycled],
          },
        },
      })
      const saved = await app.fetch(scene)
      expect(saved.status, await saved.text()).toBe(200)
      expect(await boardPreview(id)).toMatchObject({ quarantineAllowed: false, quarantineReason: 'in-use' })
      const current = await purge(marker)
      expect(current.status).toBe(409)
      expect(await current.json()).toMatchObject({ code: 'ATTACHMENT_TRASH_IN_USE' })
      const deleted = await app.fetch(authenticatedRequest(auth, `/api/board/${boardId}`, { method: 'DELETE', origin: auth.runtime.config.publicOrigin }))
      expect(deleted.ok).toBe(true)
      expect(await boardPreview(id)).toMatchObject({ quarantineAllowed: false, quarantineReason: 'in-use' })
      const trashed = await purge(marker)
      expect(trashed.status).toBe(409)
      expect(await trashed.json()).toMatchObject({ code: 'ATTACHMENT_TRASH_IN_USE' })
      const pending = await boardPreview(linked)
      expect(pending.quarantineAllowed).toBe(true)
      await fs.writeFile(path.join(root, 'inbox/late-link.md'), `[Referenced attachment](/api/assets/${linked}/preview)`)
      const reject = await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: pending.quarantineToken })
      expect(reject.status, await reject.clone().text()).toBe(409)
      expect(await reject.json()).toMatchObject({ code: 'ATTACHMENT_TRASH_IN_USE' })
      expect(new AttachmentTrash(db, root).list().items).toMatchObject([{ id: marker }])
    } finally { data.mockRestore() }
  })

  it('does not offer Board image recycling when the saved Note scan is incomplete', async () => {
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const { id } = await boardImage()
      await fs.writeFile(path.join(root, 'inbox/missing-include.md'), '<!--@include: ./missing.md-->')
      expect(await boardPreview(id)).toMatchObject({ quarantineAllowed: false, quarantineReason: 'index-unverified' })
    } finally { data.mockRestore() }
  })

  async function recycleNoteImage(): Promise<{ image: string; id: string }> {
    const image = await managedImage()
    const preflight = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: image } })
    const { quarantineToken } = await preflight.json() as AttachmentCleanupPreview
    expect(quarantineToken).toBeTruthy()
    const recycled = await jsonRequest('/api/attachments/quarantine', { token: quarantineToken })
    expect(recycled.ok, await recycled.clone().text()).toBe(true)
    return { image, id: (await recycled.json()).id as string }
  }

  function purge(id: string, confirm = true) {
    return jsonRequest(ATTACHMENT_TRASH_PURGE_PATH, { id, confirm })
  }

  async function commitFixture(message: string) {
    const status = await git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
      '-c', 'commit.gpgSign=false', 'commit', '-m', message])
    expect(status.status, status.stderr).toBe(0)
  }

  it('permanently deletes just one unused Note attachment and removes its identity with confirmation', async () => {
    await initRepo(root)
    const { image, id } = await recycleNoteImage()
    const other = await recycleNoteImage()
    expect((await purge(id, false)).status).toBe(400)
    expect((await purge(randomUUID())).status).toBe(404)
    expect(new AttachmentTrash(db, root).list().total).toBe(2)
    const deleted = await purge(id)
    expect(deleted.ok, await deleted.clone().text()).toBe(true)
    expect(new AttachmentTrash(db, root).list().items).toMatchObject([{ id: other.id }])
    expect(db.prepare('SELECT 1 FROM note_image_identity WHERE path = ?').get(image)).toBeUndefined()
    await expect(fs.access(path.join(root, '.nuvyn', 'attachment-trash', id + '.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await new AttachmentTrash(db, root).read(image)).toBeNull()
    expect((await jsonRequest('/api/attachments/trash/restore', { id })).status).toBe(404)
  })

  it('does not unlink a replaced trash file even without Git or current references', async () => {
    const { id } = await recycleNoteImage()
    const filename = path.join(root, '.nuvyn', 'attachment-trash', id + '.png')
    const replacement = Buffer.from('unrelated replacement')
    await fs.writeFile(filename, replacement)
    const response = await purge(id)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'ATTACHMENT_TRASH_CONFLICT' })
    expect(await fs.readFile(filename)).toEqual(replacement)
    expect(new AttachmentTrash(db, root).list().items).toMatchObject([{ id, state: 'trashed' }])
  })

  async function gitFixture(...args: string[]): Promise<string> {
    const result = await git(root, ['-c', 'core.autocrlf=false', ...args])
    expect(result.status, result.stderr).toBe(0)
    return result.stdout.trim()
  }

  it.each(['history', 'index', 'reflog', 'uninitialized', 'unreadable'] as const)(
    'protects current Note links to both image kinds but does not require Git: %s', async mode => {
      const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
      try {
        const note = await recycleNoteImage()
        const { id: assetId } = await boardImage()
        const preview = await boardPreview(assetId)
        expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).ok).toBe(true)
        const trash = new AttachmentTrash(db, root)
        const board = trash.list(assetId).items[0]!
        const file = 'inbox/references.md'
        const filename = path.join(root, file)
        const links = `[Note image](@/${note.image})\n![Board image](/api/assets/${assetId})\n`
        if (mode !== 'uninitialized') await initRepo(root)
        if (mode === 'reflog') {
          await gitFixture('config', 'core.logAllRefUpdates', 'true')
          await fs.writeFile(filename, '# No references\n')
          await gitFixture('add', file)
          await commitFixture('Initial note')
        }
        await fs.writeFile(filename, links)
        let historicalCommit: string | undefined
        if (mode === 'history' || mode === 'reflog' || mode === 'index' || mode === 'unreadable') {
          await gitFixture('add', file)
          if (mode !== 'index') {
            await commitFixture('Saved attachment references')
            historicalCommit = await gitFixture('rev-parse', 'HEAD')
          }
        }
        for (const entry of [note.id, board.id]) {
          const live = await purge(entry)
          expect(live.status, await live.clone().text()).toBe(409)
          expect(await live.json()).toMatchObject({ code: 'ATTACHMENT_TRASH_IN_USE' })
        }
        if (mode === 'reflog') {
          await gitFixture('reset', '--hard', 'HEAD^')
          expect(await gitFixture('log', '--all', '--format=%H')).not.toContain(historicalCommit)
          expect(await gitFixture('reflog', '--format=%H')).toContain(historicalCommit)
        }
        await fs.writeFile(filename, '# No references\n')
        if (mode === 'history') {
          await gitFixture('add', file)
          await commitFixture('Remove current references')
        }
        if (mode === 'index') expect(await gitFixture('show', `:${file}`)).toContain(assetId)
        if (mode === 'unreadable') {
          await fs.writeFile(path.join(root, '.git', 'HEAD'), 'not a readable Git HEAD\n')
          expect((await git(root, ['log', '-1'])).status).not.toBe(0)
        }
        for (const entry of [note.id, board.id]) {
          const result = await purge(entry)
          expect(result.status, await result.clone().text()).toBe(200)
        }
        expect(trash.list().total).toBe(0)
        expect(await trash.read(note.image)).toBeNull()
        expect(createAssetService(db).getAssetMetadata(assetId)).toBeNull()
        if (mode === 'history') {
          // The old Markdown is still restorable even though its images are gone.
          await gitFixture('restore', '--source', historicalCommit!, '--', file)
          expect(await fs.readFile(filename, 'utf8')).toBe(links)
        }
      } finally { data.mockRestore() }
    },
  )

  it('refuses purge when the current reference scan is incomplete, even without Git', async () => {
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const note = await recycleNoteImage()
      const { id: assetId } = await boardImage()
      const preview = await boardPreview(assetId)
      expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).ok).toBe(true)
      const trash = new AttachmentTrash(db, root)
      const board = trash.list(assetId).items[0]!
      await fs.writeFile(path.join(root, 'inbox', 'incomplete.md'), '<!--@include: ./absent.md-->')
      for (const entry of [note.id, board.id]) {
        const incomplete = await purge(entry)
        expect(incomplete.status).toBe(409)
        expect(await incomplete.json()).toMatchObject({ code: 'ATTACHMENT_TRASH_REFERENCES_UNVERIFIED' })
      }
      expect(trash.list().total).toBe(2)
    } finally { data.mockRestore() }
  })

  it('protects a recycled Board image cited in a Note, then durably releases its storage after the reference is removed', async () => {
    await initRepo(root)
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const { id } = await boardImage()
      const preview = await boardPreview(id)
      expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).status).toBe(200)
      const { id: marker } = new AttachmentTrash(db, root).list().items[0]!
      const note = path.join(root, 'inbox', 'board-image.md')
      await fs.writeFile(note, `![Board image](/api/assets/${id})`)
      const retained = await purge(marker)
      expect(retained.status, await retained.clone().text()).toBe(409)
      expect(await retained.json()).toMatchObject({ code: 'ATTACHMENT_TRASH_IN_USE' })
      await fs.rm(note)
      const result = await purge(marker)
      expect(result.status, await result.clone().text()).toBe(200)
      expect(new AttachmentTrash(db, root).list().total).toBe(0)
      expect(createAssetService(db).getAssetMetadata(id)).toBeNull()
      await expect(fs.access(path.join(root, 'data', 'assets', id))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(db.prepare('SELECT count(*) AS count FROM asset_cleanup_journal').get()).toEqual({ count: 0 })
    } finally { data.mockRestore() }
  })

  async function emptyPreview(): Promise<{ token: string; count: number; readyCount: number }> {
    const response = await jsonRequest(ATTACHMENT_TRASH_EMPTY_PREVIEW_PATH, {})
    expect(response.status, await response.clone().text()).toBe(200)
    return response.json()
  }

  function emptyBatch(token: string, batch = 0) {
    return jsonRequest(ATTACHMENT_TRASH_EMPTY_PATH, { token, batch, confirm: true })
  }

  async function emptyThroughEnd(token: string): Promise<AttachmentTrashEmptyBatch> {
    let batch = 0
    while (true) {
      const response = await emptyBatch(token, batch)
      expect(response.status, await response.clone().text()).toBe(200)
      const receipt = await response.json() as AttachmentTrashEmptyBatch
      if (receipt.nextBatch === null) return receipt
      expect(receipt.nextBatch).toBe(++batch)
    }
  }

  function seedBlockedTrash(count: number) {
    const add = db.prepare(`INSERT INTO attachment_trash
      (id, vault_key, path, resource_id, mime_type, byte_size, sha256, dev, ino, mtime, recycled_at, state)
      VALUES (?, ?, ?, ?, 'image/png', 1, 'fixture', '0', '0', '0', 0, 'blocked')`)
    const vault = attachmentVaultKey(root)
    db.transaction(() => {
      for (let i = 0; i < count; i++) {
        const id = `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
        add.run(id, vault, `attachments/images/${id}.png`, id)
      }
    })()
  }

  it.each([999, 1000, 1001])('captures %i entries without a user-facing limit and advances bounded receipts', async count => {
    seedBlockedTrash(count - 1)
    const note = await recycleNoteImage()
    const plan = await emptyPreview()
    expect(plan).toMatchObject({ count, readyCount: 1 })
    expect((await emptyBatch(plan.token, 1)).status).toBe(409)
    const first = await emptyBatch(plan.token)
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ deleted: 0, retained: 0, skipped: 32, failed: 0, pending: 0, remaining: count - 32, nextBatch: 1 })
    const replay = await emptyBatch(plan.token)
    expect(await replay.json()).toMatchObject({ skipped: 32, nextBatch: 1 })
    for (let batch = 1; batch < Math.ceil(count / 32); batch++) {
      const response = await emptyBatch(plan.token, batch)
      expect(response.ok, await response.clone().text()).toBe(true)
      const expected = Math.min((batch + 1) * 32, count)
      expect(await response.json()).toMatchObject({
        deleted: expected === count ? 1 : 0, skipped: Math.min(expected, count - 1),
        remaining: count - expected, nextBatch: expected < count ? batch + 1 : null,
      })
    }
    expect(db.prepare('SELECT count(*) AS n FROM temp.attachment_empty_snapshot').get()).toEqual({ n: 0 })
    const trash = new AttachmentTrash(db, root)
    expect(trash.list().overallTotal).toBe(count - 1)
    expect(await trash.read(note.image)).toBeNull()
  })

  it('keeps a fixed mixed cohort across batches, rechecks references, and rejects changes to its authorization', async () => {
    const getData = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      seedBlockedTrash(32)
      const note = await recycleNoteImage()
      const stale = await recycleNoteImage()
      const { id: boardId } = await boardImage()
      const preview = await boardPreview(boardId)
      expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).ok).toBe(true)
      const plan = await emptyPreview()
      expect(plan).toMatchObject({ count: 35, readyCount: 3 })
      const other = createSession(db, auth.userId, { now: Date.now() })
      const cookie = `${auth.runtime.config.cookie.name}=${other.rawToken}`
      expect((await app.fetch(authenticatedRequest({ cookie }, ATTACHMENT_TRASH_EMPTY_PATH, {
        method: 'POST', origin: auth.runtime.config.publicOrigin, body: { token: plan.token, batch: 0, confirm: true },
      }))).status).toBe(409)
      const writer = instanceWriteBarrier.enterRequest()!
      const pending = emptyBatch(plan.token)
      try {
        await vi.waitFor(async () => {
          expect((await app.fetch(authenticatedRequest(auth, '/api/posts'))).status).toBe(503)
        })
        expect((await emptyBatch(plan.token)).status).toBe(409)
      } finally { writer.release() }
      const first = await pending
      expect(await first.json()).toMatchObject({ skipped: 32, remaining: 3, nextBatch: 1 })

      // Simulate a concurrent change between requests, when normal writes are admitted.
      const late = await recycleNoteImage()
      expect((await jsonRequest('/api/attachments/trash/restore', { id: stale.id })).ok).toBe(true)
      const checks = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: stale.image } })
      const restored = await jsonRequest('/api/attachments/quarantine', { token: (await checks.json()).quarantineToken })
      expect(restored.ok, await restored.clone().text()).toBe(true)
      const { id: latest } = await restored.json()
      await fs.writeFile(path.join(root, 'inbox/new-board-link.md'), `![Board image](/api/assets/${boardId})`)
      const freeze = instanceWriteBarrier.freeze(new AbortController().signal, async () => {
        expect((await emptyBatch(plan.token, 1)).status).toBe(503)
      })
      await freeze
      const finished = await emptyBatch(plan.token, 1)
      expect(finished.status, await finished.clone().text()).toBe(200)
      expect(await finished.json()).toEqual({ deleted: 1, retained: 1, skipped: 33, failed: 0, pending: 0, remaining: 0, nextBatch: null })
      const trash = new AttachmentTrash(db, root)
      expect(await trash.read(note.image)).toBeNull()
      expect(await trash.read(late.image)).not.toBeNull()
      expect(trash.list(stale.image).items).toMatchObject([{ id: latest }])
      expect(createAssetService(db).getAssetMetadata(boardId)).not.toBeNull()
      expect(await (await emptyBatch(plan.token, 1)).json()).toMatchObject({ deleted: 1, remaining: 0 })
      expect((await emptyBatch(plan.token, 2)).status).toBe(409)
    } finally { getData.mockRestore() }
  })

  it('never continues an approved but expired plan after the first batch', async () => {
    seedBlockedTrash(32)
    const item = await recycleNoteImage()
    const plan = await emptyPreview()
    expect(await (await emptyBatch(plan.token)).json()).toMatchObject({ nextBatch: 1, remaining: 1 })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * 60_000 + 1)
    try { expect((await emptyBatch(plan.token, 1)).status).toBe(409) } finally { clock.mockRestore() }
    expect(await new AttachmentTrash(db, root).read(item.image)).not.toBeNull()
  })

  it('records the committed deletion but stops the rest of a disconnected batch', async () => {
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    const controller = new AbortController()
    const remove = AssetStorage.prototype.removeAssetBinary
    const deleting = vi.spyOn(AssetStorage.prototype, 'removeAssetBinary').mockImplementation(async function (this: AssetStorage, id, expected) {
      const result = await remove.call(this, id, expected)
      controller.abort()
      return result
    })
    try {
      const assets = [await boardImage(), await boardImage()]
      for (const item of assets) {
        const preview = await boardPreview(item.id)
        expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).ok).toBe(true)
      }
      const plan = await emptyPreview()
      const request = authenticatedRequest(auth, ATTACHMENT_TRASH_EMPTY_PATH, {
        method: 'POST', origin: auth.runtime.config.publicOrigin, body: { token: plan.token, confirm: true, batch: 0 },
      })
      const first = await app.fetch(new Request(request, { signal: controller.signal }))
      expect(first.status, await first.clone().text()).toBe(200)
      const receipt = { deleted: 1, retained: 0, skipped: 0, failed: 0, pending: 0, remaining: 1, nextBatch: null }
      expect(await first.json()).toEqual(receipt)
      expect(await (await emptyBatch(plan.token)).json()).toEqual(receipt)
      expect((await emptyBatch(plan.token, 1)).status).toBe(409)
      expect(deleting).toHaveBeenCalledTimes(1)
      expect(new AttachmentTrash(db, root).list().total).toBe(1)
    } finally { deleting.mockRestore(); data.mockRestore() }
  })

  it('does not advance expired or aborted empty requests', async () => {
    const item = await recycleNoteImage()
    const expired = await emptyPreview()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_001)
    try { expect((await emptyBatch(expired.token)).status).toBe(409) } finally { clock.mockRestore() }
    const plan = await emptyPreview()
    const controller = new AbortController()
    controller.abort()
    const request = authenticatedRequest(auth, ATTACHMENT_TRASH_EMPTY_PATH, {
      method: 'POST', origin: auth.runtime.config.publicOrigin, body: { token: plan.token, confirm: true, batch: 0 },
    })
    expect((await app.fetch(new Request(request, { signal: controller.signal }))).ok).toBe(false)
    expect(new AttachmentTrash(db, root).list().items).toMatchObject([{ id: item.id }])
  })

  it('empties all pages of a mixed trash snapshot, but protects a new reference and skips restored or newly recycled records', async () => {
    await initRepo(root)
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const notes = []
      for (let i = 0; i < 31; i++) notes.push(await recycleNoteImage())
      const { id: assetId } = await boardImage()
      const preview = await boardPreview(assetId)
      expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).ok).toBe(true)
      const trash = new AttachmentTrash(db, root)
      expect(trash.list('does-not-match')).toMatchObject({ total: 0, overallTotal: 32 })
      expect(trash.list().items).toHaveLength(30)
      const plan = await emptyPreview()
      expect(plan).toMatchObject({ count: 32, readyCount: 32 })

      // A selection change after confirmation must never target a newer entry.
      const stale = notes[0]!
      expect((await jsonRequest('/api/attachments/trash/restore', { id: stale.id })).ok).toBe(true)
      const recheck = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: stale.image } })
      const recreated = await jsonRequest('/api/attachments/quarantine', { token: (await recheck.json()).quarantineToken })
      expect(recreated.ok, await recreated.clone().text()).toBe(true)
      const { id: newEntry } = await recreated.json()
      const kept = notes[1]!
      await fs.writeFile(path.join(root, 'inbox/late-reference.md'), `![Image](@/${kept.image})`)
      const late = await recycleNoteImage()
      const denied = await jsonRequest(ATTACHMENT_TRASH_EMPTY_PATH, { token: plan.token, batch: 0, confirm: false })
      expect(denied.status).toBe(400)

      const result = await emptyThroughEnd(plan.token)
      expect(result).toEqual({ deleted: 30, retained: 1, skipped: 1, failed: 0, pending: 0, remaining: 0, nextBatch: null })
      expect(new Set(trash.list().items.map(item => item.id))).toEqual(new Set([newEntry, kept.id, late.id]))
      expect(createAssetService(db).getAssetMetadata(assetId)).toBeNull()
      expect(await trash.read(kept.image)).not.toBeNull()
      expect((await emptyBatch(plan.token, 99)).status).toBe(409)
    } finally { data.mockRestore() }
  })

  it('empties historically referenced Note and Board images while keeping those referenced by current content', async () => {
    await initRepo(root)
    const data = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const historical = await recycleNoteImage()
      const current = await recycleNoteImage()
      const { id: assetId } = await boardImage()
      const preview = await boardPreview(assetId)
      expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).ok).toBe(true)
      const file = 'inbox/references.md'
      await fs.writeFile(path.join(root, file), `![Note](@/${historical.image})\n![Board](/api/assets/${assetId})\n`)
      await gitFixture('add', file)
      await commitFixture('References to both image kinds')
      await fs.writeFile(path.join(root, file), `![Current](@/${current.image})\n`)
      const { token } = await emptyPreview()
      expect(await emptyThroughEnd(token)).toEqual({ deleted: 2, retained: 1, skipped: 0, failed: 0, pending: 0, remaining: 0, nextBatch: null })
      expect(new AttachmentTrash(db, root).list().items).toMatchObject([{ id: current.id }])
      expect(createAssetService(db).getAssetMetadata(assetId)).toBeNull()
    } finally { data.mockRestore() }
  })

  it('counts incomplete scans as protected instead of claiming the bin was cleared', async () => {
    await initRepo(root)
    const item = await recycleNoteImage()
    const plan = await emptyPreview()
    await fs.writeFile(path.join(root, 'inbox/incomplete.md'), '<!--@include: ./missing.md-->')
    expect(await emptyThroughEnd(plan.token)).toEqual({ deleted: 0, retained: 1, skipped: 0, failed: 0, pending: 0, remaining: 0, nextBatch: null })
    expect(new AttachmentTrash(db, root).list().items).toMatchObject([{ id: item.id }])
  })

  it('reports committed physical cleanup failures as pending, and lets the existing journal complete them', async () => {
    await initRepo(root)
    const fixture = vi.spyOn(database, 'getDataDir').mockReturnValue(path.join(root, 'data'))
    try {
      const { id, bytes } = await boardImage()
      const note = await recycleNoteImage()
      const preview = await boardPreview(id)
      expect((await jsonRequest(BOARD_ATTACHMENT_QUARANTINE_PATH, { token: preview.quarantineToken })).ok).toBe(true)
      const plan = await emptyPreview()
      const failing = vi.spyOn(AssetStorage.prototype, 'removeAssetBinary').mockRejectedValueOnce(new Error('fixture I/O failure'))
      try {
        expect(await emptyThroughEnd(plan.token)).toEqual({ deleted: 1, retained: 0, skipped: 0, failed: 0, pending: 1, remaining: 0, nextBatch: null })
        expect(await new AttachmentTrash(db, root).read(note.image)).toBeNull()
        expect(await fs.readFile(path.join(root, 'data', 'assets', id))).toEqual(bytes)
        expect(db.prepare('SELECT asset_id FROM asset_cleanup_journal').all()).toEqual([{ asset_id: id }])
        const catalog = await app.fetch(authenticatedRequest(auth, '/api/attachments?workspace=board'))
        expect(await catalog.json()).toMatchObject({ total: 0 })
      } finally { failing.mockRestore() }
      expect(await createAssetService(db).reconcilePendingAssetDeletions()).toMatchObject([{ assetId: id, physicalDeleted: true }])
      expect(db.prepare('SELECT asset_id FROM asset_cleanup_journal').all()).toEqual([])
    } finally { fixture.mockRestore() }
  })

  const noteRoute = '/api/posts/inbox/to-delete'

  async function writeNote(raw: string): Promise<void> {
    await fs.writeFile(path.join(root, 'inbox/to-delete.md'), raw)
  }

  async function deletePreview(): Promise<NoteDeletePreview> {
    const response = await app.fetch(authenticatedRequest(auth, noteRoute + '?deletePreview=1'))
    expect(response.status, await response.clone().text()).toBe(200)
    return response.json()
  }

  function deleteNote(revision: string, cleanup: boolean) {
    const request = authenticatedRequest(auth, noteRoute, { method: 'DELETE', origin: auth.runtime.config.publicOrigin })
    request.headers.set(NOTE_DELETE_REVISION_HEADER, revision)
    if (cleanup) request.headers.set(NOTE_DELETE_ATTACHMENTS_HEADER, '1')
    return app.fetch(request)
  }

  it('does not clean attachments by default or while only preparing a confirmation', async () => {
    const image = await managedImage()
    await writeNote(`![Image](@/${image})`)
    const preview = await deletePreview()
    expect(preview.hasAttachments).toBe(true)
    await expect(fs.access(path.join(root, 'inbox/to-delete.md'))).resolves.toBeUndefined()
    const response = await deleteNote(preview.revision, false)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    await expect(fs.access(path.join(root, image))).resolves.toBeUndefined()
    expect(new AttachmentTrash(db, root).list().total).toBe(0)
  })

  it('recycles only the unique eligible images and can restore them from the existing bin', async () => {
    const [own, shared, linked, unrelated] = await Promise.all([managedImage(), managedImage(), managedImage(), managedImage()])
    await writeNote(`![Own](@/${own}) ![Same](@/${own}) ![Shared](@/${shared}) ![Linked](@/${linked})

![Remote](https://example.test/image.png) ![Board](board:${randomUUID()})`)
    const preview = await deletePreview()
    // The reference did not exist when the user opened the confirmation.
    await fs.writeFile(path.join(root, 'inbox/other.md'), `![Shared](@/${shared}) [Open](@/${linked})`)
    const response = await deleteNote(preview.revision, true)
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await response.json()).toEqual({ ok: true, attachments: { recycled: 1, retained: 2, failed: 0 } })
    await expect(fs.access(path.join(root, own))).rejects.toMatchObject({ code: 'ENOENT' })
    for (const image of [shared, linked, unrelated]) await expect(fs.access(path.join(root, image))).resolves.toBeUndefined()
    const trash = new AttachmentTrash(db, root).list()
    expect(trash.items).toMatchObject([{ path: own, state: 'trashed' }])
    expect((await jsonRequest('/api/attachments/trash/restore', { id: trash.items[0]!.id })).status).toBe(200)
    await expect(fs.access(path.join(root, own))).resolves.toBeUndefined()
  })

  it('rejects stale content and a byte-identical replacement without touching any attachments', async () => {
    const image = await managedImage()
    const raw = `![Image](@/${image})`
    await writeNote(raw)
    const preview = await deletePreview()
    await writeNote(raw + '\nChanged')
    expect(await (await deleteNote(preview.revision, true)).json()).toMatchObject({ code: 'NOTE_DELETE_STALE' })
    const newPreview = await deletePreview()
    await fs.rename(path.join(root, 'inbox/to-delete.md'), path.join(root, 'inbox/previous.md'))
    await writeNote(raw + '\nChanged')
    expect((await deleteNote(newPreview.revision, true)).status).toBe(409)
    await expect(fs.access(path.join(root, image))).resolves.toBeUndefined()
    expect(new AttachmentTrash(db, root).list().total).toBe(0)
  })

  it('keeps every candidate on an incomplete reference scan and hides the option for unsupported-only notes', async () => {
    await writeNote(`![Remote](https://example.test/image.png) ![Board](board:${randomUUID()})`)
    expect((await deletePreview()).hasAttachments).toBe(false)
    const image = await managedImage()
    await writeNote(`![Image](@/${image})`)
    await fs.writeFile(path.join(root, 'inbox/incomplete.md'), '<!--@include: ./missing.md-->')
    const response = await deleteNote((await deletePreview()).revision, true)
    expect(await response.json()).toMatchObject({ ok: true, attachments: { recycled: 0, retained: 1, failed: 0 } })
    await expect(fs.access(path.join(root, image))).resolves.toBeUndefined()
  })

  it('waits for an admitted writer and rejects new application writes until recycling is done', async () => {
    const image = await managedImage()
    await writeNote(`![Image](@/${image})`)
    const { revision } = await deletePreview()
    const writer = instanceWriteBarrier.enterRequest()!
    const deleting = deleteNote(revision, true)
    try {
      // The independent route must reject new requests rather than queuing
      // behind the already admitted writer and letting a late write race it.
      await vi.waitFor(async () => {
        const reading = await app.fetch(authenticatedRequest(auth, '/api/posts'))
        expect(reading.status).toBe(503)
      })
      await fs.writeFile(path.join(root, 'inbox/concurrent.md'), `![Shared](@/${image})`)
    } finally { writer.release() }
    expect(await (await deleting).json()).toMatchObject({ attachments: { recycled: 0, retained: 1 } })
  })

  it('does not clean attachments if the Note deletion rolls back', async () => {
    const image = await managedImage()
    await writeNote(`![Image](@/${image})`)
    const { revision } = await deletePreview()
    const unlink = fs.unlink
    let failed = false
    const spy = vi.spyOn(fs, 'unlink').mockImplementation(async (candidate) => {
      if (!failed && String(candidate).includes('delete-inflight')) {
        failed = true
        throw new Error('Note unlink failed')
      }
      return unlink(candidate)
    })
    try {
      expect((await deleteNote(revision, true)).status).toBe(500)
      expect(failed).toBe(true)
      await expect(fs.access(path.join(root, 'inbox/to-delete.md'))).resolves.toBeUndefined()
      await expect(fs.access(path.join(root, image))).resolves.toBeUndefined()
      expect(new AttachmentTrash(db, root).list().total).toBe(0)
    } finally { spy.mockRestore() }
  })

  it('reports a failed trash operation separately from the completed Note deletion', async () => {
    const [own, failure] = await Promise.all([managedImage(), managedImage()])
    await writeNote(`![Image](@/${own}) ![Other](@/${failure})`)
    const spy = vi.spyOn(AttachmentTrash.prototype, 'quarantine').mockRejectedValueOnce(new Error('could not move file'))
    try {
      const response = await deleteNote((await deletePreview()).revision, true)
      expect(await response.json()).toMatchObject({ ok: true, attachments: { recycled: 1, retained: 0, failed: 1 } })
      await expect(fs.access(path.join(root, own))).resolves.toBeUndefined()
      await expect(fs.access(path.join(root, 'inbox/to-delete.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { spy.mockRestore() }
  })

  async function importedBundleSvg() {
    const { buildFolderBundle } = await import('../../src/lib/markdownBundle')
    const { planNoteBundle } = await import('../noteBundlePlan.js')
    const { executeNoteBundle } = await import('../noteImportTransaction.js')
    const signal = new AbortController().signal
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>')
    const folder = 'inbox/project'
    const resourcePath = folder + '/assets/old.svg'
    const notePath = folder + '/guide.md'
    const bundle = await buildFolderBundle({
      sourceFolder: folder, directories: [folder, folder + '/assets'],
      documents: [{ path: notePath, raw: '![Original](./assets/old.svg)' }],
      resources: [{ path: resourcePath, kind: 'image' }], notePaths: [notePath.slice(0, -3)], excludedFiles: [],
    }, { notePaths: [], read: async () => ({ content: svg, verify: async () => true }),
      board: async () => { throw Error('Unexpected board') } }, signal)
    const plan = await planNoteBundle(root, db, 'inbox', 'keep-both', bundle.zip, randomUUID(), [], signal)
    await executeNoteBundle(root, db, plan, 'bundle-trash-test', 1, Date.now() + 45_000)
    expect(db.prepare('SELECT kind,sha256 FROM note_bundle_entries WHERE path=?').get(resourcePath))
      .toEqual({ kind: 'project-image', sha256: createHash('sha256').update(await fs.readFile(path.join(root, resourcePath))).digest('hex') })
    const registration = db.prepare('SELECT * FROM note_bundle_entries WHERE path=?').get(resourcePath)
    const bytes = await fs.readFile(path.join(root, resourcePath))
    const check = () => jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: resourcePath } }).then(r => r.json())
    const replace = async () => {
      const newImage = await managedImage()
      await fs.writeFile(path.join(root, notePath), `![Replacement](@/${newImage})`)
    }
    return { resourcePath, notePath, bytes, registration, check, replace }
  }

  it('recycles a registered folder Bundle SVG after the current Note replaces it', async () => {
    const { resourcePath, notePath, bytes, registration, check, replace } = await importedBundleSvg()
    const fullPath = path.join(root, resourcePath)
    const registered = () => db.prepare('SELECT * FROM note_bundle_entries WHERE path=?').get(resourcePath)
    const catalog = () => app.fetch(authenticatedRequest(auth, '/api/attachments?search=old.svg')).then(r => r.json())
    await initRepo(root)
    await gitFixture('add', notePath)
    await commitFixture('Original SVG reference')
    expect(await check()).toMatchObject({ quarantineAllowed: false, quarantineReason: 'in-use' })
    expect(await catalog()).toMatchObject({ items: [{ key: { path: resourcePath }, bundleImage: true, referenceStatus: 'referenced' }] })
    await replace()
    await gitFixture('add', notePath)
    await commitFixture('Replace SVG')
    const other = path.join(root, 'inbox/other.md')
    for (const raw of [`![Other](@/${resourcePath})`, `[Link](@/${resourcePath.toUpperCase()})`,
      `<img src="/api/markdown-resources?kind=image&amp;path=${encodeURIComponent(resourcePath)}">`]) {
      await fs.writeFile(other, raw)
      expect(await check()).toMatchObject({ quarantineAllowed: false, quarantineReason: 'in-use' })
    }
    await fs.unlink(other)
    const prepared = await check()
    expect(prepared, JSON.stringify(prepared)).toMatchObject({ quarantineAllowed: true, currentFinding: 'no-current-reference', stale: false })
    expect(await catalog()).toMatchObject({ items: [{ key: { path: resourcePath }, bundleImage: true, referenceStatus: 'unreferenced' }] })
    const moved = await jsonRequest('/api/attachments/quarantine', { token: prepared.quarantineToken })
    expect(moved.status, await moved.clone().text()).toBe(200)
    const { id } = await moved.json()
    expect(registered()).toBeUndefined()
    expect(await catalog()).toMatchObject({ total: 0 })
    await expect(fs.access(fullPath)).rejects.toMatchObject({ code: 'ENOENT' })
    const historical = await app.fetch(authenticatedRequest(auth, '/api/markdown-resources?kind=image&bundle=1&path=' + encodeURIComponent(resourcePath)))
    expect(historical.status).toBe(200)
    expect(Buffer.from(await historical.arrayBuffer())).toEqual(bytes)
    // A newly added live reference still protects the recycled binary.
    await fs.writeFile(other, `![Other](@/${resourcePath})`)
    expect((await purge(id)).status).toBe(409)
    await fs.unlink(other)
    expect((await jsonRequest('/api/attachments/trash/restore', { id })).status).toBe(200)
    expect(registered()).toEqual(registration)
    expect(await fs.readFile(fullPath)).toEqual(bytes)
    const again = await check()
    const second = await jsonRequest('/api/attachments/quarantine', { token: again.quarantineToken })
    expect(second.status, await second.clone().text()).toBe(200)
    const secondId = (await second.json()).id
    const purged = await purge(secondId)
    expect(purged.status, await purged.clone().text()).toBe(200)
    expect(registered()).toBeUndefined()
    expect(await catalog()).toMatchObject({ total: 0 })
    expect(new AttachmentTrash(db, root).list().total).toBe(0)
    expect(await new AttachmentTrash(db, root).read(resourcePath)).toBeNull()
    expect(await gitFixture('show', 'HEAD^:' + notePath)).toContain('old.svg')
  })

  it('recovers a partial Bundle reference index and refuses missing or changed ownership and bytes', async () => {
    const { resourcePath, bytes, registration, check, replace } = await importedBundleSvg()
    await replace()
    const incomplete = path.join(root, 'inbox/incomplete.md')
    await fs.writeFile(incomplete, '<!--@include: ./missing.md-->')
    let now = 100
    const index = new AttachmentReferenceIndex(db, { root: () => root, now: () => now })
    __setAttachmentReferenceIndexForRoutesTesting(index)
    await index.refresh()
    expect(index.getStatus().state).toBe('partial')
    expect(await check()).toMatchObject({ quarantineAllowed: false, quarantineReason: 'index-unverified' })
    await fs.unlink(incomplete)
    now += 5_001
    expect(await check()).toMatchObject({ quarantineAllowed: true })
    const refresh = vi.spyOn(index as unknown as { buildSnapshot: (signal: AbortSignal) => Promise<unknown> }, 'buildSnapshot')
      .mockRejectedValueOnce(new Error('failed refresh'))
    await expect(index.refresh()).rejects.toThrow('Attachment reference scan failed')
    expect(index.getStatus().state).toBe('stale')
    now += 5_001
    const prepared = await check()
    expect(prepared).toMatchObject({ quarantineAllowed: true, stale: false })
    refresh.mockRestore()
    const name = path.join(root, resourcePath)
    await fs.writeFile(name, Buffer.concat([bytes, Buffer.from(' ')]))
    expect((await jsonRequest('/api/attachments/quarantine', { token: prepared.quarantineToken })).status).toBe(409)
    expect(await check()).toMatchObject({ quarantineAllowed: false, quarantineReason: 'identity-changed' })
    await fs.writeFile(name, bytes)
    const fresh = await check()
    expect(fresh.quarantineAllowed).toBe(true)
    db.prepare('UPDATE note_bundle_entries SET import_id=? WHERE path=?').run(randomUUID(), resourcePath)
    expect((await jsonRequest('/api/attachments/quarantine', { token: fresh.quarantineToken })).status).toBe(409)
    db.prepare('DELETE FROM note_bundle_entries WHERE path=?').run(resourcePath)
    expect(await check()).toMatchObject({ quarantineAllowed: false, quarantineReason: 'unsupported' })
    expect(await fs.readFile(name)).toEqual(bytes)
    expect(registration).toBeTruthy()
  })

  it('still recycles an ordinary uploaded SVG after replacement', async () => {
    const form = new FormData()
    form.set('image', new Blob(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'], { type: 'image/svg+xml' }), 'old.svg')
    const uploaded = await app.fetch(withAuthCookie(auth, new Request(auth.runtime.config.publicOrigin + '/api/note/images',
      { method: 'POST', body: form, headers: { Origin: auth.runtime.config.publicOrigin } })))
    expect(uploaded.status, await uploaded.clone().text()).toBe(201)
    const { path: imagePath } = await uploaded.json()
    const file = path.join(root, 'inbox/replace.md')
    await fs.writeFile(file, `![Old](@/${imagePath})`)
    const check = () => jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: imagePath } }).then(r => r.json())
    expect(await check()).toMatchObject({ quarantineAllowed: false, quarantineReason: 'in-use' })
    await fs.writeFile(file, `![New](@/${await managedImage()})`)
    const preview = await check()
    expect(preview.quarantineAllowed).toBe(true)
    const moved = await jsonRequest('/api/attachments/quarantine', { token: preview.quarantineToken })
    expect(moved.status, await moved.clone().text()).toBe(200)
  })

  it('recycles and restores managed Note images via authenticated endpoints without breaking historical reads', async () => {
    const resourcePath = await managedImage()
    const preflight = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: resourcePath } })
    expect(preflight.status).toBe(200)
    const preview = await preflight.json() as { quarantineAllowed: boolean; quarantineToken: string; deletionAllowed: boolean }
    expect(preview).toMatchObject({ quarantineAllowed: true, deletionAllowed: false })
    const recycled = await jsonRequest('/api/attachments/quarantine', { token: preview.quarantineToken })
    expect(recycled.status, await recycled.clone().text()).toBe(200)
    const item = await recycled.json() as { id: string }
    const duplicate = await jsonRequest('/api/attachments/quarantine', { token: preview.quarantineToken })
    expect(duplicate.ok).toBe(false)
    const fallback = await app.fetch(authenticatedRequest(auth, `/api/markdown-resources?kind=image&path=${resourcePath}`))
    expect(fallback.status).toBe(200)
    const exportResult = await app.fetch(authenticatedRequest(auth,
      `/api/markdown-resources?kind=image&path=${resourcePath}&bundle=1`,
    ))
    expect(exportResult.status).toBe(200)
    const bytes = Buffer.from(await exportResult.arrayBuffer())
    expect(bytes).toEqual(Buffer.from(await fallback.arrayBuffer()))
    expect(exportResult.headers.get('X-Nuvyn-Resource-SHA256')).toBe(createHash('sha256').update(bytes).digest('hex'))
    const trash = await app.fetch(authenticatedRequest(auth, '/api/attachments/trash'))
    expect(await trash.json()).toMatchObject({ total: 1, items: [{ id: item.id, path: resourcePath, state: 'trashed' }] })
    const restore = await jsonRequest('/api/attachments/trash/restore', { id: item.id })
    expect(restore.status, await restore.clone().text()).toBe(200)
    expect((await app.fetch(authenticatedRequest(auth, '/api/attachments/trash')).then((res) => res.json()))).toMatchObject({ total: 0 })
  })
  it('recycles a new unreferenced managed image even when a different image and Board embed are missing', async () => {
    const resourcePath = await managedImage()
    const missingImage = 'inbox/removed-folder/missing-image.png'
    const missingBoard = randomUUID()
    await fs.writeFile(path.join(root, 'inbox/broken-links.md'),
      `![Missing](./removed-folder/missing-image.png)\n\n![Missing Board](board:${missingBoard})`)
    const resource = { kind: 'vault-file', path: resourcePath }
    const preflight = await jsonRequest('/api/attachments/cleanup-preview', { resource })
    const prepared = await preflight.json()
    expect(preflight.status).toBe(200)
    expect(prepared).toMatchObject({ quarantineAllowed: true, currentFinding: 'no-current-reference' })
    const status = await app.fetch(authenticatedRequest(auth, '/api/attachments/references/status'))
    expect(await status.json()).toMatchObject({
      complete: true,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'image-missing', sample: [{ note: 'inbox/broken-links', resource: missingImage }] }),
        expect.objectContaining({ code: 'board-missing', sample: [{ note: 'inbox/broken-links', resource: missingBoard }] }),
      ]),
    })
    const moved = await jsonRequest('/api/attachments/quarantine', { token: prepared.quarantineToken })
    expect(moved.status, await moved.clone().text()).toBe(200)
    const item = await moved.json()
    expect((await jsonRequest('/api/attachments/trash/restore', { id: item.id })).status).toBe(200)
  })

  it('recovers a partial index during preflight without an explicit refresh and still protects unresolved Includes', async () => {
    const resourcePath = await managedImage()
    const owner = path.join(root, 'inbox/ordinary.md')
    await fs.writeFile(owner, '<!--@include: ./later.md-->')
    let now = 100
    const index = new AttachmentReferenceIndex(db, { root: () => root, now: () => now })
    __setAttachmentReferenceIndexForRoutesTesting(index)
    await index.refresh()
    expect(index.getStatus().state).toBe('partial')
    const resource = { kind: 'vault-file', path: resourcePath }
    const check = () => jsonRequest('/api/attachments/cleanup-preview', { resource }).then(result => result.json())
    expect(await check()).toMatchObject({ quarantineAllowed: false, quarantineReason: 'index-unverified' })
    await fs.writeFile(path.join(root, 'inbox/later.md'), '# Available now')
    now += 5_001
    expect(await check()).toMatchObject({ quarantineAllowed: true, currentFinding: 'no-current-reference' })
    expect(index.getStatus().state).toBe('ready')
  })

  it('limits repeated automatic recovery after a failed scan and never issues a token while it is unverified', async () => {
    const resourcePath = await managedImage()
    let now = 100
    const index = new AttachmentReferenceIndex(db, { root: () => root, now: () => now })
    __setAttachmentReferenceIndexForRoutesTesting(index)
    await index.refresh()
    const refresh = vi.spyOn(index as unknown as { buildSnapshot: (signal: AbortSignal) => Promise<unknown> }, 'buildSnapshot')
      .mockRejectedValueOnce(new Error('manual scan failed')).mockRejectedValueOnce(new Error('automatic scan failed'))
    await expect(index.refresh()).rejects.toThrow('Attachment reference scan failed')
    expect(index.getStatus().state).toBe('stale')
    const resource = { kind: 'vault-file', path: resourcePath }
    const check = () => jsonRequest('/api/attachments/cleanup-preview', { resource }).then(result => result.json())
    for (const result of await Promise.all([check(), check()])) {
      expect(result).toMatchObject({ quarantineAllowed: false, quarantineReason: 'index-refresh-failed', stale: true })
      expect(result).not.toHaveProperty('quarantineToken')
    }
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(await fs.readFile(path.join(root, resourcePath))).toHaveLength(8)
    now += 5_001
    expect(await check()).toMatchObject({ quarantineAllowed: true, currentFinding: 'no-current-reference' })
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  it('fails closed when a Note could reference the target but cannot be fully read', async () => {
    const resourcePath = await managedImage()
    await fs.writeFile(path.join(root, 'inbox/too-large.md'), 'x'.repeat(200) + `\n![protected](@/${resourcePath})`)
    const index = new AttachmentReferenceIndex(db, { root: () => root, maxDocumentBytes: 100 })
    __setAttachmentReferenceIndexForRoutesTesting(index)
    const preflight = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: resourcePath } })
    const result = await preflight.json()
    expect(result).toMatchObject({ quarantineAllowed: false, quarantineReason: 'index-unverified', currentFinding: 'unknown' })
    expect(result).not.toHaveProperty('quarantineToken')
    expect(index.getStatus().diagnostics).toContainEqual({ code: 'scan-limit', count: 1, blocking: true, sample: [{ note: 'inbox/too-large' }] })
  })

  it('acknowledges a durable recycle before rebuilding either index', async () => {
    const resourcePath = await managedImage()
    const index = new AttachmentReferenceIndex(db, { root: () => root })
    __setAttachmentReferenceIndexForRoutesTesting(index)
    const resource = { kind: 'vault-file', path: resourcePath }
    const prepared = await jsonRequest('/api/attachments/cleanup-preview', { resource }).then(r => r.json())
    expect(prepared.quarantineAllowed).toBe(true)
    const original = index.refresh.bind(index)
    const refresh = vi.spyOn(index, 'refresh')
    // The first scan is the security recheck. Any subsequent full scan
    // failing must not turn a completed storage move into a failed request.
    refresh.mockImplementationOnce(original).mockRejectedValue(new Error('post-mutation indexing unavailable'))
    const moved = await jsonRequest('/api/attachments/quarantine', { token: prepared.quarantineToken })
    expect(await fs.stat(path.join(root, resourcePath)).catch(error => error.code)).toBe('ENOENT')
    expect(moved.status, await moved.clone().text()).toBe(200)
    expect(refresh).toHaveBeenCalledOnce()
    expect(index.getStatus().state).toBe('pending')
    const active = await app.fetch(authenticatedRequest(auth, `/api/attachments?search=${resourcePath}`))
    expect(await active.json()).toMatchObject({ items: [], total: 0 })
    const item = await moved.json()
    expect((await jsonRequest('/api/attachments/trash/restore', { id: item.id })).status).toBe(200)
    const restored = await app.fetch(authenticatedRequest(auth, `/api/attachments?search=${resourcePath}`))
    expect(await restored.json()).toMatchObject({ total: 1 })
  })

  it('exports exact authenticated resource bytes and verifies the saved fingerprint without a body', async () => {
    const resourcePath = 'inbox/sample.java'
    const original = '\uFEFF// retained\r\nclass Test {}\r\n'
    await fs.writeFile(path.join(root, resourcePath), original)
    const url = '/api/markdown-resources?kind=snippet&path=' + encodeURIComponent(resourcePath) + '&bundle=1'
    expect((await app.fetch(new Request('http://localhost' + url))).status).toBe(401)
    const response = await app.fetch(authenticatedRequest(auth, url))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ content: original })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const expected = createHash('sha256').update(original).digest('hex')
    expect(response.headers.get('X-Nuvyn-Resource-SHA256')).toBe(expected)
    const verify = url + '&verify=' + expected
    const unchanged = await app.fetch(authenticatedRequest(auth, verify))
    expect(unchanged.status).toBe(204)
    expect(await unchanged.text()).toBe('')
    await fs.writeFile(path.join(root, resourcePath), original + 'changed')
    expect((await app.fetch(authenticatedRequest(auth, verify))).status).toBe(409)
    const ordinary = await app.fetch(authenticatedRequest(auth, url.replace('&bundle=1', '')))
    expect(await ordinary.json()).toMatchObject({ content: original.slice(1) + 'changed' })
  })

  it('never serves protected Diary sources in Bundle mode', async () => {
    const response = await app.fetch(authenticatedRequest(auth,
      '/api/markdown-resources?kind=include&path=diary%2F2026-02-01.md&bundle=1',
    ))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'resource-path-rejected' })
  })

  it('rechecks newly added current Note references after preflight and leaves the image active', async () => {
    const resourcePath = await managedImage()
    const prepared = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: resourcePath } })
    const preview = await prepared.json() as { quarantineToken: string }
    await fs.writeFile(path.join(root, 'inbox/current.md'), `# Current\n\n![image](@/${resourcePath})`)
    const result = await jsonRequest('/api/attachments/quarantine', { token: preview.quarantineToken })
    expect(result.status).toBe(409)
    expect(await fs.readFile(path.join(root, resourcePath))).toHaveLength(8)
    const blocked = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'vault-file', path: resourcePath } })
    expect(await blocked.json()).toMatchObject({ quarantineAllowed: false, quarantineReason: 'in-use', currentFinding: 'in-use' })
  })
  it('protects trash endpoints with owner authentication and Origin checks', async () => {
    for (const [route, method] of [['/api/attachments/trash', 'GET'], ['/api/attachments/quarantine', 'POST'], ['/api/attachments/trash/restore', 'POST']]) {
      expect((await app.fetch(new Request(`http://localhost${route}`, { method }))).status).toBe(401)
    }
    const result = await app.fetch(authenticatedRequest(auth, '/api/attachments/quarantine', {
      method: 'POST', origin: 'https://example.invalid', body: { token: 'invalid' },
    }))
    expect(result.status).toBe(403)
  })
  it('requires the existing authenticated owner session for catalog and refresh endpoints', async () => {
    const list = await app.fetch(new Request('http://localhost/api/attachments'))
    const summary = await app.fetch(new Request('http://localhost/api/attachments/summary'))
    const status = await app.fetch(new Request('http://localhost/api/attachments/index-status'))
    const refresh = await app.fetch(new Request('http://localhost/api/attachments/refresh', { method: 'POST' }))
    const referenceStatus = await app.fetch(new Request('http://localhost/api/attachments/references/status'))
    const referenceQuery = await app.fetch(new Request('http://localhost/api/attachments/references/query', { method: 'POST' }))
    const cleanupPreview = await app.fetch(new Request('http://localhost/api/attachments/cleanup-preview', { method: 'POST' }))
    const audit = await app.fetch(new Request('http://localhost/api/attachments/audit'))
    expect([list.status, summary.status, status.status, refresh.status, referenceStatus.status, referenceQuery.status, cleanupPreview.status, audit.status])
      .toEqual([401, 401, 401, 401, 401, 401, 401, 401])

    const allowed = await app.fetch(authenticatedRequest(auth, '/api/attachments/index-status'))
    expect(allowed.status).toBe(200)
  })

  it('returns only bounded attachment operation metadata and rejects invalid audit paths', async () => {
    const resourceId = '550e8400-e29b-41d4-a716-446655440000'
    recordAttachmentOperation(db, {
      operation: 'board-import-from-vault-image',
      resourceType: 'board-asset',
      resourceId,
      sourceWorkspace: 'vault-image',
      sourceResourceId: 'attachments/images/660e8400-e29b-41d4-a716-446655440000.svg',
      targetWorkspace: 'board',
      targetWorkspaceId: resourceId,
      result: 'success',
      occurredAt: 10,
    })
    recordAttachmentOperation(db, {
      operation: 'board-import-from-vault-image',
      resourceType: 'board-asset',
      resourceId,
      sourceWorkspace: 'vault-image',
      sourceResourceId: '/Volumes/private/diary.svg',
      targetWorkspace: 'board',
      targetWorkspaceId: resourceId,
      result: 'success',
      occurredAt: 11,
    })

    const response = await app.fetch(authenticatedRequest(auth, '/api/attachments/audit?limit=10'))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ entries: [{
      operation: 'board-import-from-vault-image',
      resourceId,
      sourceResourceId: 'attachments/images/660e8400-e29b-41d4-a716-446655440000.svg',
      result: 'success',
    }] })
    expect((await app.fetch(authenticatedRequest(auth, '/api/attachments/audit?limit=101'))).status).toBe(400)
  })

  it('returns authenticated reference pages and a read-only risk preflight for a real Vault file', async () => {
    const imagePath = path.join(root, 'inbox', 'diagram.png')
    await fs.writeFile(imagePath, Buffer.from([1, 2, 3]))
    await fs.writeFile(path.join(root, 'inbox', 'using-note.md'), '# Using note\n\n![Diagram](./diagram.png)')
    const index = new AttachmentReferenceIndex(db, { root: () => root })
    __setAttachmentReferenceIndexForRoutesTesting(index)

    const resource = { kind: 'vault-file', path: 'inbox/diagram.png' }
    const query = await app.fetch(authenticatedRequest(auth, '/api/attachments/references/query', {
      method: 'POST',
      origin: auth.runtime.config.publicOrigin,
      body: { resource, offset: 0, limit: 10 },
    }))
    expect(query.status).toBe(200)
    expect(await query.json()).toMatchObject({
      resource,
      referenceCount: 1,
      ownerCount: 1,
      currentFinding: 'in-use',
      references: [{ owner: { kind: 'note', id: 'inbox/using-note' }, kind: 'note-image', relation: 'direct' }],
    })

    const preview = await app.fetch(authenticatedRequest(auth, '/api/attachments/cleanup-preview', {
      method: 'POST',
      origin: auth.runtime.config.publicOrigin,
      body: { resource },
    }))
    expect(preview.status).toBe(200)
    expect(await preview.json()).toMatchObject({
      currentFinding: 'in-use',
      deletionAllowed: false,
      riskReasons: expect.arrayContaining([
        'historical-versions-not-checked',
        'draft-recovery-not-checked',
        'protected-diary-restricted',
      ]),
    })
    expect((await fs.readFile(imagePath)).byteLength).toBe(3)
    expect(db.prepare('SELECT COUNT(*) AS count FROM assets').get()).toEqual({ count: 0 })
  })

  it('indexes direct, repeated, included, SVG, and Board references inside Flex Markdown', async () => {
    const timestamp = Date.now()
    const sharedImage = path.join(root, 'inbox', 'shared.png')
    const includedSvg = path.join(root, 'inbox', 'included.svg')
    await fs.writeFile(sharedImage, Buffer.from([1, 2, 3]))
    await fs.writeFile(includedSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    await fs.writeFile(path.join(root, 'inbox', 'parts.md'), [
      '![Included PNG](./shared.png)',
      '',
      '![Included SVG](./included.svg)',
    ].join('\n'))

    const boardId = '9b5b4c41-c0e8-4aca-a531-751e4013d1ef'
    const assetId = 'c4d4dd34-1ce4-4b38-9849-eef1607754c0'
    db.prepare('INSERT INTO boards (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(boardId, 'Flex board', timestamp, timestamp)
    db.prepare(`INSERT INTO assets (id, mime_type, byte_size, sha256, storage_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(assetId, 'image/svg+xml', 1, 'a'.repeat(64), 'test/flex-board.svg', timestamp)
    db.prepare(`INSERT INTO asset_references (asset_id, owner_type, owner_id, purpose, created_at)
      VALUES (?, 'board', ?, 'scene', ?)`)
      .run(assetId, boardId, timestamp)

    await fs.writeFile(path.join(root, 'inbox', 'flex-note.md'), [
      ':::: flex direction=row gap=16',
      '![First use](./shared.png)',
      '',
      '![Second use](./shared.png)',
      '',
      '<!--@include: ./parts.md-->',
      '',
      `![Board diagram](board:${boardId})`,
      '::::',
    ].join('\n'))

    const index = new AttachmentReferenceIndex(db, { root: () => root })
    await index.refresh()
    const shared = await index.query({ kind: 'vault-file', path: 'inbox/shared.png' }, 0, 10)
    const svg = await index.query({ kind: 'vault-file', path: 'inbox/included.svg' }, 0, 10)
    const board = await index.query({ kind: 'asset', id: assetId }, 0, 10)

    expect(shared.referenceCount).toBe(4)
    expect(shared.references.filter((reference) => (
      reference.relation === 'direct' && reference.owner.id === 'inbox/flex-note'
    ))).toHaveLength(2)
    expect(shared.references.find((reference) => (
      reference.relation === 'direct' && reference.owner.id === 'inbox/flex-note'
    ))).toMatchObject({
      owner: { kind: 'note', id: 'inbox/flex-note' },
      sourcePath: 'inbox/flex-note',
      line: 2,
    })
    expect(shared.references.filter((reference) => reference.owner.id === 'inbox/parts')).toHaveLength(1)
    expect(shared.references.find((reference) => reference.relation === 'indirect')).toMatchObject({
      owner: { kind: 'note', id: 'inbox/flex-note' },
      sourcePath: 'inbox/parts',
      via: [{ kind: 'include', id: 'inbox/parts' }],
    })
    expect(svg.references.find((reference) => reference.relation === 'indirect')).toMatchObject({
      owner: { kind: 'note', id: 'inbox/flex-note' },
      kind: 'note-image',
      relation: 'indirect',
      sourcePath: 'inbox/parts',
      target: { kind: 'vault-file', id: 'inbox/included.svg' },
    })
    expect(svg.references.find((reference) => reference.relation === 'direct')).toMatchObject({
      owner: { kind: 'note', id: 'inbox/parts' },
      target: { kind: 'vault-file', id: 'inbox/included.svg' },
    })
    expect(board.references.filter((reference) => reference.kind === 'board-embed')).toMatchObject([{
      owner: { kind: 'note', id: 'inbox/flex-note' },
      sourcePath: 'inbox/flex-note',
      target: { kind: 'asset', id: assetId },
    }])
  })

  it('reports an initial reference-index failure and allows an explicit retry', async () => {
    const index = new AttachmentReferenceIndex(db, { root: () => root })
    vi.spyOn(index as unknown as {
      buildSnapshot: (signal: AbortSignal) => Promise<unknown>
    }, 'buildSnapshot').mockRejectedValueOnce(new Error('/private/vault/path must not escape'))
    __setAttachmentReferenceIndexForRoutesTesting(index)

    const failure = await app.fetch(authenticatedRequest(auth, '/api/attachments/references/refresh', {
      method: 'POST', origin: auth.runtime.config.publicOrigin,
    }))
    expect(failure.status).toBe(503)
    expect(await failure.json()).toMatchObject({ code: 'ATTACHMENT_REFERENCES_UNAVAILABLE' })
    expect(JSON.stringify(await (await app.fetch(authenticatedRequest(auth, '/api/attachments/references/status'))).json()))
      .toContain('failed')

    const retry = await app.fetch(authenticatedRequest(auth, '/api/attachments/references/refresh', {
      method: 'POST', origin: auth.runtime.config.publicOrigin,
    }))
    expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ state: 'ready', complete: true })
  })

  it('keeps failed-refresh previews and catalog projections conservative until a successful retry', async () => {
    const imagePath = path.join(root, 'inbox', 'unreferenced.png')
    await fs.writeFile(imagePath, Buffer.from([1, 2, 3]))
    const index = new AttachmentReferenceIndex(db, { root: () => root })
    __setAttachmentReferenceIndexForRoutesTesting(index)
    const resource = { kind: 'vault-file', path: 'inbox/unreferenced.png' }
    const request = (url: string, options: Parameters<typeof authenticatedRequest>[2] = {}) => app.fetch(
      authenticatedRequest(auth, url, { origin: auth.runtime.config.publicOrigin, ...options }),
    )

    const firstRefresh = await request('/api/attachments/references/refresh', { method: 'POST' })
    expect(firstRefresh.status).toBe(200)
    const lastGood = await firstRefresh.json() as { refreshedAt: number; snapshotId: string }
    const initialQuery = await request('/api/attachments/references/query', { method: 'POST', body: { resource } })
    expect(await initialQuery.json()).toMatchObject({ stale: false, currentFinding: 'no-current-reference' })

    vi.spyOn(index as unknown as {
      buildSnapshot: (signal: AbortSignal) => Promise<unknown>
    }, 'buildSnapshot').mockRejectedValueOnce(new Error('/private/vault/path must not escape'))
    const failedRefresh = await request('/api/attachments/references/refresh', { method: 'POST' })
    expect(failedRefresh.status).toBe(503)
    const failureBody = await failedRefresh.json()
    expect(JSON.stringify(failureBody)).not.toContain('/private/vault/path')

    const staleStatusResponse = await request('/api/attachments/references/status')
    const staleStatus = await staleStatusResponse.json()
    expect(staleStatus).toMatchObject({
      state: 'stale',
      complete: false,
      refreshedAt: lastGood.refreshedAt,
      snapshotId: lastGood.snapshotId,
    })
    const staleQuery = await request('/api/attachments/references/query', { method: 'POST', body: { resource } })
    expect(await staleQuery.json()).toMatchObject({
      stale: true,
      currentFinding: 'unknown',
      referenceCount: 0,
      checkedAt: lastGood.refreshedAt,
      snapshotId: lastGood.snapshotId,
      coverage: { currentNotes: 'unknown', boardReferences: 'unknown' },
    })
    const stalePreview = await request('/api/attachments/cleanup-preview', { method: 'POST', body: { resource } })
    expect(await stalePreview.json()).toMatchObject({
      stale: true,
      currentFinding: 'unknown',
      riskLevel: 'unverified',
      deletionAllowed: false,
      snapshotId: lastGood.snapshotId,
    })
    const catalog = await request('/api/attachments?source=vault-file&search=unreferenced.png')
    expect(await catalog.json()).toMatchObject({
      items: [{ key: resource, referenceStatus: 'unknown', referenceCount: 0, ownerCount: 0 }],
    })

    const retry = await request('/api/attachments/references/refresh', { method: 'POST' })
    expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ state: 'ready', snapshotId: expect.not.stringMatching(lastGood.snapshotId) })
    const freshQuery = await request('/api/attachments/references/query', { method: 'POST', body: { resource } })
    expect(await freshQuery.json()).toMatchObject({ stale: false, currentFinding: 'no-current-reference' })
  })

  it('rejects arbitrary paths and malformed resource keys without exposing filesystem details', async () => {
    const response = await app.fetch(authenticatedRequest(auth, '/api/attachments/references/query', {
      method: 'POST',
      origin: auth.runtime.config.publicOrigin,
      body: { resource: { kind: 'vault-file', path: '../../etc/passwd' } },
    }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'ATTACHMENT_RESOURCE_INVALID' })
  })

  it('merges real sources, filters and paginates while keeping unknown references conservative', async () => {
    const referencedAsset = '11111111-1111-4111-8111-111111111111'
    const unknownAsset = '22222222-2222-4222-8222-222222222222'
    db.prepare(`INSERT INTO assets (id, mime_type, byte_size, sha256, storage_key, created_at)
      VALUES (?, 'image/png', 8, ?, ?, 10), (?, 'image/png', 5, ?, ?, 11)`)
      .run(referencedAsset, 'a'.repeat(64), referencedAsset, unknownAsset, 'b'.repeat(64), unknownAsset)
    db.prepare(`INSERT INTO asset_references (asset_id, owner_type, owner_id, purpose, created_at)
      VALUES (?, 'board', 'board-1', 'scene', 10)`).run(referencedAsset)
    db.prepare(`INSERT INTO board_materials
      (id, name, kind, content, archived, created_at, updated_at)
      VALUES ('33333333-3333-4333-8333-333333333333', '同名图', 'svg', '<svg>图</svg>', 1, 20, 30)`).run()
    await fs.writeFile(path.join(root, 'inbox', 'same.png'), Buffer.from([1, 2, 3, 4]))
    await fs.writeFile(path.join(root, 'inbox', 'main-note.md'), '# not an attachment')
    await fs.mkdir(path.join(root, 'diary', '2026-10-12'), { recursive: true })
    await fs.writeFile(path.join(root, 'diary', '2026-10-12', 'private.png'), Buffer.from([1]))

    const beforeAssets = db.prepare('SELECT COUNT(*) AS count FROM assets').get() as { count: number }
    const firstResponse = await app.fetch(authenticatedRequest(auth, '/api/attachments?limit=2'))
    expect(firstResponse.status).toBe(200)
    const first = await firstResponse.json() as {
      items: Array<{ key: { kind: string; id?: string; path?: string }; source: string }>
      total: number
      summary: { total: number; knownBytes: number; unknownReferenceCount: number; complete: boolean }
    }
    expect(first.total, JSON.stringify(first)).toBe(3)
    expect(first.items).toHaveLength(2)
    expect(first.summary).toMatchObject({ total: 3, knownBytes: 17, unknownReferenceCount: 2, complete: true })

    const nextResponse = await app.fetch(authenticatedRequest(auth, '/api/attachments?offset=2&limit=2'))
    const next = await nextResponse.json() as typeof first
    const identities = [...first.items, ...next.items].map((item) => JSON.stringify(item.key))
    expect(new Set(identities).size).toBe(3)
    expect(identities.some((key) => key.includes('private.png'))).toBe(false)

    const filteredResponse = await app.fetch(authenticatedRequest(
      auth,
      '/api/attachments?source=board-asset&referenceStatus=unknown&search=22222222',
    ))
    expect(await filteredResponse.json()).toMatchObject({
      total: 1,
      items: [{ key: { kind: 'asset', id: unknownAsset }, referenceStatus: 'unknown', knownReferenceCount: 0 }],
    })
    const summaryResponse = await app.fetch(authenticatedRequest(auth, '/api/attachments/summary'))
    expect(summaryResponse.status).toBe(200)
    expect(await summaryResponse.json()).toMatchObject({
      total: 3,
      sources: {
        'board-asset': { count: 2, knownBytes: 13 },
        'vault-file': { count: 1, knownBytes: 4 },
        'board-material': { count: 0, knownBytes: 0 },
      },
    })
    expect(db.prepare('SELECT COUNT(*) AS count FROM assets').get()).toEqual(beforeAssets)
    expect((await fs.readFile(path.join(root, 'inbox', 'same.png'))).byteLength).toBe(4)
  })

  it('projects user resources before filtering and paging without dropping thumbnail dependencies', async () => {
    const boardA = randomUUID()
    const boardB = randomUUID()
    const material = randomUUID()
    const insertBoard = db.prepare('INSERT INTO boards (id, title, created_at, updated_at) VALUES (?, ?, 1, 1)')
    insertBoard.run(boardA, 'Embedded board')
    insertBoard.run(boardB, 'Other board')
    const insertAsset = db.prepare(`INSERT INTO assets (id, mime_type, byte_size, sha256, storage_key, created_at)
      VALUES (?, 'image/png', ?, ?, ?, ?)`)
    const makeAsset = (bytes: number, createdAt: number): string => {
      const id = randomUUID()
      insertAsset.run(id, bytes, 'a'.repeat(64), id, createdAt)
      return id
    }
    const thumbA = makeAsset(800, 100)
    const thumbB = makeAsset(400, 90)
    const scene = makeAsset(70, 70)
    const both = makeAsset(50, 50)
    const noteImage = makeAsset(30, 30)
    const unclassified = makeAsset(20, 20)
    const otherPurpose = makeAsset(10, 10)
    const maybeHtml = makeAsset(9, 9)
    const addRef = db.prepare(`INSERT INTO asset_references (asset_id, owner_type, owner_id, purpose, created_at)
      VALUES (?, 'board', ?, ?, 1)`)
    for (const [id, owner, purpose] of [
      [thumbA, boardA, 'thumbnail'], [thumbB, boardB, 'thumbnail'],
      [scene, boardA, 'scene'], [both, boardA, 'scene'], [both, boardB, 'thumbnail'],
      [noteImage, boardB, 'thumbnail'], [maybeHtml, boardA, 'thumbnail'],
      [otherPurpose, boardA, 'thumbnail'], [otherPurpose, boardA, 'unrecognized'],
    ]) addRef.run(id, owner, purpose)
    db.prepare(`INSERT INTO board_materials (id, name, kind, content, archived, created_at, updated_at)
      VALUES (?, 'User material', 'svg', '<svg/>', 0, 1, 1)`).run(material)
    await fs.writeFile(path.join(root, 'inbox', 'user.png'), Buffer.from([1, 2, 3, 4]))
    await fs.writeFile(path.join(root, 'inbox', 'extra.txt'), 'text')
    await fs.writeFile(path.join(root, 'inbox', 'holder.md'), [
      '![Vault image](./user.png)',
      `![Board embed](board:${boardA})`,
      `![Direct Board asset](/api/assets/${noteImage}/preview?raw=1)`,
      `<img src="/api/assets/${maybeHtml}/preview" alt="Raw HTML">`,
      '<!-- code below is not an image use -->',
      '```md',
      `![Code](/api/assets/${thumbB}/preview)`,
      '```',
    ].join('\n'))

    async function list(params = ''): Promise<AttachmentPage> {
      const response = await app.fetch(authenticatedRequest(auth, `/api/attachments?${params}`))
      expect(response.status, await response.clone().text()).toBe(200)
      return response.json()
    }
    function assetIds(result: AttachmentPage): string[] {
      return result.items.flatMap(row => row.key.kind === 'asset' ? [row.key.id] : [])
    }
    const first = await list('type=image&sort=size&limit=2')
    const next = await list('type=image&sort=size&offset=2&limit=2')
    expect(assetIds(first)).toEqual([scene, both])
    expect(assetIds(next)).toEqual([noteImage, unclassified])
    expect(first.total).toBe(7)
    expect(next.total).toBe(7)
    expect(first.summary).toMatchObject({
      total: 8, knownBytes: 197,
      sources: { 'board-asset': { count: 6, knownBytes: 189 }, 'vault-file': { count: 2, knownBytes: 8 } },
    })
    expect(first.indexStatus.sources['board-asset'].itemCount).toBe(8)
    const all = await list()
    expect(assetIds(all)).toEqual([scene, both, noteImage, unclassified, otherPurpose, maybeHtml])
    expect(all.items).toContainEqual(expect.objectContaining({ key: { kind: 'vault-file', path: 'inbox/extra.txt' } }))
    expect(all.items).not.toContainEqual(expect.objectContaining({ key: { kind: 'board-material', id: material } }))
    expect((await list('type=material&source=board-material')).total).toBe(0)
    expect((await list('search=User%20material')).total).toBe(0)
    expect(all.indexStatus.sources['board-material']).toEqual({ state: 'ready', itemCount: 1 })
    const materialRef = await jsonRequest('/api/attachments/references/query', { resource: { kind: 'board-material', id: material } })
    expect(materialRef.status).toBe(200)
    expect(await materialRef.json()).toMatchObject({ currentFinding: 'unknown', referenceCount: 0 })
    const materialCleanup = await jsonRequest('/api/attachments/cleanup-preview', { resource: { kind: 'board-material', id: material } })
    expect(materialCleanup.status).toBe(200)
    expect(await materialCleanup.json()).toMatchObject({ deletionAllowed: false, quarantineAllowed: false })
    const notes = await list('workspace=note')
    expect(notes.items).toHaveLength(7)
    expect(assetIds(notes)).toEqual([scene, both, noteImage, otherPurpose, maybeHtml])
    const board = await list('workspace=board')
    expect(board.total).toBe(6)
    expect(assetIds(board)).toEqual(assetIds(all))
    expect((await list(`search=${thumbA}`)).total).toBe(0)
    expect((await list(`search=${thumbB}`)).total).toBe(0)
    const summary = await app.fetch(authenticatedRequest(auth, '/api/attachments/summary'))
    expect(await summary.json()).toEqual(first.summary)
    const refreshed = await jsonRequest('/api/attachments/refresh', {})
    expect(await refreshed.json()).toMatchObject({ summary: first.summary })

    const direct = await jsonRequest('/api/attachments/references/query', { resource: { kind: 'asset', id: noteImage } })
    expect(await direct.json()).toMatchObject({
      references: expect.arrayContaining([
        expect.objectContaining({ kind: 'note-image', relation: 'direct', sourcePath: 'inbox/holder' }),
      ]),
    })
    const resource = { kind: 'asset', id: thumbA }
    const refs = await jsonRequest('/api/attachments/references/query', { resource })
    expect(refs.status).toBe(200)
    expect(await refs.json()).toMatchObject({
      currentFinding: 'in-use', referenceCount: 2,
      references: expect.arrayContaining([
        expect.objectContaining({ kind: 'board-thumbnail' }),
        expect.objectContaining({ kind: 'board-embed', relation: 'indirect' }),
      ]),
    })
    const preflight = await jsonRequest('/api/attachments/cleanup-preview', { resource })
    expect(preflight.status).toBe(200)
    expect(await preflight.json()).toMatchObject({ currentFinding: 'in-use', deletionAllowed: false, quarantineAllowed: false })
    expect(db.prepare('SELECT COUNT(*) AS count FROM assets').get()).toEqual({ count: 8 })
    // A new scene use is visible without rebuilding the full catalog.
    addRef.run(thumbA, boardB, 'scene')
    expect(assetIds(await list(`search=${thumbA}`))).toEqual([thumbA])
  })

  it('refreshes only on request, reports index status, and rejects invalid filters', async () => {
    await fs.writeFile(path.join(root, 'inbox', 'one.txt'), 'one')
    const initial = await app.fetch(authenticatedRequest(auth, '/api/attachments'))
    expect(await initial.json()).toMatchObject({ total: 1 })

    await fs.writeFile(path.join(root, 'inbox', 'two.txt'), 'two!')
    const stale = await app.fetch(authenticatedRequest(auth, '/api/attachments?offset=0'))
    expect(await stale.json()).toMatchObject({ total: 1 })

    const refresh = await app.fetch(authenticatedRequest(auth, '/api/attachments/refresh', {
      method: 'POST', origin: auth.runtime.config.publicOrigin,
    }))
    expect(refresh.status).toBe(200)
    expect(await refresh.json()).toMatchObject({ summary: { total: 2 }, indexStatus: { complete: true, refreshing: false } })
    const status = await app.fetch(authenticatedRequest(auth, '/api/attachments/index-status'))
    expect(await status.json()).toMatchObject({ ready: true, complete: true, refreshedAt: expect.any(Number) })

    for (const query of ['?type=bogus', '?limit=0', '?offset=-1', '?search=' + 'x'.repeat(201)]) {
      const response = await app.fetch(authenticatedRequest(auth, `/api/attachments${query}`))
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ code: 'ATTACHMENT_QUERY_INVALID' })
    }
  })

  it('reports a total source failure from explicit refresh instead of claiming success', async () => {
    const unavailable = (source: AttachmentSource): AttachmentCatalogAdapter => ({
      source,
      scan: async () => { throw new Error('offline') },
    })
    __setAttachmentCatalogForTesting(new AttachmentCatalog({
      boardAssets: unavailable('board-asset'),
      vaultFiles: unavailable('vault-file'),
      boardMaterials: unavailable('board-material'),
    }))

    const refresh = await app.fetch(authenticatedRequest(auth, '/api/attachments/refresh', {
      method: 'POST', origin: auth.runtime.config.publicOrigin,
    }))
    expect(refresh.status).toBe(500)
    expect(await refresh.json()).toMatchObject({ code: 'ATTACHMENT_CATALOG_UNAVAILABLE' })
    const status = await app.fetch(authenticatedRequest(auth, '/api/attachments/index-status'))
    expect(await status.json()).toMatchObject({ ready: false, refreshing: false, complete: null, refreshedAt: null })
  })
})
