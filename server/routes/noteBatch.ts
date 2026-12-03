import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { Hono } from 'hono'
import type { Database as DatabaseT } from 'better-sqlite3'
import { classifyDiaryPath } from '../../shared/diaryProtocol.js'
import { sha256Hex, sha256HexBuffer } from '../atomicTextWrite.js'
import { getDocumentMetadata } from '../documentMetadata.js'
import { withOwnedStructureSubstep, withVaultStructureLock } from '../documentWriteLock.js'
import { listPhysicalMoveEntries } from '../folderMoveTransaction.js'
import { extractLinks } from '../linkIndex.js'
import { withNoteBatchSourceProof } from '../noteBatchSourceProof.js'
import { noteBatchPathAllowed, planNoteBatch, type NoteBatchRequest } from '../noteBatchPlan.js'
import { planNoteFolderMove } from '../noteFolderMovePlan.js'
import { relocatedPath, rewriteNoteRelocation, type NoteRelocation } from '../noteRelocationReferences.js'
import { CONTENT_DIR, isValidPathSyntax, resolveSafeRelativePath } from '../paths.js'
import { listSubtreePaths } from '../tree.js'
import { withOwnedVaultSubstep, withVaultMutation } from '../vaultMutation.js'
import folderRoutes from './folders.js'
import postRoutes from './posts.js'
import { bad, metadataDb } from './shared.js'

type Plan = Awaited<ReturnType<typeof planNoteBatch>>
type Item = Plan['items'][number]
type EntryWitness = { relative: string; hash: string; dev: string; ino: string }
type ReferenceWrite = { source: string; path: string; beforeHash: string; after: string }
type Manifest = {
  version: 1
  plan: Plan
  references: ReferenceWrite[]
  identities: Record<string, string>
  next: number
}

const routes = new Hono()
let checkpointHook: (() => void | Promise<void>) | null = null
export function __setNoteBatchCheckpointHookForTesting(hook: typeof checkpointHook): void { checkpointHook = hook }

function readPending(db: DatabaseT): { operation_id: string; manifest: string } | undefined {
  return db.prepare('SELECT operation_id, manifest FROM note_batch_journal WHERE id = 1').get() as ReturnType<typeof readPending>
}

function checkpoint(db: DatabaseT, operationId: string, manifest: Manifest): void {
  const result = db.prepare('UPDATE note_batch_journal SET manifest = ? WHERE id = 1 AND operation_id = ?')
    .run(JSON.stringify(manifest), operationId)
  if (result.changes !== 1) throw new Error('Note batch no longer owns its checkpoint')
}

function mapNote(source: string, moves: readonly NoteRelocation[]): string {
  for (const move of moves) {
    const target = relocatedPath(source, move)
    if (target !== source) return target
  }
  return source
}

async function referenceImpact(contentDir: string, plan: Plan) {
  const moves = plan.items.flatMap(({ path: source, target, kind }) =>
    target === null ? [] : [{ source, destination: target, kind }])
  const paths: string[] = []
  for (const file of await listSubtreePaths(contentDir, '')) {
    if (!isValidPathSyntax(file) || classifyDiaryPath(file) !== 'outside') continue
    if (await resolveSafeRelativePath(contentDir, file + '.md').then(
      abs => fs.lstat(abs).then(stat => stat.isFile()), () => false,
    )) paths.push(file)
  }
  const writes: ReferenceWrite[] = []
  const skipped: string[] = []
  const external = new Set<string>()
  if (plan.request.action === 'delete') {
    const deleted = new Set(plan.markdownPaths)
    for (const source of paths) {
      if (deleted.has(source)) continue
      const absolute = await resolveSafeRelativePath(contentDir, source + '.md')
      const raw = await fs.readFile(absolute, 'utf8')
      if (extractLinks(raw, source, paths).some(link => deleted.has(link.target))) external.add(source)
    }
  } else {
    const resourceCache = new Map<string, Promise<boolean>>()
    const resourceExists = (resource: string) => {
      const cached = resourceCache.get(resource)
      if (cached) return cached
      const work = resolveSafeRelativePath(contentDir, resource)
        .then(abs => fs.lstat(abs)).then(stat => stat.isFile()).catch(() => false)
      resourceCache.set(resource, work)
      return work
    }
    for (const source of paths) {
      const absolute = await resolveSafeRelativePath(contentDir, source + '.md')
      const bytes = await fs.readFile(absolute)
      let raw: string
      try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
      catch { skipped.push(source); continue }
      const after = await rewriteNoteRelocation(raw, source, moves, paths, resourceExists)
      if (after !== raw) writes.push({ source, path: mapNote(source, moves), beforeHash: sha256Hex(raw), after })
    }
  }
  const revision = sha256Hex(JSON.stringify([plan.revision, writes, [...external].sort(), skipped]))
  return { writes, skipped, external: [...external].sort(), revision }
}

function generationMatches(stat: { dev: bigint; ino: bigint; birthtimeNs: bigint }, item: Item): boolean {
  return String(stat.dev) === item.generation.dev && String(stat.ino) === item.generation.ino
    && String(stat.birthtimeNs) === item.generation.birthtimeNs
}

function filesOf(item: Item): EntryWitness[] {
  if (item.inventory) return item.inventory.entries.map(entry => ({
    relative: entry.relativeFilePath, hash: entry.sourceHash, dev: entry.sourceDev!, ino: entry.sourceIno!,
  }))
  return [{ relative: '', hash: item.hash!, dev: item.generation.dev, ino: item.generation.ino }]
}

function decodeManifest(serialized: string): Manifest {
  const value = JSON.parse(serialized) as Manifest
  if (value?.version !== 1 || !Array.isArray(value.plan?.items)
    || !Number.isInteger(value.next) || value.next < 0 || value.next > value.plan.items.length
    || !Array.isArray(value.references) || typeof value.identities !== 'object' || value.identities === null) {
    throw new Error('invalid Note batch checkpoint')
  }
  return value
}

async function physicalWitness(contentDir: string, item: Item, location: string): Promise<'missing' | 'same-root' | 'replayed' | 'foreign'> {
  if (!noteBatchPathAllowed(location)) return 'foreign'
  const diskPath = location + (item.kind === 'file' ? '.md' : '')
  let file: string
  try { file = await resolveSafeRelativePath(contentDir, diskPath, { allowMissingFinal: true }) }
  catch { return 'foreign' }
  const stat = await fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return 'missing'
  const sameRoot = generationMatches(stat, item)
  if (item.kind === 'file') {
    return stat.isFile() && sameRoot && sha256HexBuffer(await fs.readFile(file)) === item.hash ? 'same-root' : 'foreign'
  }
  if (!stat.isDirectory() || !item.inventory) return 'foreign'
  const live = await listPhysicalMoveEntries(file, undefined, location)
  if (JSON.stringify(live.directories) !== JSON.stringify(item.inventory.directories)) return 'foreign'
  const expected = filesOf(item)
  if (live.entries.length !== expected.length || live.entries.some((entry, i) => {
    const prior = expected[i]!
    return entry.relativeFilePath !== prior.relative || entry.sourceHash !== prior.hash
      || entry.sourceDev !== prior.dev || entry.sourceIno !== prior.ino
  })) return 'foreign'
  // A replayable folder move creates a new root but preserves file
  // generations by hard-linking; an empty foreign folder is not proof.
  return sameRoot ? 'same-root' : expected.length ? 'replayed' : 'foreign'
}

async function executeStep<T>(contentDir: string, run: () => Promise<T>): Promise<T> {
  return withOwnedVaultSubstep(contentDir, () => withOwnedStructureSubstep(run))
}

async function responseOk(response: Response): Promise<void> {
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new Error(body?.error ?? `Note lifecycle step failed (${response.status})`)
  }
}

async function resumeBatch(contentDir: string, db: DatabaseT, operationId: string, manifest: Manifest) {
  const { plan } = manifest
  const updatedReferences: Array<{ path: string; raw: string; mtime: number }> = []
  for (; manifest.next < plan.items.length;) {
    const entry = plan.items[manifest.next]!
    const target = entry.target
    if (!noteBatchPathAllowed(entry.path) || (target !== null && !noteBatchPathAllowed(target))) throw new Error('invalid Note batch journal path')
    const source = await physicalWitness(contentDir, entry, entry.path)
    const destination = target === null ? null : await physicalWitness(contentDir, entry, target)
    if (source === 'missing') {
      if (target === null ? true : destination === 'same-root' || destination === 'replayed') {
        const notes = plan.markdownPaths.filter(note => entry.kind === 'file'
          ? note === entry.path : note.startsWith(entry.path + '/'))
        for (const oldPath of notes) {
          const id = manifest.identities[oldPath]
          if (getDocumentMetadata(db, oldPath)?.id
            || (target !== null && id && getDocumentMetadata(db, target + oldPath.slice(entry.path.length))?.id !== id)) {
            throw new Error(`unreconciled metadata for ${oldPath}`)
          }
        }
      } else {
        throw new Error(`cannot establish ownership of batch destination: ${target}`)
      }
    } else {
      if (source !== 'same-root' || (destination !== null && destination !== 'missing')) {
        throw new Error(`Note batch path changed or destination already exists: ${entry.path}`)
      }
      const headers = { 'content-type': 'application/json' }
      const runStep = (run: () => Promise<Response>) => executeStep(contentDir, () => withNoteBatchSourceProof(
        entry.path,
        async () => {
          if (await physicalWitness(contentDir, entry, entry.path) !== 'same-root') {
            throw new Error(`Note batch source no longer matches preview: ${entry.path}`)
          }
        },
        run,
      ))
      if (target === null) {
        const url = entry.kind === 'folder'
          ? `/api/folders/${entry.path}?recursive=true` : `/api/posts/${entry.path}`
        const router = entry.kind === 'folder' ? folderRoutes : postRoutes
        await responseOk(await runStep(() => Promise.resolve(router.request(url, { method: 'DELETE' }))))
      } else if (entry.kind === 'folder') {
        const movePreview = await planNoteFolderMove(entry.path, target)
        await responseOk(await runStep(() => Promise.resolve(folderRoutes.request(`/api/folders/${entry.path}`, {
          method: 'PATCH', headers,
          body: JSON.stringify({ operation: 'move', newPath: target, revision: movePreview.revision, updateReferences: false }),
        }))))
      } else {
        await responseOk(await runStep(() => Promise.resolve(postRoutes.request(`/api/posts/${entry.path}`, {
          method: 'PATCH', headers,
          body: JSON.stringify({ targetPath: target, noAutoSuffix: true, updateReferences: false }),
        }))))
      }
    }
    await checkpointHook?.()
    manifest.next++
    checkpoint(db, operationId, manifest)
  }
  for (const reference of manifest.references) {
    if (!isValidPathSyntax(reference.path) || classifyDiaryPath(reference.path) !== 'outside') {
      throw new Error('invalid Note batch reference path')
    }
    const absolute = await resolveSafeRelativePath(contentDir, reference.path + '.md')
    const current = await fs.readFile(absolute, 'utf8')
    if (current !== reference.after) {
      if (sha256Hex(current) !== reference.beforeHash) throw new Error(`reference changed during batch: ${reference.path}`)
      const response = await postRoutes.request(`/api/posts/${reference.path}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ raw: reference.after, baseRaw: current }),
      })
      await responseOk(response)
    }
    updatedReferences.push({ path: reference.path, raw: reference.after, mtime: (await fs.stat(absolute)).mtimeMs })
  }
  db.prepare('DELETE FROM note_batch_journal WHERE id = 1 AND operation_id = ?').run(operationId)
  const moves = plan.items.flatMap(item => item.target ? [{ source: item.path, destination: item.target, kind: item.kind }] : [])
  return {
    entries: plan.items.map(({ path, kind, target }) => ({ path, kind, target })),
    mappings: plan.markdownPaths.map(from => ({ from, to: plan.request.action === 'delete' ? null : mapNote(from, moves) })),
    updatedReferences,
  }
}

/** Called after existing per-entry folder/file recovery and before public HTTP. */
export async function recoverNoteBatch(contentDir: string, db: DatabaseT): Promise<void> {
  await withVaultMutation(contentDir, () => withVaultStructureLock(async () => {
    const pending = readPending(db)
    if (!pending) return
    await resumeBatch(contentDir, db, pending.operation_id, decodeManifest(pending.manifest))
  }))
}

routes.post('/api/note-batch/preview', async (c) => {
  const body: unknown = await c.req.json().catch(() => null)
  return withVaultStructureLock(async () => {
    try {
      if (readPending(metadataDb())) return bad(c, 'An unfinished Note batch requires recovery', 409, 'NOTE_BATCH_RECOVERY_REQUIRED')
      const plan = await planNoteBatch(CONTENT_DIR, body)
      const impact = await referenceImpact(CONTENT_DIR, plan)
      return c.json({
        request: plan.request, entries: plan.items.map(({ path, kind, target }) => ({ path, kind, target })),
        markdownPaths: plan.markdownPaths, fileCount: plan.fileCount, folderCount: plan.folderCount,
        referencePaths: plan.request.action === 'delete' ? impact.external : impact.writes.map(write => write.source),
        skippedSources: impact.skipped, revision: impact.revision,
      })
    } catch (error) { return bad(c, (error as Error).message, 409) }
  })
})

routes.post('/api/note-batch/apply', async (c) => {
  const body = await c.req.json().catch(() => null) as { request?: NoteBatchRequest; revision?: unknown; updateReferences?: unknown } | null
  if (!body || typeof body.revision !== 'string') return bad(c, 'batch preview required', 422)
  return withVaultMutation(CONTENT_DIR, () => withVaultStructureLock(async () => {
    const db = metadataDb()
    if (readPending(db)) return bad(c, 'An unfinished Note batch requires recovery', 409, 'NOTE_BATCH_RECOVERY_REQUIRED')
    let plan: Plan
    let impact: Awaited<ReturnType<typeof referenceImpact>>
    try {
      plan = await planNoteBatch(CONTENT_DIR, body.request)
      impact = await referenceImpact(CONTENT_DIR, plan)
      if (impact.revision !== body.revision) return bad(c, 'Note batch preview is stale', 409)
    } catch (error) { return bad(c, (error as Error).message, 409) }
    const operationId = randomUUID()
    const identities: Record<string, string> = {}
    for (const note of plan.markdownPaths) {
      const identity = getDocumentMetadata(db, note)
      if (identity) identities[note] = identity.id
    }
    const manifest: Manifest = { version: 1, plan, next: 0, identities, references: body.updateReferences === true ? impact.writes : [] }
    db.prepare('INSERT INTO note_batch_journal (id, operation_id, manifest) VALUES (1, ?, ?)')
      .run(operationId, JSON.stringify(manifest))
    try {
      return c.json(await resumeBatch(CONTENT_DIR, db, operationId, manifest))
    } catch (error) {
      return bad(c, `Note batch incomplete after ${manifest.next} items; recovery record retained: ${(error as Error).message}`,
        409, 'NOTE_BATCH_RECOVERY_REQUIRED')
    }
  }))
})

export default routes
