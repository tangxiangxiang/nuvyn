import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isProtectedRoot } from '../shared/archiveProtocol.js'
import { classifyDiaryPath } from '../shared/diaryProtocol.js'
import { normalizeNoteBatchEntries, type NoteBatchEntry } from '../shared/noteBatchProtocol.js'
import { sha256Hex, sha256HexBuffer } from './atomicTextWrite.js'
import { listPhysicalMoveEntries } from './folderMoveTransaction.js'
import { isValidPathSyntax, resolveSafeRelativePath } from './paths.js'
import { listSubtreePaths } from './tree.js'

export interface NoteBatchRequest {
  action: 'move' | 'archive' | 'delete'
  entries: NoteBatchEntry[]
  destination?: string
}

export function noteBatchPathAllowed(value: string): boolean {
  return isValidPathSyntax(value) && !isProtectedRoot(value) && classifyDiaryPath(value) === 'outside'
}

export function parseNoteBatchRequest(input: unknown): NoteBatchRequest {
  if (!input || typeof input !== 'object') throw new Error('batch payload required')
  const req = input as Partial<NoteBatchRequest>
  if (req.action !== 'move' && req.action !== 'archive' && req.action !== 'delete') throw new Error('unknown Note batch action')
  if (!Array.isArray(req.entries) || req.entries.length < 1 || req.entries.length > 100
    || req.entries.some(entry => !entry || typeof entry.path !== 'string' || !noteBatchPathAllowed(entry.path)
      || (entry.kind !== 'file' && entry.kind !== 'folder'))) throw new Error('invalid Note batch selection')
  if (req.action === 'move' && (typeof req.destination !== 'string' || (req.destination !== ''
    && (!isValidPathSyntax(req.destination) || classifyDiaryPath(req.destination) !== 'outside')))) {
    throw new Error('invalid Note batch destination')
  }
  const entries = normalizeNoteBatchEntries(req.entries.map(({ path, kind }) => ({ path, kind })))
  return { action: req.action, entries, ...(req.action === 'move' ? { destination: req.destination } : {}) }
}

export async function planNoteBatch(contentDir: string, input: unknown) {
  const request = parseNoteBatchRequest(input)
  const destination = request.action === 'archive' ? 'archive' : request.destination ?? ''
  const parent = request.action === 'delete' ? null
    : destination ? await resolveSafeRelativePath(contentDir, destination) : contentDir
  const existing = parent
    ? new Set((await fs.readdir(parent)).map(item => item.toLowerCase()))
    : new Set<string>()
  const targets = new Set<string>()
  const markdownPaths: string[] = []
  let folderCount = 0
  let fileCount = 0
  const items = []
  for (const entry of request.entries) {
    const diskPath = entry.path + (entry.kind === 'file' ? '.md' : '')
    const abs = await resolveSafeRelativePath(contentDir, diskPath)
    const stat = await fs.lstat(abs, { bigint: true })
    const target = parent === null ? null : [destination, path.posix.basename(entry.path)].filter(Boolean).join('/')
    if (target !== null) {
      const physicalName = path.posix.basename(target) + (entry.kind === 'file' ? '.md' : '')
      const folded = physicalName.toLowerCase()
      if (!noteBatchPathAllowed(target)
        || target === entry.path
        || (entry.kind === 'folder' && target.startsWith(entry.path + '/'))
        || targets.has(folded) || existing.has(folded)) {
        throw new Error(`conflicting Note batch target: ${target}`)
      }
      targets.add(folded)
    }
    const generation = { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs) }
    if (entry.kind === 'folder') {
      if (!stat.isDirectory()) throw new Error(`not a directory: ${entry.path}`)
      const inventory = await listPhysicalMoveEntries(abs, undefined, entry.path)
      const notes = (await listSubtreePaths(contentDir, entry.path)).filter(noteBatchPathAllowed)
      markdownPaths.push(...notes)
      folderCount += inventory.directories.length + 1
      fileCount += inventory.entries.length
      items.push({ ...entry, kind: 'folder' as const, target, generation, inventory, hash: undefined })
    } else {
      if (!stat.isFile()) throw new Error(`not a Note file: ${entry.path}`)
      const hash = sha256HexBuffer(await fs.readFile(abs))
      fileCount++
      markdownPaths.push(entry.path)
      items.push({ ...entry, kind: 'file' as const, target, generation, hash, inventory: undefined })
    }
  }
  const revision = sha256Hex(JSON.stringify({ request, items }))
  return { request, items, markdownPaths, fileCount, folderCount, revision }
}
