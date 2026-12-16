import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { BOARD_RECYCLE_BIN_RETENTION_MS } from '../../shared/boardProtocol.js'
import { applyMigrations } from '../db.js'
import { startBoardRecycleBinMaintenance } from './recycleBinMaintenance.js'
import { createBoardService } from './service.js'

it('sweeps expired Boards asynchronously on startup and leaves other Boards intact', async () => {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-board-recycle-sweep-'))
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
  const old = createBoardService(db, { now: () => Date.now() - BOARD_RECYCLE_BIN_RETENTION_MS - 1, vault })
  const current = createBoardService(db, { vault })
  const expired = old.createBoard().metadata.id
  const recent = current.createBoard().metadata.id
  const active = current.createBoard().metadata.id
  old.deleteBoard(expired)
  current.deleteBoard(recent)
  const stop = startBoardRecycleBinMaintenance(db, vault)
  try {
    expect(current.listTrashedBoards().map(board => board.id)).toContain(expired)
    await vi.waitFor(() => {
      expect(current.listTrashedBoards().map(board => board.id)).toEqual([recent])
    })
    expect(current.listBoards().map(board => board.id)).toEqual([active])
  } finally {
    await stop()
    db.close()
    await fs.rm(vault, { recursive: true, force: true })
  }
})
