import { describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { applyMigrations } from './db.js'
import { ensureNuvynVaultId, run } from './history/git.js'
import { dailyActivityPage, HomeActivityChanged, readBoardHomeActivity, readNoteHomeActivity } from './homeActivity.js'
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
      await git(['add', 'archive'])
      await git(['commit', '-m', 'Two notes' + trailer], env)
      await fs.writeFile(first, 'Changed')
      await git(['commit', '-am', 'Another version' + trailer], { ...env, GIT_COMMITTER_DATE: '2026-01-01T01:00:00Z' })
      await fs.writeFile(second, 'Not a Nuvyn version')
      await git(['commit', '-am', 'external commit'], { ...env, GIT_COMMITTER_DATE: '2026-01-01T02:00:00Z' })
      db.prepare('INSERT INTO documents (id,path,title,created_at,updated_at) VALUES (?,?,?,?,?)').run(noteId, 'archive/one', 'One', old, old)
      db.prepare('INSERT INTO documents (id,path,title,created_at,updated_at) VALUES (?,?,?,?,?)').run(otherId, 'archive/two', 'Two', old, old)
      const read = () => readNoteHomeActivity(db, root, '2026-01-01', '2026-01-01', 'UTC', now, true)
      let rows = await read()
      expect(rows.map(row => row.item.kind === 'note' ? [row.item.summary, row.item.notes.length] : null)).toEqual([['Another version', 1], ['Two notes', 2]])
      const sha = rows[1]!.item.id
      // Actual version evidence preserves identity across a move, unlike a new Note reusing the old path.
      db.prepare(`INSERT INTO history_metadata_operations (operation_id,vault_id,kind,state,commit_sha,paths_json,expected_hashes_json,created_at,updated_at)
        VALUES (?,?,'capture','committed',?,'[]','{}',?,?)`).run('fixture-op', vault, sha, old, old)
      db.prepare(`INSERT INTO history_metadata_revisions (operation_id,vault_id,commit_sha,path_at_revision,document_id,generation_id,coverage_kind,schema_version,payload_json,payload_digest,captured_at)
        VALUES (?,?,?,?,?,?,'covered',1,'{}','fixture',?)`).run('fixture-op', vault, sha, 'archive/one.md', noteId, noteId, old)
      db.prepare('UPDATE documents SET path = ? WHERE id = ?').run('archive/renamed', noteId)
      db.prepare('DELETE FROM documents WHERE id = ?').run(otherId)
      db.prepare('INSERT INTO documents (id,path,title,created_at,updated_at) VALUES (?,?,?,?,?)').run('replacement', 'archive/one', 'Replacement', now, now)
      rows = await read()
      expect(rows).toHaveLength(1)
      expect(rows[0]?.item).toMatchObject({ kind: 'note', id: sha, notes: [{ id: noteId, title: 'One', historicalPath: 'archive/one' }] })
      db.prepare('DELETE FROM documents WHERE id = ?').run(noteId)
      expect(await read()).toEqual([])
    } finally { db.close(); await fs.rm(root, { recursive: true, force: true }) }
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
