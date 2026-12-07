import { createHash } from 'node:crypto'
import { createWikiTargetDetailsResolver, naturalPathCompare, type WikiTargetDetails } from '../shared/linkResolve.js'
import {
  analyzeDirectMarkdownReferences, analyzeMarkdownDependencies,
  type MarkdownRewriteRange, type PortableMarkdownReference,
} from '../shared/markdown/markdownDependencies.js'
import { MAX_EXPANDED_MARKDOWN_BYTES, MAX_INCLUDE_BYTES, resolveLogicalResourceReference } from '../shared/markdown/markdownResources.js'
import type { readPortableBundle, ValidatedBundleResource } from './noteBundleManifest.js'
import type { analyzeNoteBundleGraph } from './noteBundleGraph.js'
import { NoteBundleValidationError } from './noteBundleZip.js'

type Bundle = Awaited<ReturnType<typeof readPortableBundle>>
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

export interface BundleRewriteDiagnostics {
  /** Ambiguous reference occurrences that could not keep their original candidates. */
  degradedNavigation: number
}

export async function rewriteNoteBundle(
  bundle: Bundle, graph: Graph, mapping: ReadonlyMap<string, string>, existingNotes: readonly string[], signal: AbortSignal, diagnostics?: BundleRewriteDiagnostics,
): Promise<Map<string, MappedBundleResource>> {
  if (mapping.size !== bundle.resources.size || new Set(mapping.values()).size !== mapping.size) fail()
  function dest(path: string): string {
    const value = mapping.get(path)
    if (!value) fail()
    return value
  }
  const notes = [...bundle.resources.values()].filter(resource => resource.raw !== undefined)
  const originalPaths = new Map(notes.map(resource => [logical(resource.path.slice('vault/'.length)), resource.path]))
  const incoming = notes.map(resource => logical(dest(resource.path)))
  const inventory = [...new Set([...existingNotes, ...incoming])].sort()
  const resolveOriginal = createWikiTargetDetailsResolver([...originalPaths.keys()].sort())
  const resolve = createWikiTargetDetailsResolver(inventory)
  const resolveCold = createWikiTargetDetailsResolver([...inventory].sort(naturalPathCompare))
  // Cold rebuilds use the tree's natural order; the warm LinkIndex appends
  // newly created documents. Both must agree with canonical archive order.
  const resolveAppended = createWikiTargetDetailsResolver([...existingNotes, ...incoming])
  let degradedNavigation = 0
  const mappedCandidates = new WeakMap<readonly string[], readonly string[]>()
  const signatureCache = new WeakMap<readonly string[], string>()
  const sameOrder = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length && left.every((item, i) => right[i] === item)
  function ambiguousSignature(match: WikiTargetDetails): string | undefined {
    if (!match.ambiguous) return undefined
    let signature = signatureCache.get(match.candidates)
    if (!signature) {
      signature = digest(JSON.stringify([match.priority, match.candidates]))
      signatureCache.set(match.candidates, signature)
    }
    return signature
  }
  const sourceAnalyses = new Map<string, ReturnType<typeof analyzeDirectMarkdownReferences>>()
  const sourceEdits = new Map<string, Map<number, MarkdownRewriteRange & { replacement: string }>>()

  function edit(ref: ContentRef | NavRef, replacement: string, fallbackLabel?: string) {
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
    // Use a parser-owned alias span only when available; a provably
    // nonbinding target is more important than matching the old label.
    const withAlias = fallbackLabel !== undefined && found.wikiAliasRewrite
    const span = withAlias || found.rewrite
    if (withAlias) {
      const suffix = withAlias.expectedText.slice(found.rewrite.expectedText.length)
      replacement += suffix + withAlias.separator + fallbackLabel
    }
    const ranges = sourceEdits.get(path) ?? new Map()
    const prev = ranges.get(span.startOffset)
    if (prev && (prev.endOffset !== span.endOffset || prev.replacement !== replacement)) fail()
    ranges.set(span.startOffset, { ...span, replacement })
    sourceEdits.set(path, ranges)
    return Boolean(withAlias)
  }

  const contentKey = (ref: PortableMarkdownReference, source: string, target: string) =>
    JSON.stringify([source, ref.source.line, ref.kind, target])
  const navigationKey = (
    ref: NavRef, source: string, target: string | null, ambiguity?: string, alias = ref.wikiAlias,
  ) => JSON.stringify([source, ref.source.line, ref.kind, target, ambiguity, ref.anchor, alias])
  const count = (bag: Map<string, number>, root: string, signature: string) => {
    const key = JSON.stringify([root, signature])
    bag.set(key, 1 + (bag.get(key) ?? 0))
  }
  const expectedContent = new Map<string, number>()
  const expectedNavigation = new Map<string, number>()
  for (const { root, reference, path } of graph.content) {
    signal.throwIfAborted()
    const next = dest(path)
    // Rooted resource aliases are interpreted identically from nested Includes.
    edit(reference, '@/' + next)
    count(expectedContent, root, contentKey(reference, logical(dest(doc(reference.source.path))), next))
  }
  for (const { root, reference, path, ambiguous } of graph.navigation) {
    signal.throwIfAborted()
    const source = logical(dest(doc(reference.source.path)))
    if (reference.kind === 'anchor') {
      count(expectedNavigation, root, navigationKey(reference, source, source))
      continue
    }
    const current = resolve(reference.target, source)
    let next = path ? logical(dest(path)) : null
    let alias = reference.wikiAlias
    let ambiguity: string | undefined
    if (ambiguous) {
      const original = resolveOriginal(reference.target, reference.source.path.slice('vault/'.length))
      if (!original.ambiguous) fail()
      let expected = mappedCandidates.get(original.candidates)
      if (!expected) {
        expected = original.candidates.map(candidate => {
          const path = originalPaths.get(candidate)
          return path ? logical(dest(path)) : fail()
        })
        mappedCandidates.set(original.candidates, expected)
      }
      const appended = resolveAppended(reference.target, source)
      const cold = resolveCold(reference.target, source)
      if (current.target === next && current.priority === original.priority && appended.priority === original.priority
        && cold.priority === original.priority
        && sameOrder(expected, current.candidates) && sameOrder(expected, appended.candidates)
        && sameOrder(expected, cold.candidates)
        && !cold.candidates.some((candidate, i) => i > 0 && naturalPathCompare(cold.candidates[i - 1]!, candidate) === 0)) {
        ambiguity = ambiguousSignature(current)
      } else {
        // No externally supplied manifest claims can authorize an existing
        // Vault candidate, and losing competitors cannot choose a winner.
        next = null
        degradedNavigation += 1
      }
    }
    if (!ambiguity && (ambiguous || current.target !== next || current.ambiguous)) {
      let safe = next
      if (!safe) {
        // An explicit missing address prevents fallback to an existing
        // same-name Note. This namespace is not created by the import.
        const stem = 'nuvyn-unbundled/' + digest(reference.target).slice(0, 24)
        safe = stem
        for (let suffix = 1; resolve('@/' + safe, source).target; suffix++) safe = stem + '-' + suffix
      }
      const fallbackLabel = reference.kind === 'wiki' && alias === undefined ? reference.authoredTarget : undefined
      if (edit(reference, '@/' + safe + (reference.kind === 'link' ? '.md' : ''), fallbackLabel)) alias = fallbackLabel
    }
    count(expectedNavigation, root, navigationKey(reference, source, next, ambiguity, alias))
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
  const actualContent = new Map<string, number>()
  const actualNavigation = new Map<string, number>()
  let externalImages = 0
  for (const entry of bundle.roots) {
    const root = results.get(dest(entry.path))!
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
    for (const ref of reparsed.portableReferences ?? []) {
      if (ref.relation === 'external' && ref.kind === 'image') externalImages += 1
      if (ref.relation === 'content') count(actualContent, entry.path, contentKey(ref, ref.source.path, ref.target))
      if (ref.relation === 'navigation') {
        if (ref.kind === 'anchor') count(actualNavigation, entry.path, navigationKey(ref, ref.source.path, ref.source.path))
        else {
          const match = resolve(ref.target, ref.source.path)
          count(actualNavigation, entry.path, navigationKey(ref, ref.source.path, match.target, ambiguousSignature(match)))
        }
      }
    }
  }
  const equal = (left: Map<string, number>, right: Map<string, number>) =>
    left.size === right.size && [...left].every(([signature, n]) => right.get(signature) === n)
  if (externalImages !== graph.externalImages || !equal(expectedContent, actualContent)
    || !equal(expectedNavigation, actualNavigation)) fail()
  if (diagnostics) diagnostics.degradedNavigation = degradedNavigation
  return results
}
