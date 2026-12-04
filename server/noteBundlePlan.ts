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
import { readPortableBundle } from './noteBundleManifest.js'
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
  const bundle = await readPortableBundle(zip, signal)
  const graph = await analyzeNoteBundleGraph(bundle, signal)
  const entry = bundle.project ? undefined : bundle.roots[0]
  const main = entry && validateNoteImportInput({ name: basename(entry.path), bytes: entry.bytes })
  if (!bundle.project && (!main?.entry.normalizedName || !main.metadata || main.entry.issue)) fail('invalid-bundle-text')

  const logicalPaths = db.prepare(`
    SELECT path FROM documents WHERE substr(path, 1, ?) = ?
    UNION SELECT path FROM metadata_migrations WHERE substr(path, 1, ?) = ?
  `).all(folder.length + 1, folder + '/', folder.length + 1, folder + '/') as Array<{ path: string }>
  const siblingPaths = await fs.readdir(parent.resolution.absolute)
  const occupied = new Set(siblingPaths.flatMap(item => [alias(item), alias(logical(item))]))
  for (const { path } of logicalPaths) {
    const next = path.slice(folder.length + 1).split('/')[0]
    if (next) occupied.add(alias(next))
  }

  const files = [...bundle.resources.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const hasSources = files.some(file => file.path !== entry?.path && (file.kinds.has('include') || file.kinds.has('snippet')))
  const base = bundle.project ? safeSegment(basename(bundle.project.root)) : logical(main!.entry.normalizedName!)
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
  const container = bundle.project || hasSources ? folder + '/' + stem : folder
  let entryPath: string | null = null
  let results = new Map<string, MappedBundleResource>()
  const imageParents = []
  const projectDirectories: string[] = []
  const diagnostics = { degradedNavigation: 0 }
  if (!skipped) {
    const rootDir = bundle.project?.root ?? dirname(entry!.path)
    const localPrefix = rootDir + '/'
    const foreign = new Set([...files.map(file => file.path), ...(bundle.project?.directories ?? [])]
      .filter(source => source.startsWith(localPrefix))
      .map(source => safeSegment(source.slice(localPrefix.length).split('/')[0]!)))
    let external = 'bundle-dependencies'
    for (let n = 2; foreign.has(external); n++) external = 'bundle-dependencies-' + n
    const mapping = new Map<string, string>()
    const folderSources = new Map<string, string>()
    const registerDirectory = (dir: string, original: string) => {
      const previous = folderSources.get(dir)
      if (previous && previous !== original) fail('bundle-destination-collision')
      folderSources.set(dir, original)
    }
    if (bundle.project) for (const source of bundle.project.directories) {
      const parts = source === rootDir ? [] : source.slice(localPrefix.length).split('/')
      const dir = [container, ...parts.map(safeSegment)].join('/')
      if (dir.split('/').length > NOTE_BUNDLE_LIMITS.depth) fail('resource-limit')
      registerDirectory(dir, JSON.stringify([true, ...parts]))
      projectDirectories.push(dir)
    }
    for (const file of files) {
      const source = file.path
      let destination: string
      if (file.kinds.has('board') || (file.kinds.has('image') && !bundle.project)) destination = imageName(seed, source)
      else if (source === entry?.path) destination = container + '/' + (hasSources ? base : stem) + '.md'
      else {
        const local = source.startsWith(localPrefix)
        const rest = source.slice(local ? localPrefix.length : 'vault/'.length)
        const parts = rest.split('/')
        const leaf = parts.pop()!
        const ext = path.posix.extname(leaf)
        const name = bundle.project && file.raw === undefined
          ? leaf : safeSegment(leaf.slice(0, -ext.length)) + (bundle.project ? ext.toLowerCase() : ext)
        const folderPrefix = [container, ...(local ? [] : [external])]
        const canonicalParts = parts.map(safeSegment)
        for (let depth = 1; depth <= parts.length; depth += 1) {
          const dir = [...folderPrefix, ...canonicalParts.slice(0, depth)].join('/')
          const original = JSON.stringify([local, ...parts.slice(0, depth)])
          registerDirectory(dir, original)
        }
        destination = [...folderPrefix, ...canonicalParts, name].join('/')
      }
      if (file.raw !== undefined) validateDocumentMutation({ operation: 'create', destinationPath: logical(destination) })
      if (destination.split('/').length > NOTE_BUNDLE_LIMITS.depth) fail('resource-limit')
      mapping.set(source, destination)
    }
    try { assertUniqueBundlePaths(mapping.values(), projectDirectories) } catch { fail('bundle-destination-collision') }
    // Check logical file/folder aliases too, including a.md versus a/.
    const hierarchy = new Set<string>(projectDirectories.map(alias))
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
    for (let above = dirname(folder); above; above = dirname(above)) hierarchy.delete(alias(above))
    hierarchy.add(alias(folder))
    if (hierarchy.size > NOTE_BUNDLE_LIMITS.entries) fail('resource-limit')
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
    entryPath = entry ? mapping.get(entry.path)! : null
  }

  const collisions = []
  for (const name of siblingPaths.filter(name => watched.includes(alias(logical(name)))).sort()) {
    const stat = await fs.lstat(path.join(parent.resolution.absolute, name), { bigint: true })
    collisions.push([name, String(stat.dev), String(stat.ino), String(stat.mtimeNs), String(stat.ctimeNs)])
  }
  const resourceCount = bundle.project ? files.length - bundle.roots.length : files.filter(file => file.raw === undefined).length
  const documentCount = files.length - resourceCount
  const preview = {
    folder, strategy, title: bundle.project ? basename(bundle.project.root) : main!.metadata!.title, conflict, skipped, entryPath,
    ...(bundle.project ? { projectFolder: container, directoryCount: bundle.project.directories.length } : {}),
    documentCount, resourceCount, externalImages: graph.externalImages,
    degradedNavigation: diagnostics.degradedNavigation,
    missingNavigation: graph.navigation.filter(ref => ref.path === null && ref.reference.kind !== 'anchor').length,
  }
  const revision = hash(JSON.stringify([
    bundle.archiveHash, preview, parent.generation, parent.resolution.identities, imageParents, collisions, projectDirectories,
    [...results.values()].map(file => [file.originalPath, file.path, hash(file.bytes)]),
  ]))
  signal.throwIfAborted()
  return { preview, parent, revision, results, imageParents, projectDirectories, archiveHash: bundle.archiveHash }
}
