import { createHash } from 'node:crypto'
import { isManagedDiaryPath } from '../shared/diaryProtocol.js'
import { sanitizeStaticNoteSvg } from '../shared/noteSvg.js'
import { parseBoardReference } from '../src/lib/boardReferences.js'
import {
  imageMimeTypeForPath, isAllowedResourcePath, MAX_EXPANDED_MARKDOWN_BYTES, MAX_INCLUDE_BYTES, MAX_SNIPPET_BYTES,
  resolveLogicalResourceReference,
} from '../src/lib/markdownResources.js'
import { validateNoteImportInput } from './noteImportPlan.js'
import { noteBundleRasterBudget, validateNoteBundleRaster } from './noteBundleRaster.js'
import { NOTE_BUNDLE_LIMITS, NoteBundleValidationError, readNoteBundleZip } from './noteBundleZip.js'

const utf8 = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true })
const kinds = ['document', 'include', 'snippet', 'image', 'board'] as const
type ResourceKind = typeof kinds[number]

export interface ValidatedBundleResource {
  path: string
  kinds: ReadonlySet<ResourceKind>
  /** Persistable bytes; the static SVG policy may normalize the input. */
  bytes: Uint8Array
  raw?: string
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

export async function readNoteBundle(zip: Uint8Array, requestSignal: AbortSignal) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(NOTE_BUNDLE_LIMITS.verificationMs)])
  const files = await readNoteBundleZip(zip, signal)
  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes) fail()
  let manifest: unknown
  try { manifest = JSON.parse(utf8.decode(manifestBytes)) } catch { fail() }
  if (!object(manifest) || manifest.format !== 'nuvyn-markdown-bundle') fail()
  if (manifest.formatVersion !== 1) fail('unsupported-bundle-version')
  if (typeof manifest.entry !== 'string' || !manifest.entry.startsWith('vault/')
    || manifest.sourcePath !== manifest.entry.slice(6) || typeof manifest.exportedAt !== 'string'
    || !Number.isFinite(Date.parse(manifest.exportedAt))
    || !['saved', 'editor', 'unspecified'].some(value => value === manifest.rootSnapshot)
    || !Array.isArray(manifest.resources) || !manifest.resources.length || manifest.resources.length > NOTE_BUNDLE_LIMITS.resources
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
      fail('bundle-integrity-failed')
    }
    const types = new Set<ResourceKind>(record.kinds as ResourceKind[])
    const markdown = types.has('document') || types.has('include')
    if (types.has('document') !== (path === manifest.entry)) fail()
    let raw: string | undefined
    if (types.has('board')) {
      const sourceId = record.sourceId
      if (++boards > 32 || types.size !== 1 || typeof sourceId !== 'string'
        || parseBoardReference('board:' + sourceId) !== sourceId || path !== 'boards/' + sourceId + '.svg'
        || !Number.isSafeInteger(record.revision) || Number(record.revision) < 0 || record.representation !== 'static-svg') fail()
      try { bytes = sanitizeStaticNoteSvg(bytes) } catch { fail('invalid-bundle-image') }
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
        if (!mime) fail('invalid-bundle-image')
        if (mime === 'image/svg+xml') {
          try { bytes = sanitizeStaticNoteSvg(bytes) } catch { fail('invalid-bundle-image') }
        } else await validateNoteBundleRaster(bytes, mime, signal, rasterBudget)
      }
    }
    normalizedBytes += bytes.byteLength
    if (normalizedBytes > NOTE_BUNDLE_LIMITS.expandedBytes) fail('resource-limit')
    resources.set(path, { path, bytes, kinds: types, raw })
  }
  const entry = resources.get(manifest.entry)
  if (!entry || !entry.kinds.has('document')) fail()
  for (const name of files.keys()) if (name !== 'manifest.json' && name !== 'README.md' && !resources.has(name)) fail()
  signal.throwIfAborted()
  return { entry, resources, rasterBudget, archiveHash: createHash('sha256').update(zip).digest('hex') }
}
