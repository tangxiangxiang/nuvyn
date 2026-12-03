import path from 'node:path'
import MarkdownIt from 'markdown-it'
import { classifyDiaryPath } from '../shared/diaryProtocol.js'
import { findMarkdownInlineSourceOwnership } from '../src/lib/markdownInlineSource.js'
import { resolveWikiTarget } from '../shared/linkResolve.js'
import {
  isAllowedResourcePath,
  parseMarkdownResourceDirective,
  resolveLogicalResourceReference,
} from '../src/lib/markdownResources.js'

const markdown = new MarkdownIt({ html: true })

export interface NoteRelocation {
  source: string
  destination: string
  kind?: 'file' | 'folder'
}

export function relocatedPath(value: string, move: NoteRelocation): string {
  return (move.kind === 'file' ? value === move.source : value.startsWith(move.source + '/'))
    ? move.destination + value.slice(move.source.length)
    : value
}

function mappedPath(value: string, moves: readonly NoteRelocation[], resource = false): string {
  for (const move of moves) {
    if (resource && move.kind === 'file') {
      if (value === move.source + '.md') return move.destination + '.md'
      continue
    }
    const next = relocatedPath(value, move)
    if (next !== value) return next
  }
  return value
}

function resolveMaintenanceTarget(ref: string, source: string, paths: string[]): string | null {
  if (/^(?:\.\/|\.\.\/|@\/)/u.test(ref)) return resolveWikiTarget(ref, source, paths)
  const bare = ref.replace(/\.md$/i, '')
  const sourceDir = path.posix.dirname(source)
  const sameDir = sourceDir === '.' ? bare : sourceDir + '/' + bare
  if (paths.includes(sameDir)) return sameDir
  if (paths.includes(bare)) return bare
  if (bare.includes('/')) return null
  const matching = paths.filter(candidate => path.posix.basename(candidate).toLowerCase() === bare.toLowerCase())
  return matching.length === 1 ? resolveWikiTarget(ref, source, paths) : null
}

interface Reference {
  line: number
  start: number
  end: number
  text: string
  kind: 'wiki' | 'md' | 'image' | 'snippet' | 'include'
}

function referencesIn(raw: string): { lines: string[]; references: Reference[] } {
  // Delimiters stay in their own array slots so a rewrite never normalizes CRLF.
  const lines = raw.split(/(\r\n|\n|\r)/u)
  const code = new Set<number>()
  const tokens = markdown.parse(raw, {})
  for (const token of tokens) {
    if ((token.type === 'fence' || token.type === 'code_block' || token.type === 'html_block') && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line++) code.add(line)
    }
  }
  // Code spans may cross a physical line; MarkdownIt's actual inline
  // ownership tells us which lines must not be treated as standalone markup.
  for (const token of tokens) {
    if (token.type !== 'inline' || !token.map || !token.children || !token.content.includes('\n')) continue
    const ranges = findMarkdownInlineSourceOwnership(token.content, token.children, {
      ...markdown.helpers, normalizeLink: markdown.normalizeLink.bind(markdown),
    }).allCodeRanges
    for (const range of ranges) {
      const owned = token.content.slice(range.start, range.end)
      if (!owned.includes('\n')) continue
      const first = token.map[0] + token.content.slice(0, range.start).split('\n').length - 1
      const last = first + owned.split('\n').length - 1
      for (let line = first; line <= last; line++) code.add(line)
    }
  }
  if (/^\uFEFF?---\s*$/u.test(lines[0] ?? '')) {
    const end = lines.findIndex((line, index) => index > 0 && index % 2 === 0 && /^---\s*$/u.test(line))
    if (end !== -1) for (let i = 0; i <= end / 2; i++) code.add(i)
  }
  const references: Reference[] = []
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i]!
    const directive = parseMarkdownResourceDirective(line)
    // The Include grammar is an HTML comment; admit only a standalone
    // directive, never one inside a fenced/code block or a larger HTML block.
    const insideOwnInclude = directive?.kind === 'include' && tokens.some(token =>
      token.type === 'html_block' && token.map?.[0] === i / 2 && token.map[1] === i / 2 + 1)
    if (code.has(i / 2) && !insideOwnInclude) continue
    if (directive) {
      const prefix = /^(?:\s*<<<\s+|\s*<!--@include:\s*)/u.exec(line)![0]
      const start = line.indexOf(directive.pathReference, prefix.length)
      if (start >= 0) references.push({ line: i, start, end: start + directive.pathReference.length, text: directive.pathReference, kind: directive.kind })
      continue
    }
    const codeSpans: Array<[number, number]> = []
    for (const match of line.matchAll(/(^|[^\x60])(\x60+)(?!\x60).*?(?<!\x60)\2(?!\x60)/gu)) {
      codeSpans.push([match.index + match[1]!.length, match.index + match[0].length])
    }
    for (const match of line.matchAll(/\[\[([^\]\n]+)\]\]|(!?)\[[^\]\n]*\]\(<?([^\s)>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\)/gu)) {
      if (codeSpans.some(([from, to]) => match.index >= from && match.index < to)) continue
      let escapeCount = 0
      for (let back = match.index - 1; back >= 0 && line[back] === '\\'; back--) escapeCount++
      if (escapeCount % 2) continue
      const wiki = match[1] !== undefined
      const supplied = wiki ? match[1]!.split(/[|#]/u, 1)[0]! : match[3]!.split('#', 1)[0]!
      const text = supplied.trim()
      if (!text) continue
      const start = match.index + (wiki
        ? 2 + supplied.indexOf(text)
        : match[0].indexOf('](') + 2 + Number(match[0].includes('](<')))
      references.push({ line: i, start, end: start + text.length, text, kind: wiki ? 'wiki' : match[2] ? 'image' : 'md' })
    }
  }
  return { lines, references }
}

export async function rewriteNoteRelocation(
  raw: string,
  sourcePath: string,
  move: NoteRelocation | readonly NoteRelocation[],
  pathsBefore: string[],
  resourceExists: (path: string) => Promise<boolean>,
): Promise<string> {
  if (classifyDiaryPath(sourcePath) !== 'outside') return raw
  const moves: readonly NoteRelocation[] = 'source' in move ? [move] : move
  const sourceAfter = mappedPath(sourcePath, moves)
  const { lines, references } = referencesIn(raw)
  if (references.length === 0) return raw
  const pathsAfter = pathsBefore.map(target => mappedPath(target, moves))
  for (const ref of references.reverse()) {
    const oldTarget = ref.kind === 'wiki'
      ? resolveMaintenanceTarget(ref.text, sourcePath, pathsBefore)
      : ref.kind === 'md'
        ? resolveMaintenanceTarget(ref.text, sourcePath, pathsBefore)
        : null
    let updated: string
    if (oldTarget && classifyDiaryPath(oldTarget) === 'outside') {
      const newTarget = mappedPath(oldTarget, moves)
      // WikiLinks must be maintained explicitly when their target path
      // changes; a basename fallback may happen to work but can rebind later.
      if (resolveMaintenanceTarget(ref.text, sourceAfter, pathsAfter) === newTarget
        && !(ref.kind === 'wiki' && oldTarget !== newTarget)) continue
      if (ref.kind === 'wiki') {
        updated = `@/${newTarget}`
      } else {
        const relative = path.posix.relative(path.posix.dirname(sourceAfter), newTarget + '.md')
        updated = ref.text.startsWith('@/') ? `@/${newTarget}.md`
          : relative.startsWith('../') ? relative : `./${relative}`
      }
    } else if (['image', 'snippet', 'include'].includes(ref.kind)) {
      const kind = ref.kind as 'image' | 'snippet' | 'include'
      const resource = resolveLogicalResourceReference(sourcePath, ref.text)
      if (!resource || !isAllowedResourcePath(kind, resource) || classifyDiaryPath(resource) !== 'outside') continue
      const newResource = mappedPath(resource, moves, true)
      if (resolveLogicalResourceReference(sourceAfter, ref.text) === newResource || !await resourceExists(resource)) continue
      updated = ref.text.startsWith('@/') ? `@/${newResource}`
        : path.posix.relative(path.posix.dirname(sourceAfter), newResource)
    } else {
      continue
    }
    const line = lines[ref.line]!
    lines[ref.line] = line.slice(0, ref.start) + updated + line.slice(ref.end)
  }
  return lines.join('')
}
