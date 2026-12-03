import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { AttachmentTrash, registerNoteImage } from '../attachments/trash.js'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import app, { __setMetadataDbForTesting } from '../index.js'
import { applyMigrations } from '../db.js'
import { CONTENT_DIR, setContentDir } from '../paths.js'
import { scanKnowledgeIntegrity } from '../knowledgeIntegrity.js'
import { createDocumentMetadata } from '../documentMetadata.js'
import { authenticatedRequest, closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth.js'
import type { IntegrityScanEvent } from '../../shared/knowledgeIntegrity.js'

let root: string
let db: Database.Database
const previousRoot = CONTENT_DIR
const endpoint = '/api/note/knowledge-integrity'

async function write(relative: string, body: string): Promise<void> {
  const file = path.join(root, relative)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, body)
}

function scan(options?: Partial<Parameters<typeof scanKnowledgeIntegrity>[0]>) {
  return scanKnowledgeIntegrity({ root, db, signal: new AbortController().signal, ...options })
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-integrity-'))
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
  setContentDir(root)
  __setMetadataDbForTesting(db)
})
afterEach(async () => {
  vi.unstubAllGlobals()
  __setMetadataDbForTesting(null)
  setContentDir(previousRoot)
  db.close()
  await fs.rm(root, { recursive: true, force: true })
})

describe('read-only vault integrity scans', () => {
  it('checks archived and unopened notes, keeps location identity, and excludes protected data and remote URLs', async () => {
    const body = [
      '# Source', '[[missing]]', '[[missing]]', '[[shared]]',
      '[[../diary/2026-12-03]]', '[[archive/target#absent]]', '[中文](../archive/target.md#%E4%B8%AD%E6%96%87)',
      '![Missing](./missing.png)', '![Valid](./good.svg)', '![Unsafe](./unsafe.svg)', '![Invalid](../../outside.png)',
      '[Remote](https://private.invalid/data?secret=1)', '![Remote](https://private.invalid/a.png)',
      '<!--@include: @/diary/2026-12-03.md-->',
    ].join('\n')
    await write('inbox/source.md', body)
    await write('archive/target.md', '## **中文**\n')
    await write('archive/deep/shared.md', 'Clean')
    await write('literature/deep/shared.md', 'Also clean')
    await write('diary/2026-12-03.md', 'PRIVATE_MARKER [[should-never-be-read]]')
    await write('ledger/private.md', 'PRIVATE_LEDGER [[should-never-be-read]]')
    await write('.nuvyn/internal.md', '[[exclude-me]]')
    await write('inbox/good.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>')
    await write('inbox/unsafe.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    const metadata = createDocumentMetadata(db, { path: 'inbox/source', title: 'Persisted title' })
    const writesBefore = db.prepare('SELECT total_changes() AS count').get()
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const report = await scan()
    expect(report).toMatchObject({ state: 'partial', total: 4, checked: 3, clean: 3, affected: 1, incomplete: 1 })
    expect(report.issues.map(issue => [issue.source.line, issue.reason])).toEqual([
      [2, 'uncreated-wiki'], [3, 'uncreated-wiki'], [4, 'ambiguous-document'], [5, 'protected-target'],
      [6, 'missing-anchor'], [8, 'missing-asset'], [10, 'invalid-asset'], [11, 'invalid-asset'], [14, 'protected-target'],
    ])
    expect(report.issues.every(issue => issue.source.documentId === metadata.id)).toBe(true)
    expect(report.issues[0]?.source).toMatchObject({ raw: '[[missing]]', title: 'Persisted title' })
    expect(report.issues[0]?.id).not.toBe(report.issues[1]?.id)
    expect(JSON.stringify(report)).not.toMatch(/PRIVATE_|private\.invalid|secret|should-never-be-read/u)
    expect(network).not.toHaveBeenCalled()
    expect(await fs.readFile(path.join(root, 'inbox/source.md'), 'utf8')).toBe(body)
    expect(db.prepare('SELECT total_changes() AS count').get()).toEqual(writesBefore)
    expect((await scan()).issues.map(issue => issue.id)).toEqual(report.issues.map(issue => issue.id))
  })

  it('counts confirmed issues independently from protected targets and uncreated WikiLinks', async () => {
    await write('inbox/only-protected.md', '[[../diary/2026-12-03]]')
    await write('inbox/advice.md', '[[will-exist]]')
    await write('inbox/broken.md', '[Missing note](./broken-destination.md)')
    await write('inbox/mixed.md', '[[../diary/2026-12-03]]\n\n![Missing image](./missing.png)')
    const report = await scan()
    expect(report).toMatchObject({ state: 'partial', total: 4, checked: 2, clean: 1, affected: 2, incomplete: 2 })
    expect(report.issues.map(issue => [issue.source.path, issue.reason, issue.severity])).toEqual([
      ['inbox/advice', 'uncreated-wiki', 'warning'],
      ['inbox/broken', 'missing-document', 'error'],
      ['inbox/mixed', 'protected-target', 'info'],
      ['inbox/mixed', 'missing-asset', 'error'],
      ['inbox/only-protected', 'protected-target', 'info'],
    ])
  })

  it('preserves stable identity and a clean report across a real reference-aware move', async () => {
    await write('inbox/source.md', '[one][id] and [id]\n\n[id]: ./target.md#section "keep title"')
    await write('inbox/target.md', '## Section\n')
    await write('archive/keep.md', 'Present')
    const metadata = createDocumentMetadata(db, { path: 'inbox/target', title: 'Target' })
    expect(await scan()).toMatchObject({ state: 'completed', affected: 0, clean: 3, issues: [] })
    const auth = createAuthenticatedTestContext()
    try {
      const moved = await app.fetch(authenticatedRequest(auth, '/api/posts/inbox/target', {
        method: 'PATCH', body: { targetPath: 'archive/target', updateReferences: true },
      }))
      expect(moved.status, await moved.clone().text()).toBe(200)
      expect(await moved.json()).toMatchObject({ path: 'archive/target', updatedReferences: [{ path: 'inbox/source' }] })
      expect((db.prepare('SELECT id FROM documents WHERE path = ?').get('archive/target') as { id: string }).id).toBe(metadata.id)
      expect(await fs.readFile(path.join(root, 'inbox/source.md'), 'utf8'))
        .toBe('[one][id] and [id]\n\n[id]: ../archive/target.md#section "keep title"')
      expect(await scan()).toMatchObject({ state: 'completed', affected: 0, clean: 3, issues: [] })
    } finally { closeAuthTestContext(auth) }
  })

  it('records cycles, missing resources, bad selections and valid Board metadata without reading scenes', async () => {
    const board = '868825dc-10ac-40d1-8b21-0dc4299f5732'
    const noScene = '868825dc-10ac-40d1-8b21-0dc4299f5733'
    const absent = '868825dc-10ac-40d1-8b21-0dc4299f5734'
    db.prepare('INSERT INTO boards (id,title,created_at,updated_at) VALUES (?, ?, 1, 1)').run(board, 'Board')
    db.prepare('INSERT INTO boards (id,title,created_at,updated_at) VALUES (?, ?, 1, 1)').run(noScene, 'Without scene')
    db.prepare("INSERT INTO board_scenes VALUES (?, 'excalidraw', 2, 0, 'ignored', 'ignored')").run(board)
    await write('inbox/a.md', [
      '<!--@include: ./b.md-->', '<<< ./example.ts {1,3-3}',
      '<<< ./example.ts#missing', '<<< ./none.ts', '<<< ./unsupported.bin',
      '![Valid](board:' + board + ')', '![Preview missing](board:' + noScene + ')',
      '![Board missing](board:' + absent + ')', '![Bad](board:bad)',
    ].join('\n'))
    await write('inbox/b.md', 'Text\n\n<!--@include: ./a.md-->')
    await write('inbox/example.ts', 'const a = 1\nconst b = 2\nconst c = 3')
    const report = await scan()
    expect(report.issues.map(issue => issue.reason)).toEqual([
      'include-cycle', 'invalid-selection', 'missing-resource', 'invalid-resource-path',
      'board-preview-unavailable', 'missing-board', 'invalid-board', 'include-cycle',
    ])
    expect(report.issues.at(-1)).toMatchObject({
      source: { path: 'inbox/b', line: 3 },
      dependencyChain: ['inbox/a.md', 'inbox/b.md', 'inbox/a.md'],
    })
  })

  it('accepts a retained Trash image through the authenticated resource reader without restoring it', async () => {
    const name = 'attachments/images/' + randomUUID() + '.svg'
    await write(name, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>')
    await registerNoteImage(db, root, name)
    const trash = new AttachmentTrash(db, root)
    const target = { kind: 'vault-file' as const, path: name }
    const preview = await trash.preview({
      resource: target, currentFinding: 'no-current-reference', riskLevel: 'review-required',
      referenceCount: 0, ownerCount: 0, stale: false,
      coverage: { currentNotes: 'complete', boardReferences: 'complete', historicalVersions: 'not-checked',
        unsavedDrafts: 'not-checked', protectedDiary: 'restricted', boardCheckpoints: 'not-checked', externalChanges: 'not-checked' },
      riskReasons: ['historical-versions-not-checked'], deletionAllowed: false, snapshotId: 'test', checkedAt: Date.now(),
    }, 1, true)
    await trash.quarantine(preview.quarantineToken!, 1, async () => {})
    await write('inbox/source.md', '[Image link](@/' + name + ')\n\n![Image](@/' + name + ')')
    const before = db.prepare('SELECT total_changes() AS count').get()
    expect(await scan()).toMatchObject({ state: 'completed', checked: 1, clean: 1, issues: [] })
    expect(trash.list().items).toHaveLength(1)
    await expect(fs.access(path.join(root, name))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(db.prepare('SELECT total_changes() AS count').get()).toEqual(before)
  })

  it('reports a complete empty Vault and never follows symlinked Notes', async () => {
    expect(await scan()).toMatchObject({ state: 'completed', total: 0, checked: 0, issues: [] })
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-integrity-outside-'))
    try {
      await fs.writeFile(path.join(outside, 'private.md'), '[[never-read]]')
      await fs.symlink(path.join(outside, 'private.md'), path.join(root, 'alias.md'))
      const report = await scan()
      expect(report).toMatchObject({ state: 'partial', total: 1, checked: 0, issues: [] })
    } finally {
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  it('does not count unreadable files as clean or misreport anchors behind failed Includes', async () => {
    await write('inbox/readable.md', '[[bad#unknown]]\n\n<!--@include: ./oversized.md-->\n\n# Own heading\n[Local](#not-yet-known)')
    await fs.writeFile(path.join(root, 'inbox/bad.md'), Buffer.from([0xff, 0xff]))
    await write('inbox/oversized.md', 'a'.repeat(600 * 1024))
    const result = await scan()
    expect(result.state).toBe('partial')
    expect(result.incomplete).toBeGreaterThanOrEqual(2)
    expect(result.issues.map(issue => issue.reason)).toEqual(['unverifiable', 'resource-limit', 'unverifiable'])
  })

  it('reports a stale scan on deterministic file saves, moves and additions', async () => {
    await write('inbox/a.md', '[[missing]]')
    await write('inbox/b.md', 'Original')
    const result = await scan({
      async progress(processed, _total, phase) {
        if (processed !== 0 || phase !== 'analyzing') return
        await write('inbox/a.md', 'External edit')
        await fs.rename(path.join(root, 'inbox/b.md'), path.join(root, 'inbox/b-moved.md'))
        await write('inbox/new.md', 'Created after inventory')
      },
    })
    expect(result.state).toBe('stale')
  })

  it('cancels before publishing a result and leaves the next scan usable', async () => {
    await write('inbox/source.md', '[[missing]]')
    const controller = new AbortController()
    await expect(scan({ signal: controller.signal, progress: () => controller.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    expect((await scan()).state).toBe('completed')
  })

  it('protects the streaming endpoint, rejects overlapping scans and releases on disconnect', async () => {
    await write('inbox/source.md', '[[missing]]')
    const auth = createAuthenticatedTestContext()
    try {
      const denied = await app.request('http://localhost' + endpoint, { method: 'POST' })
      expect(denied.status).toBe(401)
      const start = () => app.fetch(authenticatedRequest(auth, endpoint, { method: 'POST' }))
      const first = await start()
      expect(first.headers.get('cache-control')).toBe('no-store')
      expect((await start()).status).toBe(409)
      await first.body!.cancel()
      await vi.waitFor(async () => {
        const fresh = await start()
        expect(fresh.status).toBe(200)
        const frames: IntegrityScanEvent[] = (await fresh.text()).trim().split('\n').map(line => JSON.parse(line))
        expect(frames[0]).toMatchObject({ type: 'progress', total: 1, processed: 0 })
        expect(frames.at(-1)).toMatchObject({ type: 'report', report: { checked: 1, affected: 0, clean: 1, issues: [{ reason: 'uncreated-wiki' }] } })
      })
    } finally {
      closeAuthTestContext(auth)
    }
  })

  it('cannot deliver a report after the initiating session is revoked', async () => {
    await write('inbox/private.md', '[[private-reference]]')
    const auth = createAuthenticatedTestContext()
    try {
      const start = () => app.fetch(authenticatedRequest(auth, endpoint, { method: 'POST' }))
      const first = await start()
      auth.db.prepare('UPDATE auth_sessions SET revoked_at = ?').run(Date.now())
      const text = await first.text()
      expect(text).not.toContain('private-reference')
      expect(text).not.toContain('"type":"report"')
      expect((await start()).status).toBe(401)
    } finally {
      closeAuthTestContext(auth)
    }
  })

})
