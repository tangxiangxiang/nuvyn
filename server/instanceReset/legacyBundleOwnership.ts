import { createHash } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { isFolderBundleExcludedPath } from '../../shared/folderBundleProtocol.js'
import { analyzeDirectMarkdownReferences } from '../../shared/markdown/markdownDependencies.js'
import { imageMimeTypeForPath, isAllowedResourcePath } from '../../shared/markdown/markdownResources.js'
import { NOTE_BUNDLE_LIMITS } from '../../shared/noteBundleLimits.js'
import { readMarkdownResource } from '../markdownResources.js'
import { requireMigration } from '../migration/errors.js'
import { safeName } from '../migration/inventory.js'
import { validateBundleRaster, validateBundleSvg } from '../noteBundleImages.js'
import { noteBundleOriginRoot, parseNoteBundleOrigin } from '../noteBundleOrigin.js'
import { isBundleResourceLocation, type BundleEntry } from '../noteBundleOwnership.js'
import { noteBundleRasterBudget } from '../noteBundleRaster.js'
import { isValidPathSyntax, readSafeRelativeFile } from '../paths.js'
import { resetStorageBlockers } from './blockers.js'

type Bytes = { size: number; sha256: string }

/** Older folder imports kept the transaction-issued document origin but
 * discarded the per-file journal on commit. Only parser-proven local
 * dependencies of an imported member can recover ownership without that
 * journal. Neither a matching extension nor directory membership suffices.
 * Do not write inferred registrations back into the source database. */
export async function collectLegacyBundleReferences(db: Database, vault: string, known: readonly BundleEntry[], signal: AbortSignal) {
  const currentGroups = new Set(known.map(entry => entry.importId))
  const knownPaths = new Set(known.map(entry => entry.name))
  const candidates = new Map<string, 'image' | 'snippet'>()
  const witnesses = new Map<string, Bytes>()
  const digest = (bytes: Uint8Array) => ({ size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') })
  let noteBytes = 0
  let processed = 0
  for (const row of db.prepare("SELECT path, note_bundle_origin AS origin FROM documents WHERE note_bundle_origin LIKE 'm:%' ORDER BY path")
    .iterate() as Iterable<{ path: string; origin: string }>) {
    signal.throwIfAborted()
    const origin = parseNoteBundleOrigin(row.origin)
    const root = origin && noteBundleOriginRoot(origin, row.path)
    if (!origin || currentGroups.has(origin.group) || !root || !isValidPathSyntax(row.path) || !isBundleResourceLocation(root)) continue
    requireMigration(++processed <= 40_000, 'reset-note-bundle-inspection-limit')
    const note = row.path + '.md'
    const body = await readSafeRelativeFile(vault, note, undefined, { maxBytes: NOTE_BUNDLE_LIMITS.entryBytes, signal })
      .catch(error => {
        signal.throwIfAborted()
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
        throw resetStorageBlockers('reset-note-bundle-entry-unverifiable', 'vault', [note], error)
      })
    if (!Buffer.isBuffer(body)) continue
    noteBytes += body.length
    requireMigration(noteBytes <= NOTE_BUNDLE_LIMITS.expandedBytes, 'reset-note-bundle-inspection-limit')
    const analysis = analyzeDirectMarkdownReferences(body.toString('utf8'), row.path)
    if (analysis.unmapped) continue
    for (const ref of analysis.references) {
      if ((ref.kind !== 'image' && ref.kind !== 'snippet') || !ref.rewrite
        || !ref.target.startsWith(root + '/') || knownPaths.has(ref.target) || !isBundleResourceLocation(ref.target) || isFolderBundleExcludedPath(ref.target)
        || !isAllowedResourcePath(ref.kind, ref.target)) continue
      requireMigration(candidates.size < 100_000 || candidates.has(ref.target), 'reset-note-bundle-inspection-limit')
      safeName(ref.target)
      candidates.set(ref.target, ref.kind)
      if (!witnesses.has(note)) witnesses.set(note, digest(body))
    }
  }

  const result = new Map<string, Bytes>()
  const budget = noteBundleRasterBudget()
  let bytes = 0
  for (const [name, kind] of candidates) {
    signal.throwIfAborted()
    const mime = kind === 'image' ? imageMimeTypeForPath(name) : undefined
    // The renderer and raw reader enforce the same canonical, no-link path.
    // Check and hash exact bytes, not a sanitized or decoded representation.
    const read = await readMarkdownResource(kind, name, signal, vault, async () => null, { exactBytes: true }).catch(error => {
      signal.throwIfAborted()
      throw resetStorageBlockers(error?.code === 'resource-unavailable' ? 'reset-note-bundle-entry-missing'
        : 'reset-note-bundle-entry-unverifiable', 'vault', [name], error)
    })
    const input = typeof read.content === 'string' ? Buffer.from(read.content) : read.content
    bytes += input.byteLength
    requireMigration(bytes <= NOTE_BUNDLE_LIMITS.expandedBytes, 'reset-note-bundle-inspection-limit')
    try {
      if (mime === 'image/svg+xml') validateBundleSvg(input, name)
      else if (mime) await validateBundleRaster(input, mime, name, signal, budget)
    } catch (error) {
      signal.throwIfAborted()
      throw resetStorageBlockers('reset-note-bundle-entry-unverifiable', 'vault', [name], error)
    }
    result.set(name, digest(input))
  }
  return { resources: result, witnesses }
}
