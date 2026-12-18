import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { Database } from 'better-sqlite3'
import { assertBundlePath, assertUniqueBundlePaths } from '../shared/markdownBundlePaths.js'
import { isFolderBundleExcludedPath, type FolderBundleInventory } from '../shared/folderBundleProtocol.js'
import { isNoteImportNamespace } from '../shared/noteImportProtocol.js'
import { isAllowedResourcePath, resolveLogicalResourceReference } from '../shared/markdown/markdownResources.js'
import { LATEST_SCHEMA_VERSION } from './databaseSchema.js'
import { readBundleEntries } from './noteBundleOwnership.js'
import { getDocumentMetadata } from './documentMetadata.js'
import { NOTE_BUNDLE_LIMITS, NoteBundleValidationError } from './noteBundleZip.js'
import { pendingNoteImportFence } from './noteImportJournalRead.js'
import { noteBundleDependencyRevision, noteBundleOriginRoot, parseNoteBundleOrigin } from './noteBundleOrigin.js'
import { validateNoteImportInput } from './noteImportPlan.js'
import { isValidPathSyntax, readSafeRelativeFile, resolveSafeRelativePathDetailed, verifySafePathResolution } from './paths.js'
import { listVaultNotePaths } from './tree.js'

function fail(code: string): never { throw new NoteBundleValidationError(code) }

export async function inspectFolderBundle(root: string, db: Database, folder: string, requestSignal: AbortSignal) {
  if (!isValidPathSyntax(folder) || !isNoteImportNamespace(folder) || isFolderBundleExcludedPath(folder)) fail('protected-resource')
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(NOTE_BUNDLE_LIMITS.verificationMs)])
  const protectedPath = pendingNoteImportFence(db)
  if (protectedPath(folder)) fail('resource-changed')
  const result: FolderBundleInventory = { sourceFolder: folder, directories: [], documents: [], resources: [], excludedFiles: [], notePaths: [] }
  const hash = createHash('sha256')
  const bundleEntries = new Map(readBundleEntries(db, LATEST_SCHEMA_VERSION, folder).map(entry => [entry.name, entry]))
  const readOrigin = db.prepare('SELECT note_bundle_origin FROM documents WHERE id = ?')
    .pluck()
  const groups = new Map<string, number>()
  let visited = 0
  let bytes = 0
  const excluded = (relative: string) => {
    if (relative.length > 1024 || result.excludedFiles.length >= NOTE_BUNDLE_LIMITS.entries) fail('resource-limit')
    result.excludedFiles.push(relative)
  }
  async function walk(relative: string) {
    signal.throwIfAborted()
    if (relative.split('/').length >= NOTE_BUNDLE_LIMITS.depth || result.directories.length >= NOTE_BUNDLE_LIMITS.entries - 2) fail('resource-limit')
    try { assertBundlePath(relative) } catch { fail('invalid-bundle-path') }
    const directory = await resolveSafeRelativePathDetailed(root, relative)
    const resolution = { ...directory, identities: directory.identities.map(step => ({ ...step, isFinal: false })) }
    const stat = await fs.lstat(resolution.absolute, { bigint: true })
    if (!stat.isDirectory()) fail('resource-unavailable')
    result.directories.push(relative)
    const registered = bundleEntries.get(relative)
    if (registered && registered.kind !== 'directory') fail('resource-changed')
    bundleEntries.delete(relative)
    const dir = await fs.opendir(resolution.absolute)
    const children = []
    for await (const entry of dir) {
      if (++visited > 4096) fail('resource-limit')
      children.push(entry)
    }
    await verifySafePathResolution(resolution)
    children.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    hash.update(JSON.stringify([relative, String(stat.dev), String(stat.ino), String(stat.birthtimeNs), String(stat.mtimeNs), String(stat.ctimeNs)]))
    for (const entry of children) {
      signal.throwIfAborted()
      const child = relative + '/' + entry.name
      if (entry.name.startsWith('.') || entry.name.includes('.nuvyn-')) continue
      const logical = child.replace(/\.md$/u, '')
      if (protectedPath(child) || (child !== logical && protectedPath(logical))) fail('resource-changed')
      if (isFolderBundleExcludedPath(child)) { excluded(child); continue }
      if (entry.isDirectory()) { await walk(child); continue }
      if (!entry.isFile()) { excluded(child); continue }
      try { assertBundlePath(child) } catch { excluded(child); continue }
      const typed = resolveLogicalResourceReference(undefined, '@/' + child) === child
      const document = child.endsWith('.md') && isValidPathSyntax(logical)
      const kind = typed && isAllowedResourcePath('image', child) ? 'image'
        : typed && !/\.md$/iu.test(child) && isAllowedResourcePath('snippet', child) ? 'snippet' : null
      if (!document && !kind) { excluded(child); continue }
      const identity = await resolveSafeRelativePathDetailed(root, child)
      const file = await fs.lstat(identity.absolute, { bigint: true })
      if (!file.isFile()) fail('resource-changed')
      if (process.platform !== 'win32' && (file.mode & 0o111n)) { excluded(child); continue }
      if (file.size > BigInt(NOTE_BUNDLE_LIMITS.entryBytes)) fail('resource-limit')
      bytes += Number(file.size)
      if (bytes > NOTE_BUNDLE_LIMITS.expandedBytes
        || result.documents.length + result.resources.length >= NOTE_BUNDLE_LIMITS.resources) fail('resource-limit')
      hash.update(JSON.stringify([child, String(file.dev), String(file.ino), String(file.birthtimeNs), String(file.mtimeNs), String(file.ctimeNs)]))
      if (document) {
        const raw = await readSafeRelativeFile(root, child, undefined, { maxBytes: NOTE_BUNDLE_LIMITS.entryBytes, signal })
        if (!Buffer.isBuffer(raw)) fail('resource-changed')
        const parsed = validateNoteImportInput({ name: entry.name, bytes: raw })
        if (parsed.entry.issue) fail('invalid-bundle-text')
        const stored = getDocumentMetadata(db, logical)
        if (stored) {
          const { title, tags, summary, createdAt, updatedAt } = stored
          const metadata = { title, tags, summary, createdAt, updatedAt }
          const origin = parseNoteBundleOrigin(readOrigin.get(stored.id))
          const projectRoot = origin && noteBundleOriginRoot(origin, logical)
          if (origin && projectRoot && (origin.role === 'member'
            || origin.revision === noteBundleDependencyRevision(parsed.raw, metadata, projectRoot, logical))) {
            const scope = origin.group + '\0' + projectRoot
            const group = groups.get(scope) ?? groups.size + 1
            groups.set(scope, group)
            result.documents.push({ path: child, raw: parsed.raw, metadata, importOrigin: { group, role: origin.role } })
          } else result.documents.push({ path: child, raw: parsed.raw, metadata })
          hash.update(stored.id)
        } else result.documents.push({ path: child, raw: parsed.raw })
      } else if (kind) {
        const registered = bundleEntries.get(child)
        if (registered) {
          if (registered.kind === 'directory' || registered.size !== Number(file.size)
            || (registered.kind === 'project-image' ? 'image' : 'snippet') !== kind) fail('resource-changed')
          const raw = await readSafeRelativeFile(root, child, undefined, { maxBytes: NOTE_BUNDLE_LIMITS.entryBytes, signal })
          if (!Buffer.isBuffer(raw) || createHash('sha256').update(raw).digest('hex') !== registered.sha256) fail('resource-changed')
          bundleEntries.delete(child)
        }
        result.resources.push({ path: child, kind })
      }
    }
    await verifySafePathResolution(resolution)
    const after = await fs.lstat(resolution.absolute, { bigint: true })
    if (after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs) fail('resource-changed')
  }
  await walk(folder)
  if (bundleEntries.size) fail('resource-unavailable')
  try {
    assertUniqueBundlePaths([...result.documents, ...result.resources].map(entry => entry.path), result.directories)
  } catch { fail('invalid-bundle-path') }
  result.notePaths = await listVaultNotePaths(root, signal, db)
  hash.update(JSON.stringify([result.directories, result.resources, result.excludedFiles, result.notePaths]))
  for (const document of result.documents) {
    hash.update(JSON.stringify([document.path, document.metadata ?? null, document.importOrigin ?? null, Buffer.byteLength(document.raw)]))
    hash.update(document.raw)
  }
  return { inventory: result, revision: hash.digest('hex') }
}
