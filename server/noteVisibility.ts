import { promises as fs } from 'node:fs'
import type { Database as DatabaseT } from 'better-sqlite3'
import { canHideNoteItem } from '../shared/noteVisibility.js'
import { captureDurableDirectoryIdentity, type DurableDirectoryIdentity } from './durableDirectoryIdentity.js'
import type { FolderMoveJournalV4 } from './folderMoveTransaction.js'

function hasVisibilitySchema(db: DatabaseT): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hidden_note_directories'").get())
}

const identityKey = (identity: DurableDirectoryIdentity) =>
  [identity.dev, identity.ino, identity.birthtimeNs].join(':')

export function readNoteVisibility(db: DatabaseT | null) {
  const documentIds = new Set<string>()
  const directoryIds = new Set<string>()
  if (db && hasVisibilitySchema(db)) {
    for (const { document_id } of db.prepare('SELECT document_id FROM hidden_note_documents').all() as { document_id: string }[]) {
      documentIds.add(document_id)
    }
    for (const row of db.prepare('SELECT device AS dev, inode AS ino, birthtime_ns AS birthtimeNs FROM hidden_note_directories').all() as DurableDirectoryIdentity[]) {
      directoryIds.add(identityKey(row))
    }
  }
  return {
    documentHidden(path: string, id?: string): boolean {
      return canHideNoteItem(path) && !!id && documentIds.has(id)
    },
    async directoryHidden(path: string, absolute: string): Promise<boolean> {
      if (!directoryIds.size || !canHideNoteItem(path)) return false
      try {
        const stat = await fs.lstat(absolute, { bigint: true })
        return stat.isDirectory() && directoryIds.has(identityKey({
          dev: stat.dev.toString(), ino: stat.ino.toString(), birthtimeNs: stat.birthtimeNs.toString(),
        }))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
      }
    },
  }
}

export function setDocumentHidden(db: DatabaseT, id: string, hidden: boolean): void {
  db.prepare(hidden
    ? 'INSERT OR IGNORE INTO hidden_note_documents (document_id) VALUES (?)'
    : 'DELETE FROM hidden_note_documents WHERE document_id = ?').run(id)
}

export async function setDirectoryHidden(db: DatabaseT, absolute: string, hidden: boolean): Promise<void> {
  const { dev, ino, birthtimeNs } = await captureDurableDirectoryIdentity(absolute)
  db.prepare(hidden
    ? 'INSERT OR IGNORE INTO hidden_note_directories (device, inode, birthtime_ns) VALUES (?, ?, ?)'
    : 'DELETE FROM hidden_note_directories WHERE device = ? AND inode = ? AND birthtime_ns = ?')
    .run(dev, ino, birthtimeNs)
}

/** Atomic rename keeps its generation. Replayable moves create new directories;
 * carry preferences by the verified journal generations (not arbitrary paths).
 * Keep the source generation for idempotent crash replays and inverse moves. */
export function carryReplayableDirectoryVisibility(db: DatabaseT, journal: FolderMoveJournalV4): void {
  if (journal.strategy !== 'replayable-move' || !hasVisibilitySchema(db)) return
  const copy = db.prepare(`
    INSERT OR IGNORE INTO hidden_note_directories (device, inode, birthtime_ns)
    SELECT ?, ?, ? FROM hidden_note_directories
    WHERE device = ? AND inode = ? AND birthtime_ns = ?
  `)
  db.transaction(() => {
    if (journal.destDev && journal.destIno && journal.destBirthtimeNs && journal.sourceBirthtimeNs) {
      copy.run(journal.destDev, journal.destIno, journal.destBirthtimeNs,
        journal.sourceDev, journal.sourceIno, journal.sourceBirthtimeNs)
    }
    const destinations = new Map(journal.destinationDirectoryGenerations?.map(entry => [entry.relativeDirectoryPath, entry]))
    for (const source of journal.directoryGenerations ?? []) {
      const dest = destinations.get(source.relativeDirectoryPath)
      if (!dest?.sourceBirthtimeNs || !source.sourceBirthtimeNs) continue
      copy.run(dest.sourceDev, dest.sourceIno, dest.sourceBirthtimeNs,
        source.sourceDev, source.sourceIno, source.sourceBirthtimeNs)
    }
  })()
}
