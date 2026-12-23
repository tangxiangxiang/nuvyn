import { createHash } from 'node:crypto'
import { lstatSync, realpathSync, type BigIntStats } from 'node:fs'
import type { Database } from 'better-sqlite3'
import { isFolderBundleExcludedPath } from '../../shared/folderBundleProtocol.js'
import { analyzeDirectMarkdownReferences } from '../../shared/markdown/markdownDependencies.js'
import { imageMimeTypeForPath, isAllowedResourcePath } from '../../shared/markdown/markdownResources.js'
import { NOTE_BUNDLE_LIMITS } from '../../shared/noteBundleLimits.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { NOTE_BUNDLE_OWNERSHIP_SCHEMA_VERSION } from '../databaseSchema.js'
import { readMarkdownResource } from '../markdownResources.js'
import { MigrationError, requireMigration } from '../migration/errors.js'
import { safeName, sameStat } from '../migration/inventory.js'
import { validateBundleRaster, validateBundleSvg } from '../noteBundleImages.js'
import { noteBundleOriginRoot, parseNoteBundleOrigin } from '../noteBundleOrigin.js'
import { isBundleImageTrashIdentity, isBundleResourceLocation, readBundleEntries, type BundleEntry } from '../noteBundleOwnership.js'
import { noteBundleRasterBudget } from '../noteBundleRaster.js'
import { isValidPathSyntax, readSafeRelativeFile, resolveSafeRelativePathDetailed } from '../paths.js'
import { withVaultMutation } from '../vaultMutation.js'
import { withVaultStructureLock } from '../documentWriteLock.js'
import { resetStorageBlockers } from './blockers.js'
import { bindResetMount } from './mountBoundary.js'

type Bytes = { size: number; sha256: string }
type Member = { id: string; path: string; origin: string }
type Evidence = { current(): boolean }
type Witness = { member: Member; file: Evidence; bytes: Bytes }
type Candidate = { kind: 'image' | 'snippet'; importId: string; witness: Witness }
const digest = (bytes: Uint8Array): Bytes => ({ size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') })

function sameRegularFile(first: BigIntStats, next: BigIntStats) {
  return next.isFile() && next.nlink === 1n && first.birthtimeNs === next.birthtimeNs && sameStat(first, next)
}

async function fromStableFile<T>(vault: string, relative: string, signal: AbortSignal,
  sourceMount: () => ReturnType<typeof bindResetMount>, read: () => Promise<T>) {
  const mount = sourceMount()
  const resolved = await resolveSafeRelativePathDetailed(vault, relative, { signal })
  const first = lstatSync(resolved.absolute, { bigint: true })
  requireMigration(first.isFile() && first.nlink === 1n, 'reset-note-bundle-entry-unverifiable')
  mount.assertMember(resolved.absolute, first)
  const evidence = {
    current() {
      try {
        // A case-insensitive lookup may resolve the right bytes under the
        // wrong inventory name. Never persist that alias.
        return realpathSync.native(resolved.absolute) === resolved.absolute && resolved.identities.every(step => {
          if (step.isFinal) {
            const current = lstatSync(step.path, { bigint: true })
            mount.assertMember(step.path, current)
            return sameRegularFile(first, current)
          }
          const stat = lstatSync(step.path)
          return stat.isDirectory() && stat.dev === step.dev && stat.ino === step.ino
        })
      } catch { return false }
    },
  }
  requireMigration(evidence.current(), 'reset-note-bundle-entry-unverifiable')
  const value = await read()
  requireMigration(evidence.current(), 'reset-note-bundle-entry-unverifiable')
  return { value, evidence }
}

/** Old folder imports kept document origin, but discarded file-level evidence.
 * A candidate must be parser-proven and inside the one unambiguous project
 * root of a genuine import. Neither a matching suffix nor a directory name
 * provides ownership. Startup considers independent valid candidates even if
 * some files cannot be proved; Reset retains strict error handling. */
export async function collectLegacyBundleReferences(db: Database, vault: string, known: readonly BundleEntry[],
  signal: AbortSignal, mode: 'reset' | 'reconcile' = 'reset') {
  // A current folder import records the directory as part of its transaction.
  // A backfill must not mint that evidence or prevent later independent
  // backfill of another resource from the same old group.
  vault = realpathSync.native(vault)
  const nativeGroups = new Set(known.filter(entry => entry.kind === 'directory').map(entry => entry.importId))
  const knownPaths = new Set(known.map(entry => entry.name))
  // An explicitly recycled Bundle image is already owned by the durable
  // trash journal. Never re-adopt it from a legacy Note's later reference
  // (the active path is intentionally absent).
  const recycled = db.prepare("SELECT path,resource_id,mime_type,byte_size,sha256 FROM attachment_trash WHERE vault_key=? AND state='trashed'")
    .iterate(attachmentVaultKey(vault)) as Iterable<Parameters<typeof isBundleImageTrashIdentity>[0]>
  for (const row of recycled) if (isBundleImageTrashIdentity(row)) knownPaths.add(row.path)
  const members = db.prepare("SELECT id, path, note_bundle_origin AS origin FROM documents WHERE note_bundle_origin LIKE 'm:%' ORDER BY path LIMIT 40001")
    .all() as Member[]
  requireMigration(members.length <= 40_000, 'reset-note-bundle-inspection-limit')
  const projectRoots = new Map<string, string | null>()
  const eligible = members.flatMap(member => {
    const origin = parseNoteBundleOrigin(member.origin)
    const root = origin && noteBundleOriginRoot(origin, member.path)
    if (!origin || nativeGroups.has(origin.group) || !root || !isValidPathSyntax(member.path) || !isBundleResourceLocation(root)) return []
    const former = projectRoots.get(origin.group)
    projectRoots.set(origin.group, former === undefined || former === root ? root : null)
    return [{ member, origin, root }]
  })

  const candidates = new Map<string, Candidate | null>()
  // Lazy: current-generation or empty Vaults have no legacy evidence to read.
  let mount: ReturnType<typeof bindResetMount> | undefined
  const sourceMount = () => mount ??= bindResetMount(vault, lstatSync(vault, { bigint: true }))
  let noteBytes = 0
  for (const { member, origin, root } of eligible) {
    signal.throwIfAborted()
    if (projectRoots.get(origin.group) !== root) continue
    const note = member.path + '.md'
    const read = await fromStableFile(vault, note, signal, sourceMount,
      () => readSafeRelativeFile(vault, note, undefined, { maxBytes: NOTE_BUNDLE_LIMITS.entryBytes, signal })).catch(error => {
      signal.throwIfAborted()
      if (mode === 'reconcile' || (error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw resetStorageBlockers('reset-note-bundle-entry-unverifiable', 'vault', [note], error)
    })
    if (!Buffer.isBuffer(read?.value)) continue
    const body = read.value
    noteBytes += body.length
    requireMigration(noteBytes <= NOTE_BUNDLE_LIMITS.expandedBytes, 'reset-note-bundle-inspection-limit')
    const analysis = analyzeDirectMarkdownReferences(body.toString('utf8'), member.path)
    if (analysis.unmapped) continue
    let witness: Witness | undefined
    for (const ref of analysis.references) {
      if ((ref.kind !== 'image' && ref.kind !== 'snippet') || !ref.rewrite
        || !ref.target.startsWith(root + '/') || knownPaths.has(ref.target) || !isBundleResourceLocation(ref.target)
        || isFolderBundleExcludedPath(ref.target) || !isAllowedResourcePath(ref.kind, ref.target)) continue
      requireMigration(candidates.size < 100_000 || candidates.has(ref.target), 'reset-note-bundle-inspection-limit')
      try { safeName(ref.target) } catch { if (mode === 'reconcile') continue; throw resetStorageBlockers('reset-note-bundle-entry-unverifiable', 'vault', [note]) }
      const former = candidates.get(ref.target)
      if (former !== undefined) {
        if (former && (former.importId !== origin.group || former.kind !== ref.kind)) candidates.set(ref.target, null)
        continue
      }
      witness ??= { member, file: read.evidence, bytes: digest(body) }
      candidates.set(ref.target, { kind: ref.kind, importId: origin.group, witness })
    }
  }

  const resources = new Map<string, Bytes>()
  const witnesses = new Map<string, Bytes>()
  const proven = new Map<string, Candidate & { file: Evidence; bytes: Bytes }>()
  const budget = noteBundleRasterBudget()
  let bytes = 0
  for (const [name, candidate] of candidates) {
    signal.throwIfAborted()
    if (!candidate) continue
    const { kind, witness } = candidate
    const mime = kind === 'image' ? imageMimeTypeForPath(name) : undefined
    try {
      const { value, evidence } = await fromStableFile(vault, name, signal, sourceMount,
        () => readMarkdownResource(kind, name, signal, vault, async () => null, { exactBytes: true }))
      const input = typeof value.content === 'string' ? Buffer.from(value.content) : value.content
      bytes += input.byteLength
      requireMigration(bytes <= NOTE_BUNDLE_LIMITS.expandedBytes, 'reset-note-bundle-inspection-limit')
      if (mime === 'image/svg+xml') validateBundleSvg(input, name)
      else if (mime) await validateBundleRaster(input, mime, name, signal, budget)
      const verified = digest(input)
      resources.set(name, verified)
      witnesses.set(witness.member.path + '.md', witness.bytes)
      proven.set(name, { ...candidate, file: evidence, bytes: verified })
    } catch (error) {
      signal.throwIfAborted()
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'reset-note-bundle-inspection-limit') throw error
      if (mode === 'reset') throw resetStorageBlockers(code === 'ENOENT' || code === 'resource-unavailable' ? 'reset-note-bundle-entry-missing'
        : 'reset-note-bundle-entry-unverifiable', 'vault', [name], error)
    }
  }
  return { resources, witnesses, proven }
}

/** Called before serving, after all filesystem and metadata recovery. Only
 * existing bytes are registered; no document, directory or file is written. */
export async function reconcileLegacyBundleOwnership(db: Database, vault: string, signal = AbortSignal.timeout(45_000)): Promise<number> {
  const version = db.prepare('SELECT version FROM schema_version').pluck().get() as number
  if (version < NOTE_BUNDLE_OWNERSHIP_SCHEMA_VERSION) return 0
  return withVaultMutation(vault, () => withVaultStructureLock(async () => {
    if (db.prepare("SELECT 1 FROM note_import_journal UNION ALL SELECT 1 FROM note_batch_journal LIMIT 1").get()) return 0
    let known: BundleEntry[]
    try { known = readBundleEntries(db, version) }
    catch (error) {
      // Leave damaged registries available for read-only diagnostics. Never
      // try to repair or overwrite them by attributing files at startup.
      if (error instanceof MigrationError && ['invalid-note-bundle-registration', 'unsafe-path'].includes(error.code)) return 0
      throw error
    }
    const evidence = await collectLegacyBundleReferences(db, vault, known, signal, 'reconcile').catch(error => {
      if (signal.aborted || error?.code === 'reset-note-bundle-inspection-limit') return null
      throw error
    })
    if (!evidence || signal.aborted || !evidence.proven.size) return 0
    const check = db.prepare('SELECT 1 FROM documents WHERE id = ? AND path = ? AND note_bundle_origin = ?')
    const insert = db.prepare(`INSERT INTO note_bundle_entries(path, import_id, kind, byte_size, sha256) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(path) DO NOTHING`)
    return db.transaction(() => {
      let inserted = 0
      for (const [name, candidate] of evidence.proven) {
        signal.throwIfAborted()
        const { member, file } = candidate.witness
        if (!check.get(member.id, member.path, member.origin) || !file.current() || !candidate.file.current()) continue
        inserted += insert.run(name, candidate.importId, candidate.kind === 'image' ? 'project-image' : 'snippet',
          candidate.bytes.size, candidate.bytes.sha256).changes
      }
      return inserted
    }).immediate()
  }))
}
