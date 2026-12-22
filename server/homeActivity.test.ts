import { describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { applyMigrations } from './db.js'
import { randomUUID } from 'node:crypto'
import { BoardService } from './board/service.js'
import { AssetStorage } from './assets/storage.js'
import { checkDatabase } from './migration/database.js'
import { createCanonicalEmptyBoardScene } from '../shared/boardProtocol.js'
import { currentHead, ensureNuvynVaultId, run } from './history/git.js'
import { finalizeHistoryMetadataCapture, historicalBodySha, markHistoryMetadataCaptureCommitted, prepareHistoryMetadataCapture } from './history/metadataRevisions.js'
import { activityEnd, activityStart, dailyActivityPage, HomeActivityChanged, readBoardHomeActivity, readNoteHomeActivity } from './homeActivity.js'
import type { HomeActivityItem } from '../shared/homeActivity.js'

describe('cross-workspace Activity projections', () => {
  it('counts one meaningful commit even with several Notes, resolves a moved identity and excludes deleted / reused paths', async () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    applyMigrations(db)
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-activity-history-'))
    try {
      const git = async (args: string[], env?: NodeJS.ProcessEnv) => {
        const result = await run(root, args, { env })
        expect(result.status, result.stderr).toBe(0)
        return result.stdout.trim()
      }
      await git(['init'])
      const vault = await ensureNuvynVaultId(root)
      const noteId = 'a-note'
      const otherId = 'b-note'
      const old = Date.parse('2025-12-31T00:00:00Z')
      const now = Date.parse('2026-01-02T12:00:00Z')
      await fs.mkdir(path.join(root, 'archive'))
      const first = path.join(root, 'archive', 'one.md')
      const second = path.join(root, 'archive', 'two.md')
      await fs.writeFile(first, 'First')
      await fs.writeFile(second, 'Second')
      const env = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_AUTHOR_DATE: '2025-12-30T10:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' }
      const trailer = '\n\nNuvyn-Version: 1\nNuvyn-Vault: ' + vault + '\nNuvyn-Vault-Version: 1'
      db.prepare('INSERT INTO documents (id,path,title,created_at,updated_at) VALUES (?,?,?,?,?)').run(noteId, 'archive/one', 'One', old, old)
      db.prepare('INSERT INTO documents (id,path,title,created_at,updated_at) VALUES (?,?,?,?,?)').run(otherId, 'archive/two', 'Two', old, old)
      async function capture(paths: string[], message: string, hour: number) {
        const parentSha = await currentHead(root)
        const expectedHashes = Object.fromEntries(await Promise.all(paths.map(async p =>
          [p, historicalBodySha(await fs.readFile(path.join(root, p), 'utf8'))])))
        const { operationId } = prepareHistoryMetadataCapture({ db, vaultId: vault, expectedParentSha: parentSha, paths, expectedHashes })
        await git(['add', '--', ...paths])
        await git(['commit', '-m', message], { ...env, GIT_COMMITTER_DATE: `2026-01-01T0${hour}:00:00Z` })
        const commitSha = await git(['rev-parse', 'HEAD'])
        await finalizeHistoryMetadataCapture({ db, repoRoot: root, operationId, commitSha, parentSha, treeSha: await git(['rev-parse', 'HEAD^{tree}']) })
        markHistoryMetadataCaptureCommitted({ db, operationId, commitSha })
        return commitSha
      }
      const sha = await capture(['archive/one.md', 'archive/two.md'], 'Two notes' + trailer, 0)
      await fs.writeFile(first, 'Changed')
      const next = await capture(['archive/one.md'], 'Another version' + trailer, 1)
      await fs.writeFile(second, 'Not a Nuvyn version')
      await capture(['archive/two.md'], 'external commit', 2)
      await fs.writeFile(first, 'No identity proof')
      await git(['commit', '-am', 'Pre-coverage' + trailer], { ...env, GIT_COMMITTER_DATE: '2026-01-01T03:00:00Z' })
      await fs.mkdir(path.join(root, 'inbox'))
      await fs.writeFile(path.join(root, 'inbox/draft.md'), 'Draft')
      db.prepare('INSERT INTO documents (id,path,title,created_at,updated_at) VALUES (?,?,?,?,?)').run('draft', 'inbox/draft', 'Draft', old, old)
      await capture(['inbox/draft.md'], 'Draft' + trailer, 4)
      await fs.mkdir(path.join(root, 'attachments'))
      await fs.writeFile(path.join(root, 'attachments/image.png'), 'image')
      await fs.writeFile(path.join(root, '.internal'), 'internal')
      await git(['add', 'attachments/image.png', '.internal'])
      await git(['commit', '-m', 'No notes' + trailer], { ...env, GIT_COMMITTER_DATE: '2026-01-01T05:00:00Z' })
      const read = () => readNoteHomeActivity(db, root, '2026-01-01', '2026-01-01', 'UTC', now, true)
      let rows = await read()
      expect(rows.map(row => row.item.kind === 'note' ? [row.item.summary, row.item.notes.length] : null)).toEqual([['Another version', 1], ['Two notes', 2]])
      expect(rows.map(row => row.item.id)).toEqual([next, sha])
      const annual = await readNoteHomeActivity(db, root, '2025-01-01', '2025-12-31', 'America/New_York', now, false)
      expect(annual.map(row => [row.date, row.item.id])).toEqual([['2025-12-31', next], ['2025-12-31', sha]])
      db.prepare('UPDATE documents SET path = ? WHERE id = ?').run('literature/renamed', noteId)
      await fs.mkdir(path.join(root, 'literature'))
      await git(['mv', 'archive/one.md', 'literature/renamed.md'])
      const moved = await capture(['literature/renamed.md'], 'Move' + trailer, 6)
      db.prepare('DELETE FROM documents WHERE id = ?').run(otherId)
      // A different Note created before both commits can now occupy the original path.
      db.prepare('INSERT INTO documents (id,path,title,created_at,updated_at) VALUES (?,?,?,?,?)').run('replacement', 'archive/one', 'Replacement', old, now)
      rows = await read()
      expect(rows[0]?.item).toMatchObject({ kind: 'note', id: moved, notes: [{ id: noteId, historicalPath: 'literature/renamed' }] })
      expect(rows.slice(1).map(row => row.item)).toMatchObject([next, sha].map(id =>
        ({ kind: 'note', id, notes: [{ id: noteId, title: 'One', historicalPath: 'archive/one' }] })))
      db.prepare('DELETE FROM documents WHERE id = ?').run(noteId)
      expect(await read()).toEqual([])
      db.prepare('INSERT INTO documents (id,path,title,created_at,updated_at) VALUES (?,?,?,?,?)').run(noteId, 'literature/renamed', 'One', now, now)
      expect(await read()).toEqual(rows)
      const restored = new Database(db.serialize())
      try {
        expect(await readNoteHomeActivity(restored, root, '2026-01-01', '2026-01-01', 'UTC', now, true)).toEqual(rows)
      } finally { restored.close() }
    } finally { db.close(); await fs.rm(root, { recursive: true, force: true }) }
  })

  it.each([['2026-03-08', 23], ['2026-11-01', 25]] as const)('uses the civil day across DST on %s', (day, hours) => {
    const zone = 'America/New_York'
    expect(activityEnd(day, zone) - activityStart(day, zone)).toBe(hours * 3600000)
  })

  it('uses Board creation, not modifications, and restores the original activity after trash restoration', () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    applyMigrations(db)
    try {
      const at = Date.parse('2024-02-29T15:59:59Z')
      const now = Date.parse('2024-03-01T01:00:00Z')
      db.prepare('INSERT INTO boards (id,title,created_at,updated_at) VALUES (?,?,?,?)').run('board-a', 'Board', at, now)
      const read = () => [...readBoardHomeActivity(db, '2024-02-29', '2024-02-29', 'Asia/Shanghai', now, true)]
      expect(read()).toEqual([{ date: '2024-02-29', item: { kind: 'board', id: 'board-a', title: 'Board', at } }])
      db.prepare('UPDATE boards SET deleted_at = ? WHERE id = ?').run(now, 'board-a')
      expect(read()).toEqual([])
      db.prepare('UPDATE boards SET deleted_at = NULL WHERE id = ?').run('board-a')
      expect(read()[0]?.item.at).toBe(at)
    } finally { db.close() }
  })

  it('preserves legacy creation dates but never counts standalone scene import time as activity', async () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-activity-board-source-'))
    const now = Date.parse('2026-12-22T12:00:00Z')
    const legacyAt = now - 86400000
    try {
      applyMigrations(db, 82)
      expect(checkDatabase(db, 82)).toBe(82)
      db.prepare('INSERT INTO boards (id,title,created_at,updated_at) VALUES (?,?,?,?)')
        .run('legacy', 'Legacy board', legacyAt, now)
      // An old database has no source evidence. Preserve its stored times.
      applyMigrations(db)
      applyMigrations(db)
      expect(checkDatabase(db)).toBe(83)
      expect(db.prepare('SELECT creation_source,created_at,updated_at FROM boards WHERE id = ?').get('legacy'))
        .toEqual({ creation_source: null, created_at: legacyAt, updated_at: now })
      const service = new BoardService(db, { now: () => now, storage: new AssetStorage(path.join(root, 'assets')), vault: root })
      const native = service.createBoard('Native')
      const scene = createCanonicalEmptyBoardScene()
      const input = { boardId: randomUUID(), title: 'Imported', folderId: null, scene }
      const imported = await service.createBoardWithScene(input)
      await service.createBoardWithScene(input)
      const boardId = native.metadata.id
      const importedId = imported.metadata.id
      const read = (database: Database.Database, detail: boolean, start = '2026-01-01', end = '2026-12-31') =>
        [...readBoardHomeActivity(database, start, end, 'UTC', now + 10000, detail)]
          .map(row => [row.date, row.item.id])
      const expected = [['2026-12-21', 'legacy'], ['2026-12-22', boardId]]
      expect(read(db, false)).toEqual(expected)
      expect(read(db, true, '2026-12-22', '2026-12-22')).toEqual([expected[1]])
      expect(db.prepare('SELECT id, creation_source, created_at FROM boards WHERE id IN (?,?) ORDER BY creation_source').all(importedId, boardId))
        .toEqual([{ id: importedId, creation_source: 'imported-scene', created_at: now },
          { id: boardId, creation_source: 'native', created_at: now }])
      // Subsequent edits and a recycle/restore are not new creation events.
      service.repository.renameBoard(importedId, 'Renamed import', now + 1)
      service.repository.trashBoard(importedId, now + 2)
      expect(service.repository.restoreTrashedBoard(importedId, now + 2)).not.toBeNull()
      expect(read(db, false)).toEqual(expected)
      service.repository.trashBoard(boardId, now + 3)
      expect(read(db, false)).toEqual([expected[0]])
      expect(service.repository.restoreTrashedBoard(boardId, now + 3)).not.toBeNull()
      expect(read(db, false)).toEqual(expected)
      const restored = new Database(db.serialize())
      try {
        expect(checkDatabase(restored)).toBe(83)
        expect(read(restored, false)).toEqual(expected)
        expect(read(restored, true, '2026-12-22', '2026-12-22')).toEqual([expected[1]])
      } finally { restored.close() }
    } finally { db.close(); await fs.rm(root, { recursive: true, force: true }) }
  })

  it('counts the entire selected scope, pages without duplication and rejects stale cursors', () => {
    const rows: HomeActivityItem[] = Array.from({ length: 61 }, (_, index) => ({ kind: 'board', id: String(index), title: 'Board ' + index, at: index }))
    const first = dailyActivityPage(rows.slice(), undefined)
    expect(first.counts.board).toBe(61)
    expect(first.items).toHaveLength(50)
    const last = dailyActivityPage(rows.slice(), first.cursor!)
    expect(last.items).toHaveLength(11)
    expect(last.counts).toEqual(first.counts)
    expect(last.cursor).toBeNull()
    expect(new Set([...first.items, ...last.items].map(item => item.id)).size).toBe(61)
    expect(() => dailyActivityPage(rows.slice(1), first.cursor!)).toThrow(HomeActivityChanged)
  })
})
