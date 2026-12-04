import { promises as fs } from 'node:fs'
import path from 'node:path'
import { sha256Hex } from './atomicTextWrite.js'
import { isNoteFolderReparent } from './documentMutationPolicy.js'
import { listPhysicalMoveEntries } from './folderMoveTransaction.js'
import { CONTENT_DIR, resolveSafeRelativePath } from './paths.js'
import { createNoteRelocationReferencePlanner, createRelocationResourceLookup, listNoteRelocationPaths, NoteReferenceMaintenanceError, relocatedPath } from './noteRelocationReferences.js'
import { pendingNoteImportFence } from './noteImportTransaction.js'
import { metadataDb } from './routes/shared.js'

export interface FolderMoveReference {
  sourcePath: string
  writePath: string
  raw: string
  updated: string
  mtime: number
}

export async function planNoteFolderMove(source: string, destination: string) {
  if (!isNoteFolderReparent(source, destination)) throw new Error('invalid Note folder move endpoints')
  const db = metadataDb()
  const fenced = pendingNoteImportFence(db)
  if (fenced(source, true) || fenced(destination, true)) throw new Error('NOTE_IMPORT_RECOVERY_REQUIRED: Note import recovery is required.')
  const src = await resolveSafeRelativePath(CONTENT_DIR, source)
  const dest = await resolveSafeRelativePath(CONTENT_DIR, destination, { allowMissingFinal: true })
  if (!(await fs.lstat(src)).isDirectory()) throw new Error('source must be a folder')
  const destinationStat = await fs.lstat(dest).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (destinationStat) throw new Error('destination exists')
  const peers = await fs.readdir(path.dirname(dest))
  if (peers.some(peer => peer.toLowerCase() === path.basename(dest).toLowerCase())) {
    throw new Error('case-insensitive destination conflict')
  }
  const physical = await listPhysicalMoveEntries(src, () => null, source)
  const paths = await listNoteRelocationPaths(CONTENT_DIR, db)
  const move = { source, destination }
  const referencePlans: FolderMoveReference[] = []
  const skippedSources: string[] = []
  const blockedReferences: Array<{ source: string; line: number; reason: string }> = []
  const rewrite = createNoteRelocationReferencePlanner(move, paths, createRelocationResourceLookup(CONTENT_DIR, db))
  for (const sourcePath of paths) {
    const file = await resolveSafeRelativePath(CONTENT_DIR, sourcePath + '.md')
    const bytes = await fs.readFile(file)
    let raw: string
    try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { skippedSources.push(sourcePath); continue }
    let updated: string
    try { updated = await rewrite(raw, sourcePath) }
    catch (error) {
      if (!(error instanceof NoteReferenceMaintenanceError)) throw error
      blockedReferences.push({ source: error.source, line: error.line, reason: error.reason })
      continue
    }
    if (updated !== raw) referencePlans.push({
      sourcePath, writePath: relocatedPath(sourcePath, move), raw, updated, mtime: 0,
    })
  }
  const markdownPaths = paths.filter(candidate => relocatedPath(candidate, move) !== candidate)
  const footprint = {
    source, destination, markdownPaths,
    directoryCount: physical.directories.length,
    fileCount: physical.entries.length,
    referencePaths: referencePlans.map(item => item.sourcePath),
    skippedSources, blockedReferences,
  }
  const revision = sha256Hex(JSON.stringify([
    footprint, physical.entries, physical.directories, physical.directoryGenerations,
    referencePlans.map(item => [item.sourcePath, sha256Hex(item.raw), sha256Hex(item.updated)]),
  ]))
  return { ...footprint, revision, referencePlans }
}
