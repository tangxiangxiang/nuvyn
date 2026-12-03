import { promises as fs } from 'node:fs'
import path from 'node:path'
import { classifyDiaryPath } from '../shared/diaryProtocol.js'
import { sha256Hex } from './atomicTextWrite.js'
import { isNoteFolderReparent } from './documentMutationPolicy.js'
import { listPhysicalMoveEntries } from './folderMoveTransaction.js'
import { CONTENT_DIR, isValidPathSyntax, resolveSafeRelativePath } from './paths.js'
import { relocatedPath, rewriteNoteRelocation } from './noteRelocationReferences.js'
import { listSubtreePaths } from './tree.js'

export interface FolderMoveReference {
  sourcePath: string
  writePath: string
  raw: string
  updated: string
  mtime: number
}

export async function planNoteFolderMove(source: string, destination: string) {
  if (!isNoteFolderReparent(source, destination)) throw new Error('invalid Note folder move endpoints')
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
  const paths: string[] = []
  for (const candidate of await listSubtreePaths(CONTENT_DIR, '')) {
    if (!isValidPathSyntax(candidate) || classifyDiaryPath(candidate) !== 'outside') continue
    const candidateAbs = await resolveSafeRelativePath(CONTENT_DIR, candidate + '.md').catch(() => null)
    if (candidateAbs && (await fs.lstat(candidateAbs).catch(() => null))?.isFile()) paths.push(candidate)
  }
  const move = { source, destination }
  const referencePlans: FolderMoveReference[] = []
  const skippedSources: string[] = []
  const resourceChecks = new Map<string, Promise<boolean>>()
  const resourceExists = (file: string) => {
    const cached = resourceChecks.get(file)
    if (cached) return cached
    const check = resolveSafeRelativePath(CONTENT_DIR, file)
      .then(fileAbs => fs.lstat(fileAbs)).then(stat => stat.isFile()).catch(() => false)
    resourceChecks.set(file, check)
    return check
  }
  for (const sourcePath of paths) {
    const file = await resolveSafeRelativePath(CONTENT_DIR, sourcePath + '.md')
    const bytes = await fs.readFile(file)
    let raw: string
    try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { skippedSources.push(sourcePath); continue }
    const updated = await rewriteNoteRelocation(raw, sourcePath, move, paths, resourceExists)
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
    skippedSources,
  }
  const revision = sha256Hex(JSON.stringify([
    footprint, physical.entries, physical.directories, physical.directoryGenerations,
    referencePlans.map(item => [item.sourcePath, sha256Hex(item.raw), sha256Hex(item.updated)]),
  ]))
  return { ...footprint, revision, referencePlans }
}
