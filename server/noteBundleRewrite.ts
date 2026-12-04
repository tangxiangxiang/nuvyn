import { createHash } from 'node:crypto'
import { createWikiTargetResolver } from '../shared/linkResolve.js'
import {
  analyzeDirectMarkdownReferences, analyzeMarkdownDependencies,
  type MarkdownRewriteRange, type PortableMarkdownReference,
} from '../src/lib/markdownDependencies.js'
import { MAX_EXPANDED_MARKDOWN_BYTES, MAX_INCLUDE_BYTES, resolveLogicalResourceReference } from '../src/lib/markdownResources.js'
import type { readNoteBundle, ValidatedBundleResource } from './noteBundleManifest.js'
import type { analyzeNoteBundleGraph } from './noteBundleGraph.js'
import { NoteBundleValidationError } from './noteBundleZip.js'

type Bundle = Awaited<ReturnType<typeof readNoteBundle>>
type Graph = Awaited<ReturnType<typeof analyzeNoteBundleGraph>>
type ContentRef = Graph['content'][number]['reference']
type NavRef = Graph['navigation'][number]['reference']
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()
const logical = (path: string) => path.replace(/\.md$/iu, '')
const doc = (path: string) => path + '.md'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const portable = { portable: true } as const
function fail(code = 'unverifiable-bundle-rewrite'): never { throw new NoteBundleValidationError(code) }

export interface MappedBundleResource extends ValidatedBundleResource {
  originalPath: string
}

export async function rewriteNoteBundle(
  bundle: Bundle, graph: Graph, mapping: ReadonlyMap<string, string>, existingNotes: readonly string[], signal: AbortSignal,
): Promise<Map<string, MappedBundleResource>> {
  if (mapping.size !== bundle.resources.size || new Set(mapping.values()).size !== mapping.size) fail()
  function dest(path: string): string {
    const value = mapping.get(path)
    if (!value) fail()
    return value
  }
  const incoming = [...bundle.resources.values()].filter(resource => resource.raw !== undefined)
    .map(resource => logical(dest(resource.path)))
  const inventory = [...new Set([...existingNotes, ...incoming])].sort()
  const resolve = createWikiTargetResolver(inventory)
  const sourceAnalyses = new Map<string, ReturnType<typeof analyzeDirectMarkdownReferences>>()
  const sourceEdits = new Map<string, Map<number, MarkdownRewriteRange & { replacement: string }>>()

  function edit(ref: ContentRef | NavRef, replacement: string) {
    const path = doc(ref.source.path)
    const resource = bundle.resources.get(path)
    if (resource?.raw === undefined) fail()
    let direct = sourceAnalyses.get(path)
    if (!direct) {
      direct = analyzeDirectMarkdownReferences(resource.raw, ref.source.path, portable)
      sourceAnalyses.set(path, direct)
    }
    const hits = direct.references.filter(candidate => candidate.relation === ref.relation && candidate.kind === ref.kind
      && candidate.source.line === ref.source.line && candidate.target === ref.target
      && ((ref.kind === 'include' || ref.kind === 'snippet') || candidate.authoredTarget === ref.authoredTarget))
    const column = hits.filter(candidate => candidate.source.column === ref.source.column)
    const found = column.length === 1 ? column[0] : hits.length === 1 ? hits[0] : undefined
    if (!found?.rewrite) fail()
    const owner = logical(dest(path))
    if (found.rewrite.expectedText === replacement
      || ((ref.kind === 'include' || ref.kind === 'snippet')
        && resolveLogicalResourceReference(owner, found.authoredTarget) === replacement.slice(2))) return
    if (resource.kinds.has('snippet')) fail('conflicting-bundle-resource-use')
    const ranges = sourceEdits.get(path) ?? new Map()
    const prev = ranges.get(found.rewrite.startOffset)
    if (prev && (prev.endOffset !== found.rewrite.endOffset || prev.replacement !== replacement)) fail()
    ranges.set(found.rewrite.startOffset, { ...found.rewrite, replacement })
    sourceEdits.set(path, ranges)
  }

  const contentKey = (ref: PortableMarkdownReference, source: string, target: string) =>
    JSON.stringify([source, ref.source.line, ref.kind, target])
  const navigationKey = (ref: NavRef, source: string, target: string | null, ambiguous: boolean) =>
    JSON.stringify([source, ref.source.line, ref.kind, target, ambiguous, ref.anchor, ref.wikiAlias])
  const count = (bag: Map<string, number>, key: string) => bag.set(key, 1 + (bag.get(key) ?? 0))
  const expectedContent = new Map<string, number>()
  const expectedNavigation = new Map<string, number>()
  for (const { reference, path } of graph.content) {
    signal.throwIfAborted()
    const next = dest(path)
    // Rooted resource aliases are interpreted identically from nested Includes.
    edit(reference, '@/' + next)
    count(expectedContent, contentKey(reference, logical(dest(doc(reference.source.path))), next))
  }
  for (const { reference, path, ambiguous } of graph.navigation) {
    signal.throwIfAborted()
    const source = logical(dest(doc(reference.source.path)))
    const current = resolve(reference.target, source)
    if (ambiguous) fail('ambiguous-bundle-navigation')
    const next = path ? logical(dest(path)) : null
    if (reference.kind !== 'anchor' && (current.target !== next || current.ambiguous)) {
      let safe = next
      if (!safe) {
        // An explicit missing address prevents fallback to an existing
        // same-name Note. This namespace is not created by the import.
        const stem = 'nuvyn-unbundled/' + digest(reference.target).slice(0, 24)
        safe = stem
        for (let suffix = 1; resolve('@/' + safe, source).target; suffix++) safe = stem + '-' + suffix
      }
      edit(reference, '@/' + safe + (reference.kind === 'link' ? '.md' : ''))
    }
    count(expectedNavigation, navigationKey(reference, source, next, false))
  }

  const results = new Map<string, MappedBundleResource>()
  for (const file of bundle.resources.values()) {
    signal.throwIfAborted()
    const path = dest(file.path)
    let { raw, bytes } = file
    const changes = sourceEdits.get(file.path)
    if (changes && raw !== undefined) {
      let end = raw.length
      const original = raw
      for (const span of [...changes.values()].sort((a, b) => b.startOffset - a.startOffset)) {
        if (span.endOffset > end || original.slice(span.startOffset, span.endOffset) !== span.expectedText) fail()
        raw = raw.slice(0, span.startOffset) + span.replacement + raw.slice(span.endOffset)
        end = span.startOffset
      }
      bytes = encoder.encode(raw)
      if (bytes.length > (file.kinds.has('include') ? MAX_INCLUDE_BYTES : MAX_EXPANDED_MARKDOWN_BYTES)) fail('resource-limit')
    }
    results.set(path, { ...file, path, originalPath: file.path, raw, bytes })
  }
  const root = results.get(dest(bundle.entry.path))!
  const reparsed = await analyzeMarkdownDependencies(root.raw!, logical(root.path), {
    async read({ kind, path }) {
      signal.throwIfAborted()
      const resource = results.get(path)
      if (!resource?.kinds.has(kind) || kind === 'image') fail()
      const content = kind === 'snippet' ? utf8.decode(resource.bytes) : resource.raw
      if (content === undefined) fail()
      return { kind, path, content }
    },
  }, signal, portable)
  if (reparsed.resourceIssues.length || reparsed.unmapped || reparsed.unsupportedHtml) fail()
  const actualContent = new Map<string, number>()
  const actualNavigation = new Map<string, number>()
  let externalImages = 0
  for (const ref of reparsed.portableReferences ?? []) {
    if (ref.relation === 'external' && ref.kind === 'image') externalImages += 1
    if (ref.relation === 'content') count(actualContent, contentKey(ref, ref.source.path, ref.target))
    if (ref.relation === 'navigation') {
      const match = ref.kind === 'anchor'
        ? { target: ref.source.path, ambiguous: false } : resolve(ref.target, ref.source.path)
      count(actualNavigation, navigationKey(ref, ref.source.path, match.target, match.ambiguous))
    }
  }
  const equal = (left: Map<string, number>, right: Map<string, number>) =>
    left.size === right.size && [...left].every(([signature, n]) => right.get(signature) === n)
  if (externalImages !== graph.externalImages || !equal(expectedContent, actualContent)
    || !equal(expectedNavigation, actualNavigation)) fail()
  return results
}
