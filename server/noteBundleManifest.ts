import { createHash } from 'node:crypto'
import { isFolderBundleExcludedPath, type FolderBundleMetadata } from '../shared/folderBundleProtocol.js'
import { basename, dirname } from '../shared/linkResolve.js'
import { MAX_DOCUMENT_TAGS, validatePersistentTag } from '../shared/tagNormalization.js'
import { isNoteImportNamespace } from '../shared/noteImportProtocol.js'
import { isManagedDiaryPath } from '../shared/diaryProtocol.js'
import { parseBoardReference } from '../shared/markdown/boardReferences.js'
import {
  imageMimeTypeForPath, isAllowedResourcePath, MAX_EXPANDED_MARKDOWN_BYTES, MAX_INCLUDE_BYTES, MAX_SNIPPET_BYTES,
  resolveLogicalResourceReference,
} from '../shared/markdown/markdownResources.js'
import { validateNoteImportInput } from './noteImportPlan.js'
import { noteBundleRasterBudget } from './noteBundleRaster.js'
import { validateBundleRaster, validateBundleSvg } from './noteBundleImages.js'
import { NOTE_BUNDLE_LIMITS, NoteBundleValidationError, readNoteBundleArchive } from './noteBundleZip.js'

const utf8 = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true })
const kinds = ['document', 'include', 'snippet', 'image', 'board'] as const
type ResourceKind = typeof kinds[number]

export interface ValidatedBundleResource {
  path: string
  kinds: ReadonlySet<ResourceKind>
  /** Persistable bytes; the static SVG policy may normalize the input. */
  bytes: Uint8Array
  raw?: string
  metadata?: FolderBundleMetadata
}

function fail(code = 'invalid-bundle-manifest'): never { throw new NoteBundleValidationError(code) }
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function resourceKind(value: unknown): value is ResourceKind { return kinds.some(kind => kind === value) }
function sourceLocation(value: unknown): value is { sourcePath: string; line: number } {
  return object(value) && typeof value.sourcePath === 'string' && value.sourcePath.length <= 1024
    && typeof value.line === 'number' && Number.isSafeInteger(value.line) && value.line > 0
}

function parseMetadata(value: unknown): FolderBundleMetadata | undefined {
  if (value === undefined) return
  if (!object(value) || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 1024
    || typeof value.summary !== 'string' || value.summary.length > 16_384
    || !Array.isArray(value.tags) || value.tags.length > MAX_DOCUMENT_TAGS
    || !value.tags.every(tag => validatePersistentTag(tag).ok)
    || Object.keys(value).some(key => !['title', 'summary', 'tags', 'createdAt', 'updatedAt'].includes(key))) fail()
  const timestamp = (time: unknown) => time === undefined || (typeof time === 'number' && Number.isSafeInteger(time)
    && time >= 0 && time <= 8_640_000_000_000_000)
  if (!timestamp(value.createdAt) || !timestamp(value.updatedAt)
    || (typeof value.createdAt === 'number' && typeof value.updatedAt === 'number' && value.createdAt > value.updatedAt)) fail()
  return value as unknown as FolderBundleMetadata
}

export async function readPortableBundle(zip: Uint8Array, requestSignal: AbortSignal) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(NOTE_BUNDLE_LIMITS.verificationMs)])
  const { files, directories } = await readNoteBundleArchive(zip, signal)
  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes) fail()
  let manifest: unknown
  try { manifest = JSON.parse(utf8.decode(manifestBytes)) } catch { fail() }
  if (!object(manifest) || (manifest.format !== 'nuvyn-markdown-bundle' && manifest.format !== 'nuvyn-folder-bundle')) fail()
  if (manifest.formatVersion !== 1) fail('unsupported-bundle-version')
  const folder = manifest.format === 'nuvyn-folder-bundle'
  const documents = new Map<string, FolderBundleMetadata | undefined>()
  let project: { root: string; directories: string[] } | undefined
  if (folder) {
    const root = manifest.root
    if (typeof root !== 'string' || !root.startsWith('vault/') || root.slice(6) !== manifest.sourceFolder
      || manifest.folderName !== basename(root) || !isNoteImportNamespace(root.slice(6))
      || !Array.isArray(manifest.directories) || !Array.isArray(manifest.documents) || !Array.isArray(manifest.excludedFiles)
      || manifest.directories.length !== directories.size || !directories.has(root)
      || manifest.excludedFiles.length > NOTE_BUNDLE_LIMITS.entries
      || !manifest.excludedFiles.every(value => typeof value === 'string' && value.length <= 1024)) fail()
    const listed = new Set<string>()
    for (const item of manifest.directories) {
      if (typeof item !== 'string' || !directories.has(item) || listed.has(item)
        || (item !== root && (!item.startsWith(root + '/') || !directories.has(dirname(item))))
        || isFolderBundleExcludedPath(item.slice(6))) fail()
      listed.add(item)
    }
    for (const row of manifest.documents) {
      if (!object(row) || typeof row.path !== 'string' || !row.path.startsWith(root + '/') || documents.has(row.path)
        || !directories.has(dirname(row.path))) fail()
      documents.set(row.path, parseMetadata(row.metadata))
    }
    project = { root, directories: [...listed] }
  } else {
    if (typeof manifest.entry !== 'string' || !manifest.entry.startsWith('vault/')
      || manifest.sourcePath !== manifest.entry.slice(6)
      || !['saved', 'editor', 'unspecified'].some(value => value === manifest.rootSnapshot)) fail()
    documents.set(manifest.entry, undefined)
  }
  if (typeof manifest.exportedAt !== 'string' || !Number.isFinite(Date.parse(manifest.exportedAt))
    || !Array.isArray(manifest.resources) || (!folder && !manifest.resources.length)
    || manifest.resources.length > NOTE_BUNDLE_LIMITS.resources
    || !Array.isArray(manifest.externalResources) || !Array.isArray(manifest.unbundledNavigation)
    || !Array.isArray(manifest.warnings) || !manifest.warnings.every(value => typeof value === 'string')) fail()
  // These rows are descriptive only. Never fetch their URLs or use names from
  // the manifest to seek or authorize an existing Note in the destination.
  if (!manifest.externalResources.every(value => sourceLocation(value)
    && ('url' in value && (typeof value.url === 'string' || value.url === null)))
    || !manifest.unbundledNavigation.every(value => sourceLocation(value)
    && 'target' in value && typeof value.target === 'string')) fail()

  const resources = new Map<string, ValidatedBundleResource>()
  const rasterBudget = noteBundleRasterBudget()
  let normalizedBytes = 0
  let boards = 0
  for (const record of manifest.resources) {
    signal.throwIfAborted()
    if (!object(record) || typeof record.bundlePath !== 'string' || resources.has(record.bundlePath)
      || !Array.isArray(record.kinds) || !record.kinds.length || !record.kinds.every(resourceKind)
      || new Set(record.kinds).size !== record.kinds.length || typeof record.sha256 !== 'string'
      || !/^[a-f\d]{64}$/u.test(record.sha256) || !Number.isSafeInteger(record.bytes)) fail()
    const path = record.bundlePath
    let bytes = files.get(path)
    if (!bytes || bytes.byteLength !== record.bytes || createHash('sha256').update(bytes).digest('hex') !== record.sha256) {
      throw new NoteBundleValidationError('bundle-integrity-failed', bytes ? { kind: 'integrity', resource: path } : undefined)
    }
    const types = new Set<ResourceKind>(record.kinds as ResourceKind[])
    const markdown = types.has('document') || types.has('include')
    if (types.has('document') !== documents.has(path)) fail()
    if (project && record.scope !== (path.startsWith(project.root + '/') ? 'project' : 'dependency')) fail()
    if (project && path.startsWith(project.root + '/') && (!directories.has(dirname(path))
      || isFolderBundleExcludedPath(path.slice(6)))) fail()
    if (project && path.startsWith('vault/') && isFolderBundleExcludedPath(path.slice(6))) fail()
    let raw: string | undefined
    if (types.has('board')) {
      const sourceId = record.sourceId
      if (++boards > 32 || types.size !== 1 || typeof sourceId !== 'string'
        || parseBoardReference('board:' + sourceId) !== sourceId || path !== 'boards/' + sourceId + '.svg'
        || !Number.isSafeInteger(record.revision) || Number(record.revision) < 0 || record.representation !== 'static-svg') fail()
      bytes = validateBundleSvg(bytes, path)
    } else {
      const source = path.slice(6)
      if (!path.startsWith('vault/') || source !== record.sourcePath || isManagedDiaryPath(source.replace(/\.md$/iu, ''))
        || ((types.size !== 1 || !types.has('document'))
          && resolveLogicalResourceReference(undefined, '@/' + source) !== source)) fail()
      if (markdown) {
        if (!isAllowedResourcePath('include', source)) fail()
        const limit = types.has('include') ? MAX_INCLUDE_BYTES : MAX_EXPANDED_MARKDOWN_BYTES
        if (bytes.byteLength > limit) fail('resource-limit')
        const draft = validateNoteImportInput({ name: source.split('/').at(-1)!, bytes })
        if (draft.entry.issue) fail('invalid-bundle-text')
        raw = draft.raw
      }
      if (types.has('snippet')) {
        if (!isAllowedResourcePath('snippet', source)) fail()
        if (bytes.byteLength > MAX_SNIPPET_BYTES) fail('resource-limit')
        try {
          const code = utf8.decode(bytes)
          if (code.includes('\0')) fail('invalid-bundle-text')
        } catch { fail('invalid-bundle-text') }
      }
      if (types.has('image')) {
        if (types.size !== 1) fail()
        const mime = imageMimeTypeForPath(source)
        if (!mime) throw new NoteBundleValidationError('invalid-bundle-image', { kind: 'raster', resource: path })
        if (mime === 'image/svg+xml') {
          bytes = validateBundleSvg(bytes, path)
        } else await validateBundleRaster(bytes, mime, path, signal, rasterBudget)
      }
    }
    normalizedBytes += bytes.byteLength
    if (normalizedBytes > NOTE_BUNDLE_LIMITS.expandedBytes) fail('resource-limit')
    resources.set(path, { path, bytes, kinds: types, raw, ...(documents.get(path) ? { metadata: documents.get(path) } : {}) })
  }
  if (project) {
    const required = new Set(project.directories)
    for (const file of resources.values()) {
      for (let parent = dirname(file.path); parent; parent = dirname(parent)) required.add(parent)
    }
    // Imports may add a dependency directory, a managed attachment parent,
    // and the selected destination. Refuse an archive whose implicit tree
    // could exhaust the durable directory budget before preview.
    if (required.size + 3 > NOTE_BUNDLE_LIMITS.entries) fail('resource-limit')
  }
  const roots = [...documents.keys()].map(path => {
    const entry = resources.get(path)
    if (!entry || !entry.kinds.has('document')) fail()
    return entry
  })
  for (const name of files.keys()) if (name !== 'manifest.json' && name !== 'README.md' && !resources.has(name)) fail()
  signal.throwIfAborted()
  return { roots, project, resources, rasterBudget, archiveHash: createHash('sha256').update(zip).digest('hex') }
}

export async function readNoteBundle(zip: Uint8Array, signal: AbortSignal) {
  const result = await readPortableBundle(zip, signal)
  const entry = result.roots[0]
  if (result.project || !entry) fail()
  return { ...result, entry }
}
