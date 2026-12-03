import { sha256 as portableSha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { basename, createWikiTargetResolver, dirname } from '../../shared/linkResolve'
import { isManagedDiaryPath } from '../../shared/diaryProtocol'
import type { ReferenceLocation } from '../../shared/knowledgeIntegrity'
import {
  analyzeDirectMarkdownReferences, analyzeMarkdownDependencies,
  type DirectMarkdownReference, type MarkdownRewriteRange, type PortableMarkdownReference,
} from './markdownDependencies'
import {
  imageMimeTypeForPath, isAllowedResourcePath, MAX_EXPANDED_MARKDOWN_BYTES,
  MAX_INCLUDE_BYTES, MAX_SNIPPET_BYTES, parseMarkdownResourceDirective, resolveLogicalResourceReference,
  type MarkdownResourceKind, type MarkdownResourceReadRequest,
} from './markdownResources'
import { parseBoardReference } from './boardReferences'
import { checkExportSignal, decodeImageDataUrl, HTML_EXPORT_LIMITS, validateImage } from './htmlExportResources'
import { assertBundlePath, assertUniqueBundlePaths, createMarkdownBundleZip } from './markdownBundleZip'
import { markdownExportFilename, type DocumentExportSnapshot } from './documentExport'

type ContentRef = Extract<PortableMarkdownReference, { relation: 'content' }>
type NavigationRef = Extract<PortableMarkdownReference, { relation: 'navigation' }>
type StoredKind = MarkdownResourceKind | 'board' | 'document'
export interface BundleResourceSnapshot {
  content: string | Uint8Array
  verify(): Promise<boolean>
}
export interface BundleBoardSnapshot {
  bytes: Uint8Array
  revision: number
  verify(): Promise<boolean>
}
export interface MarkdownBundleSources {
  read(request: MarkdownResourceReadRequest): Promise<BundleResourceSnapshot>
  board(id: string, signal: AbortSignal): Promise<BundleBoardSnapshot>
  notePaths: readonly string[]
  verifyRoot?(): Promise<boolean>
}
type Entry = {
  path: string
  bundlePath: string
  kinds: Set<StoredKind>
  bytes: Uint8Array
  raw?: string
  boardRevision?: number
}
export class MarkdownBundleError extends Error {
  readonly code: string
  readonly source?: ReferenceLocation
  constructor(code: string, source?: ReferenceLocation) {
    super(code)
    this.name = 'MarkdownBundleError'
    this.code = code
    this.source = source
  }
}

const encoder = new TextEncoder()
const logical = (p: string) => p.replace(/\.md$/iu, '')
const documentPath = (p: string) => logical(p) + '.md'
const portable = { portable: true } as const
const signature = (source: string, line: number, kind: string, target: string) => JSON.stringify([source, line, kind, target])

function stop(code: string, source?: ReferenceLocation): never { throw new MarkdownBundleError(code, source) }

function zipVaultPath(path: string): string {
  if (isManagedDiaryPath(logical(path))) stop('protected-resource')
  try { assertBundlePath(path) } catch { stop('unsafe-path') }
  return 'vault/' + path
}

function relativeDestination(from: string, to: string): string {
  const a = dirname(from).split('/').filter(Boolean)
  const b = to.split('/')
  while (a.length && b.length > 1 && a[0] === b[0]) { a.shift(); b.shift() }
  const prefix = a.length ? '../'.repeat(a.length) : './'
  return prefix + b.map(encodeURIComponent).join('/')
}

function readmeEntryLink(entryPath: string): string {
  const label = basename(entryPath).replace(/[\\\[\]`*_!&~$=]/gu, character => '\\' + character)
  const destination = entryPath.split('/').map(segment => encodeURIComponent(segment)
    .replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
  return `[${label}](${destination})`
}

function navigationSignature(ref: NavigationRef, source: string, writtenTarget: string, target: string | null, ambiguous: boolean) {
  return JSON.stringify([source, ref.source.line, ref.kind, writtenTarget, target, ambiguous, ref.anchor, ref.wikiAlias])
}

function resourceDestination(ref: ContentRef): { path: string; kind: MarkdownResourceKind | 'board' } {
  if (ref.kind === 'board') {
    const id = parseBoardReference(ref.authoredTarget)
    if (!id) stop('invalid-board', ref.source)
    return { path: id, kind: 'board' }
  }
  if (ref.kind === 'include' || ref.kind === 'snippet') return { path: ref.target, kind: ref.kind }
  if (ref.authoredTarget.startsWith('/api/markdown-resources?')) {
    const query = new URLSearchParams(ref.authoredTarget.slice('/api/markdown-resources?'.length))
    if (query.getAll('kind').length !== 1 || query.get('kind') !== 'image'
      || query.getAll('path').length !== 1 || [...query.keys()].some(key => key !== 'kind' && key !== 'path')
      || ref.authoredTarget.includes('#')) stop('invalid-resource-path', ref.source)
  }
  if (ref.kind !== 'attachment' && !imageMimeTypeForPath(ref.target)) stop('invalid-resource-path', ref.source)
  if (!isAllowedResourcePath('image', ref.target)
    || resolveLogicalResourceReference(undefined, '@/' + ref.target) !== ref.target) stop('invalid-resource-path', ref.source)
  return { path: ref.target, kind: 'image' }
}

function matchesDirect(ref: ContentRef, direct: DirectMarkdownReference): boolean {
  return direct.relation === 'content' && ref.kind === direct.kind && ref.target === direct.target
    && (ref.kind === 'include' || ref.kind === 'snippet' || ref.authoredTarget === direct.authoredTarget)
}

function safeExternalUrl(value: string): string | null {
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value)
    if (!['https:', 'http:'].includes(url.protocol)) return null
    // Never promote credentials, signed query strings or fragments into a manifest.
    return url.origin + url.pathname
  } catch { return null }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  // A self-hosted NAS may intentionally serve on a private plain-HTTP IP.
  // Compute locally there too; never send an unsaved Note to a hash API.
  if (!globalThis.crypto?.subtle) return bytesToHex(portableSha256(bytes))
  return bytesToHex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(bytes))))
}

export async function buildMarkdownBundle(snapshot: DocumentExportSnapshot, sources: MarkdownBundleSources, signal: AbortSignal) {
  const start = performance.now()
  const exportedAt = new Date().toISOString()
  const sourcePath = documentPath(snapshot.path)
  const entryPath = zipVaultPath(sourcePath)
  const rootBytes = encoder.encode(snapshot.raw)
  if (rootBytes.length > MAX_EXPANDED_MARKDOWN_BYTES) stop('resource-limit')
  const entries = new Map<string, Entry>([[sourcePath, {
    path: sourcePath, bundlePath: entryPath, bytes: rootBytes, raw: snapshot.raw, kinds: new Set(['document']),
  }]])
  let total = rootBytes.length
  let boardCount = 0
  let resourceMs = 0
  const checks = new Map<string, { verify: () => Promise<boolean>; source?: ReferenceLocation }>()
  const readCache = new Map<string, BundleResourceSnapshot>()
  function reserve(bytes: Uint8Array) {
    total += bytes.length
    if (total > HTML_EXPORT_LIMITS.totalBytes || entries.size >= HTML_EXPORT_LIMITS.resources) stop('resource-limit')
  }

  async function read(request: MarkdownResourceReadRequest, location?: ReferenceLocation) {
    checkExportSignal(signal)
    const { kind, path } = request
    const bundlePath = zipVaultPath(path)
    if (!isAllowedResourcePath(kind, path) || resolveLogicalResourceReference(undefined, '@/' + path) !== path) {
      stop('invalid-resource-path', location)
    }
    const key = kind + ':' + path
    let snapshot = readCache.get(key)
    if (!snapshot) {
      const readAt = performance.now()
      try { snapshot = await sources.read({ ...request, signal }) } catch (error) {
        checkExportSignal(signal)
        const code = typeof error === 'object' && error && 'code' in error && typeof error.code === 'string'
          && /^[a-z-]+$/u.test(error.code) ? error.code : 'resource-unavailable'
        stop(code, location)
      }
      resourceMs += performance.now() - readAt
      checkExportSignal(signal)
      const content = snapshot.content
      if (typeof content === 'string' ? kind === 'image' : kind !== 'image') stop('invalid-resource', location)
      const bytes = typeof content === 'string' ? encoder.encode(content) : content
      const limit = kind === 'include' ? MAX_INCLUDE_BYTES : kind === 'snippet' ? MAX_SNIPPET_BYTES : HTML_EXPORT_LIMITS.resourceBytes
      if (bytes.length > limit) stop('resource-limit', location)
      if (kind === 'image') {
        try { validateImage(bytes, imageMimeTypeForPath(path)!) } catch { stop('invalid-image', location) }
      }
      const existing = entries.get(path)
      if (existing) {
        if (existing.bytes.length !== bytes.length || !existing.bytes.every((b, i) => b === bytes[i])) stop('resource-changed', location)
        existing.kinds.add(kind)
      } else {
        reserve(bytes)
        entries.set(path, { path, bundlePath, bytes, kinds: new Set([kind]),
          raw: typeof content === 'string' && kind === 'include' ? content : undefined })
      }
      readCache.set(key, snapshot)
      checks.set(key, { verify: snapshot.verify, source: location })
    }
    return { kind, path, content: snapshot.content }
  }

  async function analyze(raw: string, path: string, reader: typeof read) {
    const report = await analyzeMarkdownDependencies(raw, logical(path), { read: request => reader(request) }, signal, portable)
    const failure = report.resourceIssues[0]
    if (failure) {
      const code = failure.resourcePath && isManagedDiaryPath(logical(failure.resourcePath)) ? 'protected-resource' : failure.code
      stop(code, { path: logical(failure.sourcePath ?? path), line: failure.line, raw: failure.raw })
    }
    if (report.unmapped || report.unsupportedHtml) stop('unverifiable-reference', { path: logical(path), line: 1, raw: '' })
    return report.portableReferences ?? []
  }

  const refs = await analyze(snapshot.raw, sourcePath, read)
  const objects = new Map<ContentRef, { path: string; kind: MarkdownResourceKind | 'board' }>()
  for (const ref of refs) {
    checkExportSignal(signal)
    if (ref.relation === 'inline' && ref.kind === 'image') {
      try { decodeImageDataUrl(ref.target) } catch { stop('invalid-image', ref.source) }
    }
    if (ref.relation !== 'content') continue
    const item = resourceDestination(ref)
    objects.set(ref, item)
    if (item.kind === 'board') {
      const key = 'board:' + item.path
      if (entries.has(key)) continue
      if (boardCount >= HTML_EXPORT_LIMITS.widgets) stop('resource-limit', ref.source)
      boardCount += 1
      let data: BundleBoardSnapshot
      let bytes: Uint8Array
      try {
        const readAt = performance.now()
        data = await sources.board(item.path, signal)
        resourceMs += performance.now() - readAt
        checkExportSignal(signal)
        if (data.bytes.length > HTML_EXPORT_LIMITS.resourceBytes) stop('resource-limit', ref.source)
        bytes = validateImage(data.bytes, 'image/svg+xml')
      } catch {
        checkExportSignal(signal)
        stop('invalid-board', ref.source)
      }
      reserve(bytes)
      entries.set(key, { path: item.path, bundlePath: 'boards/' + item.path + '.svg',
        bytes, kinds: new Set(['board']), boardRevision: data.revision })
      checks.set(key, { verify: data.verify, source: ref.source })
    } else if (item.kind === 'image') {
      await read({ kind: 'image', path: item.path }, ref.source)
    } else {
      const check = checks.get(item.kind + ':' + item.path)
      if (check && !check.source) check.source = ref.source
    }
  }
  const analyzedAt = performance.now()

  const external = new Map<string, { sourcePath: string; line: number; url: string | null }>()
  const navigation = new Map<string, { sourcePath: string; line: number; target: string }>()
  const notes = [...entries.values()].filter(entry => entry.raw !== undefined)
  const lookup = createWikiTargetResolver([...new Set([...sources.notePaths, ...notes.map(entry => logical(entry.path))])])
  // The extracted vault is rooted at vault/. Resolve in that namespace and
  // compare identities using the actual ZIP paths for the source and target.
  const extractedNotes = new Map(notes.map(entry => [logical(entry.bundlePath.slice('vault/'.length)), entry.bundlePath]))
  const extractedLookup = createWikiTargetResolver([...extractedNotes.keys()].sort())
  const occupiedRoots = new Set([...entries.values()].map(entry => entry.bundlePath.split('/')[1]!.toLowerCase()))
  let unbundledDir = 'nuvyn-unbundled'
  for (let index = 2; occupiedRoots.has(unbundledDir); index += 1) unbundledDir = `nuvyn-unbundled-${index}`
  let hasAmbiguousNavigationLoss = false
  const mappedBySource = new Map<string, ReturnType<typeof analyzeDirectMarkdownReferences>>()
  const editsByPath = new Map<string, Map<number, MarkdownRewriteRange & { replacement: string }>>()
  function plan(ref: PortableMarkdownReference, source: Entry, replacement: string, full = false) {
    let direct = mappedBySource.get(source.path)
    if (!direct) {
      direct = analyzeDirectMarkdownReferences(source.raw!, logical(source.path), portable)
      mappedBySource.set(source.path, direct)
    }
    const matches = direct.references.filter(d => d.source.line === ref.source.line
      && (ref.relation === 'content' ? matchesDirect(ref, d)
        : d.relation === 'navigation' && d.kind === ref.kind && d.target === ref.target))
    const columnMatches = matches.filter(d => d.source.column === ref.source.column)
    // A heading/list/Include changes indentation only, but never guess
    // between multiple occurrences with different destinations on one line.
    const candidate = columnMatches.length === 1 ? columnMatches[0] : matches.length === 1 ? matches[0] : undefined
    const range = full ? candidate?.destinationRewrite : candidate?.rewrite
    if (!range) stop('unverifiable-rewrite', ref.source)
    const edits = editsByPath.get(source.path) ?? new Map()
    editsByPath.set(source.path, edits)
    const previous = edits.get(range.startOffset)
    if (previous && (previous.replacement !== replacement || previous.endOffset !== range.endOffset)) stop('conflicting-rewrite', ref.source)
    edits.set(range.startOffset, { ...range, replacement })
  }

  const expected = new Map<string, number>()
  const expectedNavigation = new Map<string, number>()
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
  for (const ref of refs) {
    const owner = entries.get(documentPath(ref.source.path))
    if (!owner || owner.raw === undefined) stop('unverifiable-source', ref.source)
    if (ref.relation === 'external') {
      if (ref.kind === 'image') {
        const url = safeExternalUrl(ref.target)
        external.set(signature(owner.path, ref.source.line, 'external', url ?? ''), { sourcePath: owner.path, line: ref.source.line, url })
      }
      continue
    }
    if (ref.relation === 'navigation') {
      const extractedSource = logical(owner.bundlePath.slice('vault/'.length))
      if (ref.kind === 'anchor') {
        bump(expectedNavigation, navigationSignature(ref, owner.bundlePath, extractedSource, owner.bundlePath, false))
        continue
      }
      const match = lookup(ref.target, ref.source.path)
      const extracted = extractedLookup(ref.target, extractedSource)
      let target = match.target ? extractedNotes.get(match.target) ?? null : null
      let writtenTarget = ref.target
      let ambiguous = match.ambiguous
      if (ambiguous && (extracted.target !== match.target || !extracted.ambiguous)) {
        // A reduced inventory can make the first fallback look authoritative.
        // Leave the relation unresolved and record its original spelling.
        if (extracted.target) {
          const missing = unbundledDir + '/' + basename(ref.target)
          const destination = ref.kind === 'wiki' ? '@/' + missing : relativeDestination(owner.bundlePath, 'vault/' + documentPath(missing))
          plan(ref, owner, destination)
          writtenTarget = ref.kind === 'wiki' ? destination : logical(destination)
        }
        target = null
        ambiguous = false
        hasAmbiguousNavigationLoss = true
      } else if (!ambiguous && target && ref.kind === 'link') {
        const naturalPath = resolveLogicalResourceReference(logical(owner.bundlePath), ref.authoredTarget.split('#')[0]!)
        if (naturalPath !== target) {
          const destination = relativeDestination(owner.bundlePath, target)
          plan(ref, owner, destination)
          writtenTarget = logical(destination)
        }
      } else if (!target && extracted.target) {
        // An explicit path keeps the omitted target from falling back by basename.
        const missing = match.target ?? unbundledDir + '/missing'
        const destination = ref.kind === 'wiki' ? '@/' + missing : relativeDestination(owner.bundlePath, 'vault/' + documentPath(missing))
        plan(ref, owner, destination)
        writtenTarget = ref.kind === 'wiki' ? destination : logical(destination)
      }
      if (!target) {
        navigation.set(signature(owner.path, ref.source.line, 'navigation', ref.target), {
          sourcePath: owner.path, line: ref.source.line, target: ref.target,
        })
      }
      bump(expectedNavigation, navigationSignature(ref, owner.bundlePath, writtenTarget, target, ambiguous))
      continue
    }
    if (ref.relation !== 'content') continue
    const item = objects.get(ref)!
    const target = entries.get(item.kind === 'board' ? 'board:' + item.path : item.path)
    if (!target) stop('unverifiable-resource', ref.source)
    const full = ref.kind === 'board' || ref.authoredTarget.startsWith('/api/markdown-resources?')
    const apparent = ref.kind === 'include' || ref.kind === 'snippet' ? undefined
      : resolveLogicalResourceReference(logical(owner.bundlePath), ref.authoredTarget)
    if (ref.kind === 'include' || ref.kind === 'snippet') {
      // Directive text remains untouched unless the rooted alias must be translated.
      const direct = mappedBySource.get(owner.path) ?? analyzeDirectMarkdownReferences(owner.raw, logical(owner.path), portable)
      mappedBySource.set(owner.path, direct)
      const directive = direct.references.find(d => d.source.line === ref.source.line && matchesDirect(ref, d))
      if (!directive) stop('unverifiable-rewrite', ref.source)
      if (resolveLogicalResourceReference(logical(owner.bundlePath), directive.authoredTarget) !== target.bundlePath) {
        plan(ref, owner, relativeDestination(owner.bundlePath, target.bundlePath))
      }
    } else if (full || apparent !== target.bundlePath) {
      // Existing encoded relative paths can remain byte-identical if they
      // resolve to the same file after moving into vault/.
      let same = false
      if (!full && !ref.authoredTarget.startsWith('@/')) {
        try {
          same = !/%(?:2f|5c|00)/iu.test(ref.authoredTarget) && resolveLogicalResourceReference(
            logical(owner.bundlePath), decodeURIComponent(ref.authoredTarget),
          ) === target.bundlePath
        } catch { /* the final parse must validate the actual replacement */ }
      }
      if (!same) plan(ref, owner, relativeDestination(owner.bundlePath, target.bundlePath), full)
    }
    bump(expected, signature(logical(owner.bundlePath), ref.source.line, ref.kind === 'board' ? 'image' : ref.kind, target.bundlePath))
  }

  for (const [path, ranges] of editsByPath) {
    const entry = entries.get(path)!
    const original = entry.raw!
    let raw = original
    let upper = original.length
    for (const edit of [...ranges.values()].sort((a, b) => b.startOffset - a.startOffset)) {
      if (edit.endOffset > upper || original.slice(edit.startOffset, edit.endOffset) !== edit.expectedText) stop('unverifiable-rewrite')
      upper = edit.startOffset
      raw = raw.slice(0, edit.startOffset) + edit.replacement + raw.slice(edit.endOffset)
    }
    if (entry.kinds.has('snippet') || entry.kinds.has('image')) stop('conflicting-resource-use')
    entry.raw = raw
    entry.bytes = encoder.encode(raw)
  }

  const byBundlePath = new Map([...entries.values()].map(entry => [entry.bundlePath, entry]))
  try { assertUniqueBundlePaths(byBundlePath.keys()) } catch { stop('unsafe-path') }
  if (byBundlePath.size !== entries.size) stop('unsafe-path')
  const finalEntry = entries.get(sourcePath)!
  const reparsed = await analyze(finalEntry.raw!, entryPath, async ({ kind, path }) => {
    const entry = byBundlePath.get(path)
    if (!entry || !entry.kinds.has(kind)) stop('unverifiable-resource')
    const content = kind === 'snippet' ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(entry.bytes) : entry.raw
    if (typeof content !== 'string') stop('unverifiable-resource')
    return { kind, path, content }
  })
  const observed = new Map<string, number>()
  const observedNavigation = new Map<string, number>()
  for (const ref of reparsed) {
    if (ref.relation === 'navigation') {
      const owner = documentPath(ref.source.path)
      const source = logical(owner.slice('vault/'.length))
      const match = ref.kind === 'anchor' ? { target: source, ambiguous: false } : extractedLookup(ref.target, source)
      const target = match.target ? extractedNotes.get(match.target) ?? null : null
      bump(observedNavigation, navigationSignature(ref, owner, ref.kind === 'anchor' ? source : ref.target, target, match.ambiguous))
      continue
    }
    if (ref.relation !== 'content') continue
    const item = resourceDestination(ref)
    if (item.kind === 'board' || !byBundlePath.has(item.path)) stop('unverifiable-resource', ref.source)
    bump(observed, signature(ref.source.path, ref.source.line, ref.kind, item.path))
  }
  if (observed.size !== expected.size || [...expected].some(([key, count]) => observed.get(key) !== count)) stop('unverifiable-rewrite')
  if (observedNavigation.size !== expectedNavigation.size
    || [...expectedNavigation].some(([key, count]) => observedNavigation.get(key) !== count)) stop('unverifiable-rewrite')

  const files = new Map<string, Uint8Array>()
  const resources = []
  const sorted = [...entries.values()].sort((a, b) => a.bundlePath < b.bundlePath ? -1 : a.bundlePath > b.bundlePath ? 1 : 0)
  for (const entry of sorted) {
    checkExportSignal(signal)
    files.set(entry.bundlePath, entry.bytes)
    resources.push({
      kinds: [...entry.kinds].sort(), bundlePath: entry.bundlePath, bytes: entry.bytes.length, sha256: await sha256(entry.bytes),
      ...(entry.boardRevision === undefined ? { sourcePath: entry.path }
        : { sourceId: entry.path, revision: entry.boardRevision, representation: 'static-svg' }),
    })
  }
  const directives = [refs.some(ref => ref.kind === 'include') ? 'Include' : '',
    refs.some(ref => ref.kind === 'snippet') ? 'Snippet' : ''].filter(Boolean).join(' and ')
  const manifest = {
    format: 'nuvyn-markdown-bundle', formatVersion: 1, exportedAt, entry: entryPath, sourcePath,
    rootSnapshot: snapshot.origin ?? 'unspecified',
    resources, externalResources: [...external.values()], unbundledNavigation: [...navigation.values()],
    warnings: [
      ...(external.size ? ['External images are not bundled and may need network access.'] : []),
      ...(refs.some(ref => ref.kind === 'include' && parseMarkdownResourceDirective(ref.source.raw)?.selection)
        ? ['Only content dependencies used by the entry and its effective Include selections are covered.'] : []),
      ...(directives ? [`${directives} directives require a compatible Markdown reader.`] : []),
      ...(navigation.size ? ['Some Note links point to missing or unpackaged targets.'] : []),
      ...(hasAmbiguousNavigationLoss ? ['Some ambiguous Note links were left unresolved to avoid linking to the wrong Note.'] : []),
    ],
  }
  files.set('manifest.json', encoder.encode(JSON.stringify(manifest, null, 2) + '\n'))
  files.set('README.md', encoder.encode([
    '# Markdown Bundle', '', 'Start with: ' + readmeEntryLink(entryPath) + '.', '',
    '- `vault/` preserves the exported source layout; `boards/` contains static SVG previews when needed.',
    '- Snippet and Include sources are saved versions. Only the entry’s effective Include ranges are covered.',
    '- Ordinary links do not pull in other Notes. External images still need network access.',
    '- Nuvyn extensions may require a compatible Markdown reader. This is not a Vault backup.',
    '- See `manifest.json` for included files, checksums and portability limits.', '',
  ].join('\n')))
  const packingAt = performance.now()
  let zip: Uint8Array<ArrayBuffer>
  try { zip = await createMarkdownBundleZip(files, signal) } catch (error) {
    checkExportSignal(signal)
    stop(error instanceof Error ? error.message : 'zip-failed')
  }
  const packedAt = performance.now()
  // This is an optimistic transaction, not a global lock. The second read is
  // a bounded fingerprint check, never a second source for ZIP bytes.
  if (sources.verifyRoot && !await sources.verifyRoot().catch(() => false)) {
    checkExportSignal(signal)
    stop('resource-changed')
  }
  for (const { verify, source } of checks.values()) {
    checkExportSignal(signal)
    if (!await verify().catch(() => false)) {
      checkExportSignal(signal)
      stop('resource-changed', source)
    }
  }
  checkExportSignal(signal)
  return { zip, filename: markdownExportFilename(snapshot.path).replace(/\.md$/u, '.zip'), manifest,
    metrics: { analysisMs: packingAt - start - resourceMs, resourceMs, collectionMs: analyzedAt - start, packingMs: packedAt - packingAt, totalMs: performance.now() - start,
      sourceBytes: total, resourceReads: readCache.size, boardReads: boardCount } }
}
