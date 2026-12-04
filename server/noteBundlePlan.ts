import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { basename, dirname } from '../shared/linkResolve.js'
import { assertUniqueBundlePaths } from '../shared/markdownBundlePaths.js'
import type { NoteImportStrategy } from '../shared/noteImportProtocol.js'
import { toLocalSlug } from '../src/lib/slug.js'
import { validateDocumentMutation } from './documentMutationPolicy.js'
import { analyzeNoteBundleGraph } from './noteBundleGraph.js'
import { readNoteBundle } from './noteBundleManifest.js'
import { rewriteNoteBundle, type MappedBundleResource } from './noteBundleRewrite.js'
import { NOTE_BUNDLE_LIMITS, NoteBundleValidationError } from './noteBundleZip.js'
import { inspectNoteImportFolder, validateNoteImportInput } from './noteImportPlan.js'
import { resolveSafeRelativePathDetailed } from './paths.js'

const logical = (path: string) => path.replace(/\.md$/iu, '')
const alias = (path: string) => path.normalize('NFC').toLowerCase()
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const imageFolder = 'attachments/images'

function fail(code: string): never { throw new NoteBundleValidationError(code) }
function safeSegment(segment: string): string {
  const slug = toLocalSlug(segment).slice(0, 200).replace(/-+$/u, '') || 'part-' + hash(segment).slice(0, 12)
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/u.test(slug) ? 'part-' + slug : slug
}

async function inspectOptionalDirectory(root: string, names: readonly string[]) {
  const observations = []
  for (let i = 1; i <= names.length; i++) {
    const relative = names.slice(0, i).join('/')
    let resolution
    try {
      resolution = await resolveSafeRelativePathDetailed(root, relative, { allowMissingFinal: true })
    } catch { fail('invalid-bundle-destination') }
    let stat
    try { stat = await fs.lstat(resolution.absolute, { bigint: true }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        observations.push([relative, null])
        break
      }
      throw error
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('invalid-bundle-destination')
    observations.push([relative, [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]])
  }
  return observations
}

function imageName(seed: string, original: string): string {
  const bytes = hash(JSON.stringify([seed, original]))
  // A deterministic per-preview UUID. Repeating the entire import from a new
  // preview uses a new seed and does not coalesce independent identities.
  const id = [bytes.slice(0, 8), bytes.slice(8, 12), '4' + bytes.slice(13, 16), '8' + bytes.slice(17, 20), bytes.slice(20, 32)].join('-')
  return imageFolder + '/' + id + path.posix.extname(original).toLowerCase()
}

/** Read-only preview; no staging, metadata inserts, or receipt mutations. */
export async function planNoteBundle(
  root: string, db: Database, folder: string, strategy: NoteImportStrategy,
  zip: Uint8Array, seed: string, existingNotePaths: readonly string[], requestSignal: AbortSignal,
) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(NOTE_BUNDLE_LIMITS.verificationMs)])
  const parent = await inspectNoteImportFolder(root, folder)
  const bundle = await readNoteBundle(zip, signal)
  const graph = await analyzeNoteBundleGraph(bundle, signal)
  const main = validateNoteImportInput({ name: basename(bundle.entry.path), bytes: bundle.entry.bytes })
  if (!main.entry.normalizedName || !main.metadata || main.entry.issue) fail('invalid-bundle-text')

  const logicalPaths = db.prepare(`
    SELECT path FROM documents WHERE path LIKE ?
    UNION SELECT path FROM metadata_migrations WHERE path LIKE ?
  `).all(folder + '/%', folder + '/%') as Array<{ path: string }>
  const siblingPaths = await fs.readdir(parent.resolution.absolute)
  const occupied = new Set(siblingPaths.flatMap(item => [alias(item), alias(logical(item))]))
  for (const { path } of logicalPaths) {
    const next = path.slice(folder.length + 1).split('/')[0]
    if (next) occupied.add(alias(next))
  }

  const files = [...bundle.resources.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const hasSources = files.some(file => file.path !== bundle.entry.path && (file.kinds.has('include') || file.kinds.has('snippet')))
  const base = logical(main.entry.normalizedName)
  const conflict = occupied.has(alias(base))
  let stem = base
  const watched = [base]
  if (conflict && strategy === 'keep-both') {
    for (let n = 1; occupied.has(alias(stem)); n += 1) {
      stem = base + '-' + n
      watched.push(stem)
    }
  }
  const skipped = conflict && strategy === 'skip'
  const container = hasSources ? folder + '/' + stem : folder
  let entryPath: string | null = null
  let results = new Map<string, MappedBundleResource>()
  const imageParents = []
  const diagnostics = { degradedNavigation: 0 }
  if (!skipped) {
    const rootDir = dirname(bundle.entry.path)
    const localPrefix = rootDir + '/'
    const foreign = new Set(files.filter(file => file.path.startsWith(localPrefix))
      .map(file => safeSegment(file.path.slice(localPrefix.length).split('/')[0]!)))
    let external = 'bundle-dependencies'
    for (let n = 2; foreign.has(external); n++) external = 'bundle-dependencies-' + n
    const mapping = new Map<string, string>()
    const folderSources = new Map<string, string>()
    for (const file of files) {
      const source = file.path
      let destination: string
      if (file.kinds.has('image') || file.kinds.has('board')) destination = imageName(seed, source)
      else if (source === bundle.entry.path) destination = container + '/' + (hasSources ? base : stem) + '.md'
      else {
        const local = source.startsWith(localPrefix)
        const rest = source.slice(local ? localPrefix.length : 'vault/'.length)
        const parts = rest.split('/')
        const leaf = parts.pop()!
        const ext = path.posix.extname(leaf)
        const name = safeSegment(leaf.slice(0, -ext.length)) + ext
        const folderPrefix = [container, ...(local ? [] : [external])]
        const canonicalParts = parts.map(safeSegment)
        for (let depth = 1; depth <= parts.length; depth += 1) {
          const dir = [...folderPrefix, ...canonicalParts.slice(0, depth)].join('/')
          const original = JSON.stringify([local, ...parts.slice(0, depth)])
          const previous = folderSources.get(dir)
          if (previous && previous !== original) fail('bundle-destination-collision')
          folderSources.set(dir, original)
        }
        destination = [...folderPrefix, ...canonicalParts, name].join('/')
      }
      if (file.raw !== undefined) validateDocumentMutation({ operation: 'create', destinationPath: logical(destination) })
      if (destination.split('/').length > NOTE_BUNDLE_LIMITS.depth) fail('resource-limit')
      mapping.set(source, destination)
    }
    try { assertUniqueBundlePaths(mapping.values()) } catch { fail('bundle-destination-collision') }
    // Check logical file/folder aliases too, including a.md versus a/.
    const hierarchy = new Set<string>()
    for (const destination of mapping.values()) {
      let above = dirname(destination)
      while (above) {
        hierarchy.add(alias(above))
        above = dirname(above)
      }
    }
    if ([...mapping.values()].some(destination => destination.endsWith('.md') && hierarchy.has(alias(logical(destination))))) {
      fail('bundle-destination-collision')
    }
    const imagePaths = [...mapping.values()].filter(value => value.startsWith(imageFolder + '/'))
    if (imagePaths.length) {
      imageParents.push(...await inspectOptionalDirectory(root, imageFolder.split('/')))
      const deepest = imageParents.at(-1)
      if (deepest?.[0] === imageFolder && deepest[1]) {
        const contents = new Set((await fs.readdir(path.join(root, imageFolder))).map(alias))
        if (imagePaths.some(value => contents.has(alias(basename(value))))) fail('bundle-destination-collision')
      }
    }
    results = await rewriteNoteBundle(bundle, graph, mapping, existingNotePaths, signal, diagnostics)
    if ([...results.values()].reduce((total, file) => total + file.bytes.byteLength, 0) > NOTE_BUNDLE_LIMITS.expandedBytes) fail('resource-limit')
    entryPath = mapping.get(bundle.entry.path)!
  }

  const collisions = []
  for (const name of siblingPaths.filter(name => watched.includes(alias(logical(name)))).sort()) {
    const stat = await fs.lstat(path.join(parent.resolution.absolute, name), { bigint: true })
    collisions.push([name, String(stat.dev), String(stat.ino), String(stat.mtimeNs), String(stat.ctimeNs)])
  }
  const resourceCount = files.filter(file => file.raw === undefined).length
  const documentCount = files.length - resourceCount
  const preview = {
    folder, strategy, title: main.metadata.title, conflict, skipped, entryPath,
    documentCount, resourceCount, externalImages: graph.externalImages,
    degradedNavigation: diagnostics.degradedNavigation,
    missingNavigation: graph.navigation.filter(ref => ref.path === null && ref.reference.kind !== 'anchor').length,
  }
  const revision = hash(JSON.stringify([
    bundle.archiveHash, preview, parent.generation, parent.resolution.identities, imageParents, collisions,
    [...results.values()].map(file => [file.originalPath, file.path, hash(file.bytes)]),
  ]))
  signal.throwIfAborted()
  return { preview, parent, revision, results, imageParents, archiveHash: bundle.archiveHash }
}
