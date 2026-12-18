import { promises as fs } from 'node:fs'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { removeDurableJournal, syncParentDirectoryBestEffort, verifyDirectoryGeneration } from './atomicTextWrite.js'
import { deleteDocumentMetadata } from './documentMetadata.js'
import { captureDurableFile, type CreatedDurableFile } from './durableCreateOnlyFile.js'
import { isDurableDirectoryIdentity, type DurableDirectoryIdentity } from './durableDirectoryIdentity.js'
import { isValidPathSyntax } from './paths.js'
import { recoveryMarkerName } from './technicalNamespace.js'

export type FolderDeleteCleanup = {
  version: 1
  op: 'folder-delete-cleanup'
  folder: string
  token: string
  generation: DurableDirectoryIdentity
  parent: DurableDirectoryIdentity
  identities: Array<{ path: string; id: string; updatedAt: number }>
}
const tokenPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

export function isFolderDeleteCleanup(value: unknown): value is FolderDeleteCleanup {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<FolderDeleteCleanup>
  return record.version === 1 && record.op === 'folder-delete-cleanup'
    && typeof record.folder === 'string' && isValidPathSyntax(record.folder)
    && typeof record.token === 'string' && tokenPattern.test(record.token)
    && isDurableDirectoryIdentity(record.generation) && isDurableDirectoryIdentity(record.parent)
    && Array.isArray(record.identities)
    && record.identities.every(identity => identity && typeof identity.id === 'string' && identity.id.length > 0
      && Number.isSafeInteger(identity.updatedAt) && typeof identity.path === 'string' && isValidPathSyntax(identity.path)
      && (identity.path === record.folder || identity.path.startsWith(record.folder + '/')))
}

async function statIfPresent(filename: string) {
  try { return await fs.lstat(filename) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** After metadata commits, cleanup is forward-only and touches only the
 * generation authorized by this sidecar. The caller owns the Vault writer. */
export async function finishFolderDeleteCleanup(
  db: Database.Database, root: string, journal: CreatedDurableFile, record: FolderDeleteCleanup,
): Promise<void> {
  const publicPath = path.join(root, record.folder)
  const parent = path.dirname(publicPath)
  const base = path.basename(publicPath)
  const staging = path.join(parent, recoveryMarkerName('delete-inflight', base, record.token))

  if (journal.path !== path.join(parent, recoveryMarkerName('delete-manifest', base, record.token))
    || !await verifyDirectoryGeneration(await fs.realpath(parent), record.parent)) {
    throw new Error('folder delete cleanup parent or journal ownership could not be verified')
  }
  const staged = await statIfPresent(staging)
  if (staged && !await verifyDirectoryGeneration(staging, record.generation)) {
    throw new Error('folder delete cleanup staging generation changed')
  }

  // If the process or system interrupted SQLite durability, replay only the
  // identities captured by this delete. A reused public name is never touched.
  if (!await statIfPresent(publicPath)) {
    const matches = db.prepare('SELECT 1 FROM documents WHERE path = ? AND id = ? AND updated_at = ?')
    db.transaction(() => {
      for (const identity of record.identities) {
        if (matches.get(identity.path, identity.id, identity.updatedAt)) deleteDocumentMetadata(db, identity.path)
      }
      // Only after the cleanup journal commits. Failed folder deletion can
      // still restore the original tree without reconstructing this registry.
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'note_bundle_entries'").get()) {
        db.prepare('DELETE FROM note_bundle_entries WHERE path = ? OR path LIKE ?').run(record.folder, record.folder + '/%')
      }
    })()
  }
  if (staged) {
    const currentJournal = await captureDurableFile(journal.path)
    if (!currentJournal || currentJournal.fileIdentity.dev !== journal.fileIdentity.dev
      || currentJournal.fileIdentity.ino !== journal.fileIdentity.ino || currentJournal.contentHash !== journal.contentHash) {
      throw new Error('folder delete cleanup journal changed before removal')
    }
    if (!await verifyDirectoryGeneration(await fs.realpath(parent), record.parent)
      || !await verifyDirectoryGeneration(staging, record.generation)) {
      throw new Error('folder delete cleanup generation changed before removal')
    }
    await fs.rm(staging, { recursive: true })
  }
  await syncParentDirectoryBestEffort(staging)
  await removeDurableJournal(journal)
}
