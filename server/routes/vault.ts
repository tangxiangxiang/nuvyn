import { promises as fs } from 'node:fs'
import { Hono } from 'hono'
import { canHideNoteItem } from '../../shared/noteVisibility.js'
import { withDocumentWriteLock, withVaultStructureLock } from '../documentWriteLock.js'
import { isPhysicallyContained } from '../documentFileLifecycle.js'
import { setDirectoryHidden, setDocumentHidden } from '../noteVisibility.js'
import { getDocumentMetadata } from '../documentMetadata.js'

import { pendingNoteImportFence } from '../noteImportJournalRead.js'
import { CONTENT_DIR, filePathFor, folderPathFor, isValidPathSyntax } from '../paths.js'
import { buildTree } from '../tree.js'
import { bad, ensureMetadata, metadataDb } from './shared.js'

const vaultRoutes = new Hono()

vaultRoutes.get('/api/tree', async (c) => {
  const tree = await buildTree(CONTENT_DIR, metadataDb())
  return c.json(tree)
})

vaultRoutes.put('/api/tree/visibility', async (c) => {
  const body = await c.req.json().catch(() => null) as
    { path?: unknown; kind?: unknown; hidden?: unknown } | null
  if (!body || typeof body.path !== 'string' || !isValidPathSyntax(body.path)
    || (body.kind !== 'file' && body.kind !== 'folder') || typeof body.hidden !== 'boolean') {
    return bad(c, 'invalid visibility request', 422)
  }
  const { path, kind, hidden } = body
  if (!canHideNoteItem(path)) return bad(c, 'this item cannot be hidden', 403)

  return withVaultStructureLock(() => withDocumentWriteLock(path, async () => {
    const db = metadataDb()
    const absolute = kind === 'folder' ? folderPathFor(path) : filePathFor(path)
    if (pendingNoteImportFence(db)(path) || !await isPhysicallyContained(CONTENT_DIR, absolute)) {
      return bad(c, 'item not found', 404)
    }
    try {
      const stat = await fs.lstat(absolute)
      if (stat.isSymbolicLink() || (kind === 'folder' ? !stat.isDirectory() : !stat.isFile())) {
        return bad(c, 'item not found', 404)
      }
      if (kind === 'folder') {
        await setDirectoryHidden(db, absolute, hidden)
      } else {
        const existing = getDocumentMetadata(db, path)
        const document = existing ?? (hidden
          ? ensureMetadata(path, await fs.readFile(absolute, 'utf8'), stat.mtimeMs)
          : null)
        if (document) setDocumentHidden(db, document.id, hidden)
      }
      return c.json({ ok: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return bad(c, 'item not found', 404)
      return bad(c, 'could not change item visibility', 409)
    }
  }))
})

vaultRoutes.post('/api/files/state', async (c) => {
  const body = await c.req.json().catch(() => null) as { paths?: unknown } | null
  if (!body || !Array.isArray(body.paths) || body.paths.length > 50) return bad(c, 'paths array required')
  const fenced = pendingNoteImportFence(metadataDb())
  const states: Array<{ path: string; exists: boolean; mtime: number; size: number }> = []
  for (const item of body.paths) {
    if (typeof item !== 'string' || !isValidPathSyntax(item)) return bad(c, 'invalid path')
    try {
      if (fenced(item)) { states.push({ path: item, exists: false, mtime: 0, size: 0 }); continue }
      const stat = await fs.stat(filePathFor(item))
      states.push({ path: item, exists: true, mtime: stat.mtimeMs, size: stat.size })
    } catch {
      states.push({ path: item, exists: false, mtime: 0, size: 0 })
    }
  }
  return c.json(states)
})

export default vaultRoutes
