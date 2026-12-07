import path from 'node:path'
import { promises as fs } from 'node:fs'
import type { Database } from 'better-sqlite3'
import { classifyDiaryPath } from '../shared/diaryProtocol.js'
import { createWikiTargetResolver } from '../shared/linkResolve.js'
import { analyzeDirectMarkdownReferences, type DirectMarkdownReference, type MarkdownRewriteRange } from '../shared/markdown/markdownDependencies.js'
import { isAllowedResourcePath } from '../shared/markdown/markdownResources.js'
import { listSubtreePaths, naturalPathCompare } from './tree.js'
import { pendingNoteImportFence } from './noteImportTransaction.js'
import { AttachmentTrash } from './attachments/trash.js'
import { isValidPathSyntax, resolveSafeRelativePath } from './paths.js'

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

export type ReferenceMaintenanceFailureReason =
  | 'ambiguous-target' | 'would-bind-unresolved-target' | 'unmapped-source' | 'overlapping-source' | 'semantic-change'

export class NoteReferenceMaintenanceError extends Error {
  readonly source: string
  readonly line: number
  readonly reason: ReferenceMaintenanceFailureReason

  constructor(source: string, line: number, reason: ReferenceMaintenanceFailureReason) {
    super(`Cannot safely maintain a reference in ${source}:${line} (${reason})`)
    this.name = 'NoteReferenceMaintenanceError'
    this.source = source
    this.line = line
    this.reason = reason
  }
}

export type ResourcePresence = boolean | 'retained'
type NoteResolver = ReturnType<typeof createWikiTargetResolver>
type ResourceReference = Extract<DirectMarkdownReference, { relation: 'content' }>

export function resolveNoteRelocationTarget(ref: DirectMarkdownReference, resolve: NoteResolver) {
  return ref.relation === 'navigation' && ref.kind !== 'anchor' ? resolve(ref.target, ref.source.path) : null
}

function resourceKind(ref: ResourceReference) {
  return ref.kind === 'attachment' ? 'image' : ref.kind === 'board' ? null : ref.kind
}

export async function listNoteRelocationPaths(root: string, db?: Database): Promise<string[]> {
  const fenced = db ? pendingNoteImportFence(db) : undefined
  const result: string[] = []
  for (const candidate of await listSubtreePaths(root, '')) {
    if (!isValidPathSyntax(candidate) || classifyDiaryPath(candidate) !== 'outside' || fenced?.(candidate)) continue
    if (await resolveSafeRelativePath(root, candidate + '.md')
      .then(file => fs.lstat(file)).then(stat => stat.isFile()).catch(() => false)) result.push(candidate)
  }
  return result
}

export function createRelocationResourceLookup(root: string, db: Database) {
  const trash = new AttachmentTrash(db, root)
  const fenced = pendingNoteImportFence(db)
  const cache = new Map<string, Promise<ResourcePresence>>()
  return (resource: string): Promise<ResourcePresence> => {
    if (fenced(resource)) return Promise.resolve(false)
    const cached = cache.get(resource)
    if (cached) return cached
    const pending = (async (): Promise<ResourcePresence> => {
      const disk = await resolveSafeRelativePath(root, resource)
        .then(file => fs.lstat(file)).then(stat => stat.isFile()).catch(() => false)
      if (disk) return true
      return await trash.read(resource) ? 'retained' : false
    })()
    cache.set(resource, pending)
    return pending
  }
}

function relativeTarget(source: string, destination: string, explicitDot: boolean): string {
  const relative = path.posix.relative(path.posix.dirname(source), destination)
  return explicitDot && !relative.startsWith('../') ? './' + relative : relative
}

function documentSpelling(ref: DirectMarkdownReference, from: string, to: string, resolve: NoteResolver, explicitWiki: boolean): string {
  const authored = ref.rewrite?.expectedText ?? ref.authoredTarget
  const canUsePlain = (candidate: string) => {
    const match = resolve(candidate, from)
    return match.target === to && !match.ambiguous
  }
  if (ref.kind === 'wiki') {
    return (explicitWiki || !canUsePlain(to) ? '@/' : '') + to + (/\.md$/iu.test(authored) ? '.md' : '')
  }
  if (authored.startsWith('/vault/')) return '/vault/' + to + (/\.md$/iu.test(authored) ? '.md' : '')
  const suffix = /\.md$/iu.test(authored) ? '.md' : ''
  if (authored.startsWith('@/')) return '@/' + to + suffix
  if (!authored.startsWith('.') && canUsePlain(to)) return to + suffix
  return relativeTarget(from, to + suffix, true)
}

function resourceSpelling(ref: DirectMarkdownReference, from: string, to: string): string {
  if (ref.authoredTarget.startsWith('/api/markdown-resources?')) {
    return new URLSearchParams({ path: to }).toString().slice('path='.length)
  }
  if (ref.authoredTarget.startsWith('@/')) return '@/' + to
  return relativeTarget(from, to, ref.authoredTarget.startsWith('./'))
}

export function createNoteRelocationReferencePlanner(
  move: NoteRelocation | readonly NoteRelocation[],
  pathsBefore: readonly string[],
  resourceExists: (path: string) => Promise<ResourcePresence>,
  explicitWiki = true,
) {
  const moves: readonly NoteRelocation[] = 'source' in move ? [move] : move
  const inverse = moves.map(({ source, destination, kind }) => ({ source: destination, destination: source, kind }))
  const compare = (a: string, b: string) => naturalPathCompare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
  const resolveBefore = createWikiTargetResolver([...pathsBefore].sort(compare))
  const resolveAfter = createWikiTargetResolver(pathsBefore.map(target => mappedPath(target, moves)).sort(compare))
  return async (raw: string, sourcePath: string): Promise<string> => {
    if (classifyDiaryPath(sourcePath) !== 'outside') return raw
    const sourceAfter = mappedPath(sourcePath, moves)
    const { references } = analyzeDirectMarkdownReferences(raw, sourcePath)
    const edits = new Map<number, MarkdownRewriteRange & { replacement: string; line: number }>()
    const expectedTargets = new Map<number, string>()
    let unchangedAfterMove: DirectMarkdownReference[] | undefined
    const referenceAfterUnchanged = (index: number) => (unchangedAfterMove ??= analyzeDirectMarkdownReferences(raw, sourceAfter).references)[index]
    function fail(ref: DirectMarkdownReference, reason: ReferenceMaintenanceFailureReason): never {
      throw new NoteReferenceMaintenanceError(sourcePath, ref.source.line, reason)
    }
    function add(ref: DirectMarkdownReference, replacement: string) {
      const range = ref.rewrite
      if (!range || raw.slice(range.startOffset, range.endOffset) !== range.expectedText) return fail(ref, 'unmapped-source')
      const existing = edits.get(range.startOffset)
      if (existing && (existing.endOffset !== range.endOffset || existing.replacement !== replacement)) return fail(ref, 'overlapping-source')
      if (!existing) edits.set(range.startOffset, { ...range, replacement, line: ref.source.line })
    }
    for (const [index, ref] of references.entries()) {
      if (ref.relation === 'navigation' && ref.kind !== 'anchor') {
        const before = resolveBefore(ref.target, sourcePath)
        const after = resolveAfter(ref.target, sourceAfter)
        if (!before.target) {
          if (after.target) fail(ref, 'would-bind-unresolved-target')
          continue
        }
        if (classifyDiaryPath(before.target) !== 'outside') continue
        const expected = mappedPath(before.target, moves)
        if (before.ambiguous) {
          if (expected !== before.target || after.target !== before.target || !after.ambiguous) fail(ref, 'ambiguous-target')
          continue
        }
        expectedTargets.set(index, expected)
        if (after.target !== expected || after.ambiguous || (ref.kind === 'wiki' && expected !== before.target)) {
          add(ref, documentSpelling(ref, sourceAfter, expected, resolveAfter, explicitWiki))
        }
      } else if (ref.relation === 'content') {
        const kind = resourceKind(ref)
        if (!kind || !isAllowedResourcePath(kind, ref.target) || classifyDiaryPath(ref.target) !== 'outside') continue
        let expected = mappedPath(ref.target, moves, true)
        const anchored = ref.authoredTarget.startsWith('@/') || ref.authoredTarget.startsWith('/api/markdown-resources?')
        const incoming = mappedPath(ref.target, inverse, true)
        if (expected === ref.target && incoming === ref.target
          && (anchored || path.posix.dirname(sourceAfter) === path.posix.dirname(sourcePath))) continue
        const present = await resourceExists(ref.target)
        if (!present) {
          // A previously missing resource must not silently bind to physical
          // bytes arriving at a new destination (a retained copy stays put).
          const unchanged = referenceAfterUnchanged(index)
          if (unchanged?.target) {
            const candidateBefore = mappedPath(unchanged.target, inverse, true)
            const prior = await resourceExists(candidateBefore)
            if (prior === true || (prior === 'retained' && candidateBefore === unchanged.target)) {
              fail(ref, 'would-bind-unresolved-target')
            }
          }
          continue
        }
        if (present === 'retained') expected = ref.target
        const unchanged = referenceAfterUnchanged(index)
        expectedTargets.set(index, expected)
        if (unchanged?.target !== expected) add(ref, resourceSpelling(ref, sourceAfter, expected))
      }
    }
    if (edits.size === 0) return raw
    let rewritten = raw
    let previous = raw.length
    for (const edit of [...edits.values()].sort((a, b) => b.startOffset - a.startOffset)) {
      if (edit.endOffset > previous) throw new NoteReferenceMaintenanceError(sourcePath, edit.line, 'overlapping-source')
      rewritten = rewritten.slice(0, edit.startOffset) + edit.replacement + rewritten.slice(edit.endOffset)
      previous = edit.startOffset
    }
    // Reparse the actual proposed bytes. A range covered by more than one
    // data structure (for example a shared definition) must satisfy them all.
    const resulting = analyzeDirectMarkdownReferences(rewritten, sourceAfter).references
    if (resulting.length !== references.length) {
      throw new NoteReferenceMaintenanceError(sourcePath, references[0]?.source.line ?? 1, 'semantic-change')
    }
    for (const [index, before] of references.entries()) {
      const after = resulting[index]!
      const expected = expectedTargets.get(index)
      if (after.kind !== before.kind || after.relation !== before.relation
        || (after.relation === 'navigation' && before.relation === 'navigation' && after.anchor !== before.anchor)) {
        fail(before, 'semantic-change')
      }
      if (expected !== undefined) {
        const resolved = after.relation === 'navigation' ? resolveAfter(after.target, sourceAfter) : null
        if ((resolved ? resolved.target : after.target) !== expected || resolved?.ambiguous) fail(before, 'semantic-change')
      } else if (after.authoredTarget !== before.authoredTarget) {
        fail(before, 'semantic-change')
      }
    }
    return rewritten
  }
}

export async function inspectNoteRelocation(
  root: string,
  db: Database,
  move: NoteRelocation,
  explicitWiki = false,
) {
  const paths = await listNoteRelocationPaths(root, db)
  const rewrite = createNoteRelocationReferencePlanner(move, paths, createRelocationResourceLookup(root, db), explicitWiki)
  const writes: Array<{ sourcePath: string; writePath: string; raw: string; updated: string; mtime: number }> = []
  const blocked: NoteReferenceMaintenanceError[] = []
  const skipped: string[] = []
  for (const source of paths) {
    const file = await resolveSafeRelativePath(root, source + '.md')
    const bytes = await fs.readFile(file)
    let raw: string
    try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { skipped.push(source); continue }
    try {
      const updated = await rewrite(raw, source)
      if (updated !== raw) writes.push({ sourcePath: source, writePath: relocatedPath(source, move), raw, updated, mtime: 0 })
    } catch (error) {
      if (!(error instanceof NoteReferenceMaintenanceError)) throw error
      blocked.push(error)
    }
  }
  return { writes, blocked, skipped }
}
