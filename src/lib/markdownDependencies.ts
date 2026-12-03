import type { RuleInline } from 'markdown-it/lib/parser_inline.mjs'
import link from 'markdown-it/lib/rules_inline/link.mjs'
import image from 'markdown-it/lib/rules_inline/image.mjs'
import type { MarkdownDependency, ReferenceLocation } from '../../shared/knowledgeIntegrity'
import { markdownBodyForRender } from './frontmatter'
import { createNoteMarkdownParser } from './noteMarkdownParser'
import {
  expandMarkdownResources,
  markdownResourceImageUrl,
  type MarkdownResourceExpansionIssue,
  type MarkdownResourceResolver,
} from './markdownResources'
import { getDeferredWiki, parseInternalMarkdownHref, type WikiLinkEnv } from './wikiLinks'

const parser = createNoteMarkdownParser()

// MarkdownIt owns grammar and reference-definition resolution. Record exactly
// what its successful rules consumed, before typography and other core rules.
function capture(rule: RuleInline, type: string): RuleInline {
  return (state, silent) => {
    const start = state.pos
    const before = state.tokens.length
    if (!rule(state, silent)) return false
    if (!silent && (state.env as WikiLinkEnv).captureReferenceSource) {
      const token = state.tokens.slice(before).find(token => token.type === type)
      if (token) token.meta = { ...token.meta, referenceRange: [start, state.pos] }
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

export interface MarkdownDependencyAnalysis {
  dependencies: MarkdownDependency[]
  headingIds: Set<string>
  resourceIssues: MarkdownResourceExpansionIssue[]
  /** A parser-owned reference could not be mapped back to unmodified source. */
  unmapped: boolean
  rawHtmlAnchors: boolean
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

/** Analyze one Reader surface, including its selected Include ranges. This
 * never renders HTML or loads any of the Reader's widget and highlight code. */
export async function analyzeMarkdownDependencies(
  raw: string,
  path: string,
  resourceResolver: MarkdownResourceResolver,
  signal?: AbortSignal,
): Promise<MarkdownDependencyAnalysis> {
  const body = markdownBodyForRender(raw)
  const dependencies: MarkdownDependency[] = []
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
      dependencies.push({
        relation: 'content', kind: event.kind, target: event.resourcePath,
        source: { path: event.sourcePath.slice(0, -3), line: rawLine(event.sourcePath, event.line), raw: event.raw },
      })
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
    for (const child of token.children) {
      if (!child.meta?.referenceRange) continue
      const image = child.type === 'image'
      const href = child.attrGet(image ? 'src' : 'href') ?? ''
      const wiki = getDeferredWiki(child)
      if (!wiki && (!href || (isExternal(href) && !(image && /^board:/iu.test(href))))) continue
      const [start, end] = child.meta.referenceRange as [number, number]
      const firstLineIndex = lineIndexAt(starts, start)
      const lastLineIndex = lineIndexAt(starts, end - 1)
      const flatLine = token.map[0] + firstLineIndex
      const lastFlatLine = token.map[0] + lastLineIndex
      const sourcePath = expanded.sourcePathByLine[flatLine]
      const sourceLine = expanded.sourceLineByLine[flatLine]
      if (sourcePath === ownPath && sourceLine !== undefined && sourceLine <= body.insertedTitleLines) continue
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
      if (wiki) {
        dependencies.push({ relation: 'navigation', kind: 'wiki', source, target: wiki.ref, anchor: wiki.anchor })
      } else if (image) {
        // App-root images are public URLs, unless they explicitly use the
        // authenticated Vault image resource route.
        if (href.startsWith('/') && !href.startsWith('/api/markdown-resources?')) continue
        dependencies.push(contentReference(/^board:/iu.test(href) ? 'board' : 'image', href, source))
      } else if (href.startsWith('#') && href.length > 1) {
        dependencies.push({ relation: 'navigation', kind: 'anchor', source, target: path, anchor: href.slice(1) })
      } else if (markdownResourceImageUrl(source.path, href) || href.startsWith('/api/markdown-resources?')) {
        dependencies.push(contentReference('attachment', href, source))
      } else if (href.startsWith('/vault/')) {
        const parsed = parseInternalMarkdownHref('@/' + href.slice('/vault/'.length))
        if (parsed) dependencies.push({
          relation: 'navigation', kind: 'link', source, target: parsed.path, anchor: parsed.anchor,
        })
      } else {
        const parsed = parseInternalMarkdownHref(href)
        if (parsed) dependencies.push({
          relation: 'navigation', kind: 'link', source, target: parsed.path, anchor: parsed.anchor,
        })
      }
    }
  }
  return { dependencies, resourceIssues, headingIds, unmapped, rawHtmlAnchors }
}
