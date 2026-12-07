import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { Hono } from 'hono'
import type { Database as DatabaseT } from 'better-sqlite3'
import { classifyDiaryPath } from '../../shared/diaryProtocol.js'
import { sha256Hex, sha256HexBuffer } from '../atomicTextWrite.js'
import { getDocumentMetadata } from '../documentMetadata.js'
import { withOwnedStructureSubstep, withVaultStructureLock } from '../documentWriteLock.js'
import { listPhysicalMoveEntries } from '../folderMoveTransaction.js'
import { createWikiTargetResolver } from '../../shared/linkResolve.js'
import { analyzeDirectMarkdownReferences } from '../../shared/markdown/markdownDependencies.js'
import { readPendingNoteBatch, withNoteBatchReferenceWrite, withNoteBatchSourceProof } from '../noteBatchSourceProof.js'
import { pendingNoteImportFence } from '../noteImportTransaction.js'
import { noteBatchPathAllowed, parseNoteBatchRequest, planNoteBatch, type NoteBatchRequest } from '../noteBatchPlan.js'
import { planNoteFolderMove } from '../noteFolderMovePlan.js'
import { createNoteRelocationReferencePlanner, createRelocationResourceLookup, listNoteRelocationPaths, NoteReferenceMaintenanceError, relocatedPath, resolveNoteRelocationTarget, type NoteRelocation } from '../noteRelocationReferences.js'
import { CONTENT_DIR, isValidPathSyntax, resolveSafeRelativePath } from '../paths.js'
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
let checkpointHook: ((stage: 'before-checkpoint' | 'after-reference-write') => void | Promise<void>) | null = null
export function __setNoteBatchCheckpointHookForTesting(hook: typeof checkpointHook): void { checkpointHook = hook }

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
  const paths = await listNoteRelocationPaths(contentDir, metadataDb())
  const writes: ReferenceWrite[] = []
  const skipped: string[] = []
  const external = new Set<string>()
  const blockedReferences: Array<{ source: string; line: number; reason: string }> = []
  if (plan.request.action === 'delete') {
    const deleted = new Set(plan.markdownPaths)
    const resolve = createWikiTargetResolver(paths)
    const deletedFolders = plan.items.filter(item => item.kind === 'folder').map(item => item.path + '/')
    const deletesResource = (target: string) => (target.endsWith('.md') && deleted.has(target.slice(0, -3)))
      || deletedFolders.some(prefix => target.startsWith(prefix))
    for (const source of paths) {
      if (deleted.has(source)) continue
      const absolute = await resolveSafeRelativePath(contentDir, source + '.md')
      const raw = await fs.readFile(absolute, 'utf8')
      const { references } = analyzeDirectMarkdownReferences(raw, source)
      if (references.some(ref => {
        const linked = resolveNoteRelocationTarget(ref, resolve)
        if (linked?.target && deleted.has(linked.target)) return true
        return ref.relation === 'content' && ref.kind !== 'board' && deletesResource(ref.target)
      })) external.add(source)
    }
  } else {
    const rewrite = createNoteRelocationReferencePlanner(moves, paths, createRelocationResourceLookup(contentDir, metadataDb()))
    for (const source of paths) {
      const absolute = await resolveSafeRelativePath(contentDir, source + '.md')
      const bytes = await fs.readFile(absolute)
      let raw: string
      try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
      catch { skipped.push(source); continue }
      let after: string
      try { after = await rewrite(raw, source) } catch (error) {
        if (!(error instanceof NoteReferenceMaintenanceError)) throw error
        blockedReferences.push({ source: error.source, line: error.line, reason: error.reason })
        continue
      }
      if (after !== raw) writes.push({ source, path: mapNote(source, moves), beforeHash: sha256Hex(raw), after })
    }
  }
  const revision = sha256Hex(JSON.stringify([plan.revision, writes, [...external].sort(), skipped, blockedReferences]))
  return { writes, skipped, blockedReferences, external: [...external].sort(), revision }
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

async function physicalWitness(contentDir: string, item: Item, location: string, applied = new Map<string, string>()): Promise<'missing' | 'same-root' | 'replayed' | 'foreign'> {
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
    if (!stat.isFile()) return 'foreign'
    const hash = sha256HexBuffer(await fs.readFile(file))
    if (sameRoot && hash === item.hash) return 'same-root'
    return applied.get(location) === hash ? 'replayed' : 'foreign'
  }
  if (!stat.isDirectory() || !item.inventory) return 'foreign'
  const live = await listPhysicalMoveEntries(file, undefined, location)
  if (JSON.stringify(live.directories) !== JSON.stringify(item.inventory.directories)) return 'foreign'
  const expected = filesOf(item)
  if (live.entries.length !== expected.length || live.entries.some((entry, i) => {
    const prior = expected[i]!
    if (entry.relativeFilePath !== prior.relative) return true
    if (entry.sourceHash === prior.hash && entry.sourceDev === prior.dev && entry.sourceIno === prior.ino) return false
    const note = entry.relativeFilePath.endsWith('.md') ? location + '/' + entry.relativeFilePath.slice(0, -3) : ''
    return applied.get(note) !== entry.sourceHash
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
  function verifyCompletedIdentities(entry: Item, target: string | null): void {
    const notes = plan.markdownPaths.filter(note => entry.kind === 'file'
      ? note === entry.path : note.startsWith(entry.path + '/'))
    for (const oldPath of notes) {
      const id = manifest.identities[oldPath]
      if (getDocumentMetadata(db, oldPath)?.id
        || (target !== null && id && getDocumentMetadata(db, target + oldPath.slice(entry.path.length))?.id !== id)) {
        throw new Error(`unreconciled metadata for ${oldPath}`)
      }
    }
  }
  // A crash can occur after a reference PUT but before journal removal. Its
  // planned exact bytes are accepted only during the reference phase; all
  // other moved bytes and stable IDs must still prove the completed operation.
  const applied = new Map(manifest.next === plan.items.length
    ? manifest.references.map(ref => [ref.path, sha256Hex(ref.after)] as const) : [])
  for (const entry of plan.items.slice(0, manifest.next)) {
    const target = entry.target
    if (await physicalWitness(contentDir, entry, entry.path) !== 'missing') {
      throw new Error(`completed Note batch source was replaced: ${entry.path}`)
    }
    if (target !== null) {
      const destination = await physicalWitness(contentDir, entry, target, applied)
      if (destination !== 'same-root' && destination !== 'replayed') {
        throw new Error(`completed Note batch destination changed: ${target}`)
      }
    }
    verifyCompletedIdentities(entry, target)
  }
  for (; manifest.next < plan.items.length;) {
    const entry = plan.items[manifest.next]!
    const target = entry.target
    if (!noteBatchPathAllowed(entry.path) || (target !== null && !noteBatchPathAllowed(target))) throw new Error('invalid Note batch journal path')
    const source = await physicalWitness(contentDir, entry, entry.path)
    const destination = target === null ? null : await physicalWitness(contentDir, entry, target)
    if (source === 'missing') {
      if (target === null ? true : destination === 'same-root' || destination === 'replayed') {
        verifyCompletedIdentities(entry, target)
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
    await checkpointHook?.('before-checkpoint')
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
      const response = await withNoteBatchReferenceWrite(reference.path, () => Promise.resolve(
        postRoutes.request(`/api/posts/${reference.path}`, {
          method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ raw: reference.after, baseRaw: current }),
        }),
      ))
      await responseOk(response)
      await checkpointHook?.('after-reference-write')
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
    const pending = readPendingNoteBatch(db)
    if (!pending) return
    await resumeBatch(contentDir, db, pending.operation_id, decodeManifest(pending.manifest))
  }))
}

function batchTouchesPendingImport(request: NoteBatchRequest, fenced: ReturnType<typeof pendingNoteImportFence>): boolean {
  const parent = request.action === 'archive' ? 'archive' : request.destination ?? ''
  return request.entries.some(entry => fenced(entry.path, entry.kind === 'folder')
    || (request.action !== 'delete' && fenced(
      [parent, entry.path.split('/').at(-1)].filter(Boolean).join('/'), entry.kind === 'folder',
    )))
}

routes.post('/api/note-batch/preview', async (c) => {
  const body: unknown = await c.req.json().catch(() => null)
  return withVaultStructureLock(async () => {
    try {
      if (readPendingNoteBatch(metadataDb())) return bad(c, 'An unfinished Note batch requires recovery', 409, 'NOTE_BATCH_RECOVERY_REQUIRED')
      const request = parseNoteBatchRequest(body)
      if (batchTouchesPendingImport(request, pendingNoteImportFence(metadataDb()))) {
        return bad(c, 'Note import recovery is required', 409, 'NOTE_IMPORT_RECOVERY_REQUIRED')
      }
      const plan = await planNoteBatch(CONTENT_DIR, request)
      const impact = await referenceImpact(CONTENT_DIR, plan)
      return c.json({
        request: plan.request, entries: plan.items.map(({ path, kind, target }) => ({ path, kind, target })),
        markdownPaths: plan.markdownPaths, fileCount: plan.fileCount, folderCount: plan.folderCount,
        referencePaths: plan.request.action === 'delete' ? impact.external : impact.writes.map(write => write.source),
        skippedSources: impact.skipped, blockedReferences: impact.blockedReferences, revision: impact.revision,
      })
    } catch (error) { return bad(c, (error as Error).message, 409) }
  })
})

routes.post('/api/note-batch/apply', async (c) => {
  const body = await c.req.json().catch(() => null) as { request?: NoteBatchRequest; revision?: unknown; updateReferences?: unknown } | null
  if (!body || typeof body.revision !== 'string') return bad(c, 'batch preview required', 422)
  return withVaultMutation(CONTENT_DIR, () => withVaultStructureLock(async () => {
    const db = metadataDb()
    if (readPendingNoteBatch(db)) return bad(c, 'An unfinished Note batch requires recovery', 409, 'NOTE_BATCH_RECOVERY_REQUIRED')
    let plan: Plan
    let impact: Awaited<ReturnType<typeof referenceImpact>>
    try {
      const request = parseNoteBatchRequest(body.request)
      const fenced = pendingNoteImportFence(db)
      if (batchTouchesPendingImport(request, fenced)) return bad(c, 'Note import recovery is required', 409, 'NOTE_IMPORT_RECOVERY_REQUIRED')
      plan = await planNoteBatch(CONTENT_DIR, request)
      impact = await referenceImpact(CONTENT_DIR, plan)
      if (body.updateReferences === true && impact.writes.some(write => fenced(write.source) || fenced(write.path))) {
        return bad(c, 'Note import recovery is required', 409, 'NOTE_IMPORT_RECOVERY_REQUIRED')
      }
      if (impact.revision !== body.revision) return bad(c, 'Note batch preview is stale', 409)
      if (body.updateReferences === true && impact.blockedReferences.length) {
        const blocked = impact.blockedReferences[0]!
        return bad(c, `Cannot safely maintain a reference in ${blocked.source}:${blocked.line} (${blocked.reason})`, 409, 'NOTE_REFERENCE_UNSAFE')
      }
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
      const moves = plan.items.flatMap(item => item.target ? [{ source: item.path, destination: item.target, kind: item.kind }] : [])
      const protectedPaths = [...new Set([
        ...plan.markdownPaths,
        ...plan.markdownPaths.map(note => mapNote(note, moves)),
        ...manifest.references.flatMap(reference => [reference.source, reference.path]),
      ])]
      c.header('Cache-Control', 'no-store')
      return c.json({
        error: `Note batch incomplete after ${manifest.next} items; recovery record retained: ${(error as Error).message}`,
        code: 'NOTE_BATCH_RECOVERY_REQUIRED', details: { protectedPaths },
      }, 409)
    }
  }))
})

export default routes
