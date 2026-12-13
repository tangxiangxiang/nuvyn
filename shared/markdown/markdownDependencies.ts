import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import type { RuleBlock } from 'markdown-it/lib/parser_block.mjs'
import reference from 'markdown-it/lib/rules_block/reference.mjs'
import type { RuleInline } from 'markdown-it/lib/parser_inline.mjs'
import link from 'markdown-it/lib/rules_inline/link.mjs'
import image from 'markdown-it/lib/rules_inline/image.mjs'
import type { MarkdownDependency, ReferenceLocation } from '../knowledgeIntegrity'
import { markdownBodyForRender, parseDoc } from './frontmatter'
import { createNoteMarkdownParser } from './noteMarkdownParser'
import {
  collectDirectResourceDirectives,
  expandMarkdownResources,
  resolveLogicalResourceReference,
  markdownResourceImageUrl,
  type MarkdownResourceExpansionIssue,
  type MarkdownResourceResolver,
} from './markdownResources'
import { getDeferredWiki, parseInternalMarkdownHref, type WikiLinkEnv } from './wikiLinks'

const parser = createNoteMarkdownParser()

type Destination = { source: string; start: number; end: number; href: string }
type Definition = { line: number; column: number; expected: string }
type RewriteEnv = WikiLinkEnv & {
  captureRewriteSource?: boolean
  references?: Record<string, { href: string }>
  definitions?: Map<string, Definition>
}

function observeDestination<T>(md: MarkdownIt, destinations: Destination[], run: () => T): T {
  const parse = md.helpers.parseLinkDestination
  md.helpers.parseLinkDestination = (source, start, max) => {
    const result = parse(source, start, max)
    if (result.ok) {
      const angle = source[start] === '<' && source[result.pos - 1] === '>'
      destinations.push({ source, start: start + Number(angle), end: result.pos - Number(angle), href: md.normalizeLink(result.str) })
    }
    return result
  }
  try { return run() } finally { md.helpers.parseLinkDestination = parse }
}

// Observe the winning reference definition. MarkdownIt keeps the first
// normalized label and ignores later duplicates; we never select one by text.
const captureDefinition: RuleBlock = (state, startLine, endLine, silent) => {
  const env = state.env as RewriteEnv
  if (silent || !env.captureRewriteSource) return reference(state, startLine, endLine, silent)
  const destinations: Destination[] = []
  const keys: string[] = []
  const refs = env.references ?? {}
  env.references = new Proxy(refs, {
    set(target, key, value) {
      if (typeof key === 'string') keys.push(key)
      return Reflect.set(target, key, value)
    },
  })
  let accepted: boolean
  try {
    accepted = observeDestination(state.md, destinations, () => reference(state, startLine, endLine, false))
  } finally { env.references = refs }
  const key = keys[0]
  const range = destinations[0]
  if (accepted && key !== undefined && range && refs[key]?.href === range.href) {
    let line = startLine
    let offset: number
    if (range.source === state.src) {
      // Markdown-it 14.3 scans the full parser buffer. Its destination offset
      // is absolute in this normalized/masked input, not in the raw Note.
      while (line + 1 < state.line && state.bMarks[line + 1]! <= range.start) line++
      offset = range.start
    } else {
      // Earlier 14.x versions pass a locally assembled definition string.
      const prefix = range.source.slice(0, range.start)
      line += prefix.split('\n').length - 1
      const column = prefix.length - prefix.lastIndexOf('\n') - 1
      offset = state.bMarks[line]! + state.tShift[line]! + column
    }
    const expected = range.source.slice(range.start, range.end)
    const lineStart = state.bMarks[line]!
    if (line < state.line && offset >= lineStart + state.tShift[line]!
      && offset + expected.length <= state.eMarks[line]! && !expected.includes('\n')
      && state.src.slice(offset, offset + expected.length) === expected) {
      const physicalStart = lineStart === 0 ? 0 : state.src.lastIndexOf('\n', lineStart - 1) + 1
      env.definitions?.set(key, { line, column: offset - physicalStart, expected })
    }
  }
  return accepted
}
parser.block.ruler.at('reference', captureDefinition)

// MarkdownIt decides which rules and destinations are valid. These wrappers
// record accepted source ranges only; they do not reimplement link grammar.
function capture(rule: RuleInline, type: string): RuleInline {
  return (state, silent) => {
    const start = state.pos
    const before = state.tokens.length
    const env = state.env as RewriteEnv
    const destinations: Destination[] = []
    const labels: string[] = []
    const refs = env.references
    const rewrite = !silent && env.captureRewriteSource
    if (rewrite && refs) {
      env.references = new Proxy(refs, {
        get(target, key) {
          if (typeof key === 'string' && Object.hasOwn(target, key)) labels.push(key)
          return Reflect.get(target, key)
        },
      })
    }
    let accepted: boolean
    try {
      accepted = rewrite ? observeDestination(state.md, destinations, () => rule(state, false)) : rule(state, silent)
    } finally {
      if (rewrite && refs) env.references = refs
    }
    if (!accepted) return false
    if (!silent && env.captureReferenceSource) {
      const token = state.tokens.slice(before).find(token => token.type === type)
      if (token) {
        const href = token.attrGet(type === 'image' ? 'src' : 'href')
        const key = labels[0]
        const destination = destinations.find(d => d.source === state.src
          && d.start >= start && d.end <= state.pos && d.href === href)
        // A reference lookup precedes parsing the label's children. For an
        // inline link with a nested image, its own direct destination wins.
        token.meta = { ...token.meta, referenceRange: [start, state.pos],
          ...(rewrite && destination ? { destination } : rewrite && key !== undefined && refs?.[key]?.href === href
            ? { definition: env.definitions?.get(key) } : {}) }
      }
    }
    return true
  }
}
parser.inline.ruler.at('link', capture(link, 'link_open'))
parser.inline.ruler.at('image', capture(image, 'image'))

const isExternal = (href: string) => /^(?:\/\/|[a-z][a-z\d+.-]*:)/iu.test(href)

function contentReference(kind: 'image' | 'attachment' | 'board', target: string, source: ReferenceLocation): MarkdownDependency {
  const resourceUrl = markdownResourceImageUrl(source.path, target)
  const resourceQuery = target.startsWith('/api/markdown-resources?')
    ? new URLSearchParams(target.split('?')[1])
    : resourceUrl ? new URLSearchParams(resourceUrl.split('?')[1]) : null
  const canonical = resourceQuery?.get('kind') === 'image' && !resourceQuery.has('source')
    ? resourceQuery.get('path')
    : null
  return { relation: 'content', kind, source, target: canonical ?? target }
}

function dependencyFromToken(
  child: Token,
  source: ReferenceLocation,
  path: string,
  importedName?: (href: string) => { path: string; anchor?: string } | null,
): MarkdownDependency | undefined {
  const image = child.type === 'image'
  const href = child.attrGet(image ? 'src' : 'href') ?? ''
  const wiki = getDeferredWiki(child)
  if (wiki) return { relation: 'navigation', kind: 'wiki', source, target: wiki.ref, anchor: wiki.anchor }
  if (!href || (isExternal(href) && !(image && /^board:/iu.test(href)))) return
  if (image) {
    if (href.startsWith('/') && !href.startsWith('/api/markdown-resources?')) return
    return contentReference(/^board:/iu.test(href) ? 'board' : 'image', href, source)
  }
  if (href.startsWith('#') && href.length > 1) {
    return { relation: 'navigation', kind: 'anchor', source, target: path, anchor: href.slice(1) }
  }
  if (markdownResourceImageUrl(source.path, href) || href.startsWith('/api/markdown-resources?')) {
    return contentReference('attachment', href, source)
  }
  const parsed = parseInternalMarkdownHref(href.startsWith('/vault/') ? '@/' + href.slice('/vault/'.length) : href)
    ?? (importedName ? importedName(href) : null)
  if (parsed) return { relation: 'navigation', kind: 'link', source, target: parsed.path, anchor: parsed.anchor }
}

export interface MarkdownDependencyAnalysis {
  dependencies: MarkdownDependency[]
  headingIds: Set<string>
  resourceIssues: MarkdownResourceExpansionIssue[]
  /** A parser-owned reference could not be mapped back to unmodified source. */
  unmapped: boolean
  rawHtmlAnchors: boolean
  /** Bundle-only tracking. The integrity report's reference model is unchanged. */
  portableReferences?: PortableMarkdownReference[]
  unsupportedHtml?: boolean
}

export type PortableMarkdownReference =
  | (MarkdownDependency & { authoredTarget: string; wikiAlias?: string })
  | { relation: 'external' | 'inline'; kind: 'image' | 'link'; source: ReferenceLocation; target: string }

function unsupportedPortableHtml(tokens: Token[]): boolean {
  const unsupported = (token: Token) => token.type.startsWith('html_')
    && token.content.replace(/<!--[\s\S]*?-->/gu, '').trim() !== ''
  return tokens.some(token => unsupported(token) || token.children?.some(unsupported))
}

function lineIndexAt(starts: number[], position: number): number {
  let low = 0
  let high = starts.length
  while (low + 1 < high) {
    const mid = (low + high) >>> 1
    if (starts[mid]! <= position) low = mid
    else high = mid
  }
  return low
}

function referenceColumns(token: Token, lines: string[], usedColumns: Map<number, number>) {
  const table = token.meta?.nuvynTableCell === true
  const contentLines = token.content.split('\n')
  const starts: number[] = []
  let position = 0
  const columns = contentLines.map((text, index) => {
    starts.push(position)
    position += text.length + 1
    const line = token.map![0] + index
    const spelling = table ? text.replaceAll('|', '\\|') : text
    const start = (lines[line] ?? '').indexOf(spelling, usedColumns.get(line) ?? 0)
    if (table && start >= 0) usedColumns.set(line, start + spelling.length)
    const pipes = table ? [...text.matchAll(/\|/gu)].map(match => match.index) : []
    return (offset: number) => {
      if (start < 0) return -1
      const escaped = pipes.length && pipes[0]! < offset ? lineIndexAt(pipes, offset - 1) + 1 : 0
      return start + offset + escaped
    }
  })
  return { starts, columns }
}

/** Analyze one Reader surface, including its selected Include ranges. This
 * never renders HTML or loads any of the Reader's widget and highlight code. */
export async function analyzeMarkdownDependencies(
  raw: string,
  path: string,
  resourceResolver: MarkdownResourceResolver,
  signal?: AbortSignal,
  options?: { portable: true },
): Promise<MarkdownDependencyAnalysis> {
  const body = markdownBodyForRender(raw)
  const dependencies: MarkdownDependency[] = []
  const portableReferences: PortableMarkdownReference[] = []
  const resourceIssues: MarkdownResourceExpansionIssue[] = []
  const headingIds = new Set<string>()
  const ownPath = path + '.md'
  function rawLine(sourcePath: string, line: number): number {
    return sourcePath === ownPath
      ? line + body.rawBodyStartLine + body.removedLeadingBodyLines - body.insertedTitleLines - 1
      : line
  }
  const expanded = await expandMarkdownResources(body.markdown, {
    md: parser, sourcePath: path, resourceResolver, signal, maxWorkBytes: 8 * 1024 * 1024,
    onResourceReference(event) {
      if (!event.sourcePath) return
      const dependency = {
        relation: 'content', kind: event.kind, target: event.resourcePath,
        source: { path: event.sourcePath.slice(0, -3), line: rawLine(event.sourcePath, event.line), raw: event.raw },
      } as const
      dependencies.push(dependency)
      if (options) portableReferences.push({ ...dependency, authoredTarget: event.resourcePath })
    },
    onError(issue) {
      if (issue.sourcePath) resourceIssues.push({ ...issue, line: rawLine(issue.sourcePath, issue.line) })
    },
  })
  signal?.throwIfAborted()
  const env: WikiLinkEnv = {
    captureReferenceSource: true,
    deferWikiResolution: true,
  }
  const tokens = parser.parse(expanded.markdown, env)
  const lines = expanded.markdown.split('\n')
  const usedColumns = new Map<number, number>()
  let unmapped = false
  const hasHtmlId = (token: { type: string; content: string }) => token.type.startsWith('html_') && /\bid\s*=/iu.test(token.content)
  const rawHtmlAnchors = tokens.some(token => hasHtmlId(token) || token.children?.some(hasHtmlId))
  for (const token of tokens) {
    if (token.type === 'heading_open') {
      const id = token.attrGet('id')
      if (id) headingIds.add(id)
    }
    if (token.type !== 'inline' || !token.children) continue
    const hasReference = token.children.some(child => child.meta?.referenceRange)
    if (!token.map) {
      if (hasReference) unmapped = true
      continue
    }
    const table = token.meta?.nuvynTableCell === true
    if (!hasReference && !table) continue
    const { starts, columns } = referenceColumns(token, lines, usedColumns)
    for (const child of token.children) {
      if (!child.meta?.referenceRange) continue
      const image = child.type === 'image'
      const href = child.attrGet(image ? 'src' : 'href') ?? ''
      const wiki = getDeferredWiki(child)
      if (!wiki && (!href || (!options && isExternal(href) && !(image && /^board:/iu.test(href))))) continue
      const [start, end] = child.meta.referenceRange as [number, number]
      const firstLineIndex = lineIndexAt(starts, start)
      const lastLineIndex = lineIndexAt(starts, end - 1)
      const flatLine = token.map[0] + firstLineIndex
      const lastFlatLine = token.map[0] + lastLineIndex
      const sourcePath = expanded.sourcePathByLine[flatLine]
      const sourceLine = expanded.sourceLineByLine[flatLine]
      if (sourcePath === ownPath && sourceLine !== undefined && sourceLine <= body.insertedTitleLines) {
        if (options && image) unmapped = true
        continue
      }
      const column = columns[firstLineIndex]!(start - starts[firstLineIndex]!)
      const endColumn = columns[lastLineIndex]!(end - starts[lastLineIndex]!)
      const correspondingLines = expanded.sourceLineByLine.slice(flatLine, lastFlatLine + 1)
      if (!sourcePath || sourceLine === undefined || column < 0 || endColumn < 0
        || correspondingLines.some((line, index) => line !== sourceLine + index
          || expanded.sourcePathByLine[flatLine + index] !== sourcePath)) {
        unmapped = true
        continue
      }
      const source: ReferenceLocation = {
        path: sourcePath.slice(0, -3),
        line: rawLine(sourcePath, sourceLine),
        column: column + 1,
        raw: flatLine === lastFlatLine ? lines[flatLine]!.slice(column, endColumn) : [
          lines[flatLine]!.slice(column), ...lines.slice(flatLine + 1, lastFlatLine),
          lines[lastFlatLine]!.slice(0, endColumn),
        ].join('\n'),
      }
      const dependency = dependencyFromToken(child, source, path)
      if (dependency) {
        dependencies.push(dependency)
        if (options) portableReferences.push({
          ...dependency, authoredTarget: wiki?.ref ?? href, ...(wiki?.alias === undefined ? {} : { wikiAlias: wiki.alias }),
        })
      } else if (options) {
        if (/^data:/iu.test(href)) {
          portableReferences.push({ relation: 'inline', kind: image ? 'image' : 'link', source, target: href })
        } else if (isExternal(href)) {
          // External hyperlinks are navigation, whereas an image needs its
          // bytes to render. Neither is a local resource or a download target.
          portableReferences.push({ relation: 'external', kind: image ? 'image' : 'link', source, target: href })
        } else if (image) {
          // An unknown local destination must not hide an unsupported asset.
          unmapped = true
        }
      }
    }
  }
  return { dependencies, resourceIssues, headingIds, unmapped, rawHtmlAnchors,
    ...(options ? { portableReferences, unsupportedHtml: unsupportedPortableHtml(tokens) } : {}) }
}

export interface MarkdownRewriteRange {
  /** UTF-16 offsets into the original saved string; end is exclusive. */
  startOffset: number
  endOffset: number
  expectedText: string
}

export type DirectMarkdownReference = MarkdownDependency & {
  /** Original authored target before classification/decoding. */
  authoredTarget: string
  /** A shared definition can own the path for multiple occurrences. */
  rewrite?: MarkdownRewriteRange
  /** Full authored destination for replacing a Board or authenticated URL. */
  destinationRewrite?: MarkdownRewriteRange
  /** Target plus untouched suffix, with the alias separator escaped for its context. */
  wikiAliasRewrite?: MarkdownRewriteRange & { separator: string }
}

export interface DirectMarkdownAnalysis {
  references: DirectMarkdownReference[]
  /** The parser emitted a token whose source could not be located reliably. */
  unmapped: boolean
}

function authoredPathSpan(expected: string, href: string): { start: number; text: string } | undefined {
  if (href.startsWith('/api/markdown-resources?')) {
    const prefix = '/api/markdown-resources?'
    if (!expected.startsWith(prefix)) return
    const query = new URLSearchParams(expected.slice(prefix.length))
    if (query.getAll('path').length !== 1 || query.has('source') || query.get('kind') !== 'image') return
    const path = /(?:[?&])path=([^&#]+)(?=&|$)/u.exec(expected)
    if (!path) return
    return { start: path.index + '?path='.length, text: path[1]! }
  }
  // Keep anchors, including the original URL escapes, verbatim.
  const text = (expected.split('#', 1)[0] ?? '').replace(/\\$/u, '')
  return text && !text.includes('\n') ? { start: 0, text } : undefined
}

/** Analyze only the saved source. Uses the production grammar and the same
 * reference classifier as expanded analysis, but never resolves an Include. */
export function analyzeDirectMarkdownReferences(raw: string, path: string, options?: { portable?: true; importedName?: (href: string) => { path: string; anchor?: string } | null }): DirectMarkdownAnalysis {
  const { content } = parseDoc(raw)
  const bodyStart = raw.length - content.length
  const firstLine = raw.slice(0, bodyStart).split(/\r\n|\n|\r/u).length
  const physical = content.split(/(\r\n|\n|\r)/u)
  const lines: string[] = []
  const offsets: number[] = []
  let offset = bodyStart
  for (let i = 0; i < physical.length; i += 2) {
    offsets.push(offset)
    lines.push(physical[i]!)
    offset += physical[i]!.length + (physical[i + 1]?.length ?? 0)
  }
  const normalized = lines.join('\n')
  const directives = collectDirectResourceDirectives(parser, normalized)
  const masked = [...lines]
  const references: DirectMarkdownReference[] = []
  let unmapped = false
  function rangeAt(line: number, column: number, expectedText: string): MarkdownRewriteRange | undefined {
    if (column < 0 || !expectedText || lines[line]?.slice(column, column + expectedText.length) !== expectedText) return
    const startOffset = offsets[line]! + column
    return { startOffset, endOffset: startOffset + expectedText.length, expectedText }
  }
  for (const { directive, line, raw: expression, column } of directives) {
    masked[line] = ''
    const target = resolveLogicalResourceReference(path, directive.pathReference)
    if (!target) continue
    const rewrite = column === undefined ? undefined : rangeAt(line, column, directive.pathReference)
    references.push({ kind: directive.kind, relation: 'content', target, authoredTarget: directive.pathReference, rewrite,
      source: { path, line: firstLine + line, column: (column ?? 0) + 1, raw: expression } })
  }
  const env: RewriteEnv = { captureReferenceSource: true, captureRewriteSource: true, deferWikiResolution: true, definitions: new Map() }
  const tokens = parser.parse(masked.join('\n'), env)
  const usedColumns = new Map<number, number>()
  for (const token of tokens) {
    if (token.type !== 'inline' || !token.children) continue
    const hasReferences = token.children.some(child => child.meta?.referenceRange)
    if (!token.map) {
      if (hasReferences) {
        unmapped = true
        // Retain the accepted target even when its bytes weren't mapped. An
        // affected target then blocks maintenance instead of vanishing.
        for (const child of token.children) {
          if (!child.meta?.referenceRange) continue
          const [start, end] = child.meta.referenceRange as [number, number]
          const item = dependencyFromToken(child, { path, line: firstLine, raw: token.content.slice(start, end) }, path, options?.importedName)
          if (item) references.push({ ...item, authoredTarget: getDeferredWiki(child)?.ref
            ?? child.attrGet(child.type === 'image' ? 'src' : 'href') ?? '' })
        }
      }
      continue
    }
    if (!hasReferences && !token.meta?.nuvynTableCell) continue
    const { starts, columns } = referenceColumns(token, masked, usedColumns)
    for (const child of token.children) {
      if (!child.meta?.referenceRange) continue
      const [start, end] = child.meta.referenceRange as [number, number]
      const inlineLine = lineIndexAt(starts, start)
      const line = token.map[0] + inlineLine
      const column = columns[inlineLine]!(start - starts[inlineLine]!)
      const expression = token.content.slice(start, end)
      const dependency = dependencyFromToken(child, { path, line: firstLine + line,
        ...(column >= 0 ? { column: column + 1 } : {}), raw: expression }, path, options?.importedName)
      if (!dependency) continue
      const href = child.attrGet(child.type === 'image' ? 'src' : 'href') ?? ''
      const wiki = getDeferredWiki(child)
      let rewrite: MarkdownRewriteRange | undefined
      let destinationRewrite: MarkdownRewriteRange | undefined
      let wikiAliasRewrite: DirectMarkdownReference['wikiAliasRewrite']
      if (wiki) {
        const leading = expression.slice(2).search(/\S/u)
        if (column >= 0 && leading >= 0 && expression.slice(2 + leading).startsWith(wiki.ref)) {
          const startColumn = column + 2 + leading
          rewrite = rangeAt(line, startColumn, wiki.ref)
          if (options?.portable && rewrite && wiki.alias === undefined && expression.endsWith(']]')) {
            const suffix = expression.slice(2 + leading + wiki.ref.length, -2)
            const tableCell = token.meta?.nuvynTableCell === true
            const spelling = tableCell ? suffix.replaceAll('|', '\\|') : suffix
            const range = rangeAt(line, startColumn, wiki.ref + spelling)
            if (range) wikiAliasRewrite = {
              ...range,
              separator: /\|\s*$/u.test(suffix) ? '' : tableCell ? '\\|' : '|',
            }
          }
        }
      } else if (dependency.kind !== 'anchor' && (options?.portable || dependency.kind !== 'board')) {
        const definition = child.meta.definition as Definition | undefined
        const destination = child.meta.destination as Destination | undefined
        if (definition || destination) {
          const expected = definition?.expected ?? destination!.source.slice(destination!.start, destination!.end)
          function locate(span: { start: number; text: string }) {
            if (definition) return rangeAt(definition.line, definition.column + span.start, span.text)
            const inlineStart = destination!.start + span.start
            const rangeLine = lineIndexAt(starts, inlineStart)
            const rangeColumn = columns[rangeLine]!(inlineStart - starts[rangeLine]!)
            return rangeAt(token.map![0] + rangeLine, rangeColumn, span.text)
          }
          const span = authoredPathSpan(expected, href)
          if (span && dependency.kind !== 'board') rewrite = locate(span)
          if (options?.portable && !expected.includes('\n')) destinationRewrite = locate({ start: 0, text: expected })
        }
      }
      references.push({ ...dependency, authoredTarget: wiki?.ref ?? href, rewrite,
        ...(destinationRewrite ? { destinationRewrite } : {}), ...(wikiAliasRewrite ? { wikiAliasRewrite } : {}) })
    }
  }
  return { references, unmapped }
}
