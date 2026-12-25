import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import YAML, { isAlias, isCollection, isPair } from 'yaml'
import { NOTE_IMPORT_LIMITS, isNoteImportNamespace, noteImportFilenameIssue, type NoteImportEntry, type NoteImportPreview, type NoteImportStrategy } from '../shared/noteImportProtocol.js'
import { MAX_DOCUMENT_TAGS, normalizeAndDedupeTags, validatePersistentTag } from '../shared/tagNormalization.js'
import { toLocalSlug } from '../shared/slug.js'
import { sha256Hex, sha256HexBuffer } from './atomicTextWrite.js'
import { validateDocumentMutation } from './documentMutationPolicy.js'
import { parseLegacyMetadataDate } from './noteFrontmatterParser.js'
import { captureDurableDirectoryIdentity } from './durableDirectoryIdentity.js'
import { isValidPathSyntax, resolveSafeRelativePathDetailed } from './paths.js'
import { rewriteImportedReferences } from './noteImportReferences.js'

export class NoteImportError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status = 422) {
    super(code)
    this.code = code
    this.status = status
  }
}

export interface NoteImportInput {
  name: string
  bytes: Uint8Array
}

export interface NoteImportMetadata {
  title: string
  summary: string
  tags: string[]
  createdAt?: number
  updatedAt?: number
}

export interface PlannedNoteImport {
  entry: NoteImportEntry
  raw: string
  metadata: NoteImportMetadata | null
}

export function assertNoteImportFolder(folder: string): void {
  if (!isValidPathSyntax(folder) || folder.length > 1024 || folder.split('/').some(part => part.length > 255)
    || !isNoteImportNamespace(folder)) {
    throw new NoteImportError('invalid-folder')
  }
}

function titleCandidate(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /\p{Cc}/u.test(value)) return
  return value.trim()
}

function firstHeading(content: string): string | undefined {
  let fence: string | undefined
  for (const line of content.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line)
    if (fence) {
      if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = undefined
    } else if (marker) {
      fence = marker[1]
    } else {
      const heading = /^ {0,3}#[ \t]+(.+)$/u.exec(line)?.[1]
      if (heading) return heading.replace(/[ \t]+#+[ \t]*$/u, '')
    }
  }
}

function importDate(value: unknown): number | undefined {
  const timestamp = parseLegacyMetadataDate(value)
  return timestamp !== undefined && timestamp >= 0 ? timestamp : undefined
}

function readMetadata(raw: string, stem: string, entry: NoteImportEntry): NoteImportMetadata | null {
  // gray-matter is still used by existing Note readers. Reject language
  // selectors at its opening delimiter before those readers can see the file.
  const text = raw.replace(/^\uFEFF/u, '')
  const opener = /^---(?!-)([^\n]*)/u.exec(text)?.[1]
  let fields: Record<string, unknown> = {}
  let content = text
  if (opener !== undefined) {
    if (opener.trim() && opener.trim() !== 'yaml') {
      entry.issue = 'unsupported-frontmatter'
      return null
    }
    const start = 3 + opener.length
    const closing = text.indexOf('\n---', start)
    const block = text.slice(start, closing === -1 ? undefined : closing)
    if (block.length > 32_768) {
      entry.issue = 'frontmatter-limit'
      return null
    }
    if (closing !== -1) content = text.slice(closing + 4)
    if (block.trim()) {
      let parsed
      try { parsed = YAML.parseDocument(block, { version: '1.1', stringKeys: true }) }
      catch {
        entry.issue = 'frontmatter-limit'
        return null
      }
      try {
        // Bound the tree before conversion. Aliases are excluded so legacy
        // readers cannot encounter cyclic or exponentially expanded data.
        const stack: Array<{ node: unknown; depth: number }> = [{ node: parsed.contents, depth: 0 }]
        let count = 0
        for (let current = stack.pop(); current; current = stack.pop()) {
          if (++count > 2048 || current.depth > 32 || isAlias(current.node)) {
            entry.issue = 'frontmatter-limit'
            return null
          }
          const next = current.depth + 1
          if (isCollection(current.node)) for (const node of current.node.items) stack.push({ node, depth: next })
          if (isPair(current.node)) stack.push({ node: current.node.key, depth: next }, { node: current.node.value, depth: next })
        }
        if (closing === -1 || parsed.errors.length || parsed.warnings.length) throw new Error('invalid metadata')
        const value: unknown = parsed.toJS({ maxAliasCount: 0 })
        if (value && typeof value === 'object' && !Array.isArray(value)) fields = value as Record<string, unknown>
        else if (value !== null) entry.warnings.push('metadata')
      } catch {
        entry.warnings.push('metadata')
      }
    }
  }
  const heading = firstHeading(content)
  const legacyTitle = titleCandidate(fields.title, 200)
  const title = legacyTitle ?? titleCandidate(heading, 200) ?? Array.from(stem.trim()).slice(0, 100).join('')
  const validSummary = typeof fields.summary === 'string' && fields.summary.length <= 2000
  const summary = validSummary ? fields.summary as string : ''
  const tagValues = Array.isArray(fields.tags) ? fields.tags.filter(tag => validatePersistentTag(tag).ok).slice(0, MAX_DOCUMENT_TAGS) : []
  const legacyCreated = fields.created ?? fields.date
  const createdAt = importDate(legacyCreated)
  const updatedAt = importDate(fields.updated)
  if ((fields.title !== undefined && !legacyTitle)
    || (fields.summary !== undefined && !validSummary)
    || (fields.tags !== undefined && (!Array.isArray(fields.tags) || fields.tags.length !== tagValues.length))
    || (legacyCreated !== undefined && createdAt === undefined)
    || (fields.updated !== undefined && updatedAt === undefined)) {
    if (!entry.warnings.includes('metadata')) entry.warnings.push('metadata')
  }
  return { title: title || 'Untitled', summary, tags: normalizeAndDedupeTags(tagValues).map(tag => tag.displayName), createdAt, updatedAt }
}

export function validateNoteImportInput(input: NoteImportInput): PlannedNoteImport {
  const { name, bytes } = input
  const entry: NoteImportEntry = {
    name, size: bytes.byteLength, hash: sha256HexBuffer(bytes), normalizedName: null, path: null,
    title: null, conflict: false, warnings: [],
  }
  entry.issue = noteImportFilenameIssue(name) ?? (entry.size > NOTE_IMPORT_LIMITS.fileBytes ? 'too-large' : undefined)
  if (entry.issue) return { entry, raw: '', metadata: null }
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(raw)) throw new Error('invalid control character')
  } catch {
    entry.issue = 'invalid-text'
    return { entry, raw: '', metadata: null }
  }
  const stem = name.slice(0, -3)
  const slug = toLocalSlug(stem).slice(0, 220).replace(/-+$/u, '') || 'note-' + sha256Hex(stem).slice(0, 12)
  // Device names are reserved on Windows even with an .md extension.
  entry.normalizedName = (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(slug) ? 'note-' + slug : slug) + '.md'
  const metadata = readMetadata(raw, stem, entry)
  entry.title = metadata?.title ?? null
  return { entry, raw, metadata }
}

export async function inspectNoteImportFolder(root: string, folder: string) {
  assertNoteImportFolder(folder)
  try {
    const resolution = await resolveSafeRelativePathDetailed(root, folder)
    const generation = await captureDurableDirectoryIdentity(resolution.absolute)
    return { resolution, generation }
  } catch {
    throw new NoteImportError('invalid-folder', 409)
  }
}

export async function planNoteImport(
  root: string,
  db: Database,
  folder: string,
  strategy: NoteImportStrategy,
  input: readonly NoteImportInput[],
  signal?: AbortSignal,
) {
  if (!input.length || input.length > NOTE_IMPORT_LIMITS.files
    || input.reduce((total, file) => total + file.bytes.byteLength, 0) > NOTE_IMPORT_LIMITS.totalBytes) {
    throw new NoteImportError('resource-limit', 413)
  }
  const drafts = input.map(validateNoteImportInput)
  const parent = await inspectNoteImportFolder(root, folder)
  const names = await fs.readdir(parent.resolution.absolute)
  const reserved = new Set(names.map(name => name.toLowerCase()))
  const metadataPaths = db.prepare(`
    SELECT path FROM documents WHERE path LIKE ?
    UNION SELECT path FROM metadata_migrations WHERE path LIKE ?
  `).all(folder + '/%', folder + '/%') as Array<{ path: string }>
  for (const { path: existing } of metadataPaths) {
    if (path.posix.dirname(existing) === folder) reserved.add(path.posix.basename(existing).toLowerCase() + '.md')
  }
  const before = new Set(reserved)
  const occupied = (name: string) => reserved.has(name) || reserved.has(name.slice(0, -3))
  // Reserve original base names first so a generated suffix cannot steal a
  // later file's uncontested name.
  for (const { entry } of drafts) if (!entry.issue && entry.normalizedName) reserved.add(entry.normalizedName)
  const seen = new Set<string>()
  const watched = new Set<string>()
  for (const { entry } of drafts) {
    const name = entry.normalizedName
    if (!name || entry.issue) continue
    watched.add(name)
    watched.add(name.slice(0, -3))
    entry.conflict = before.has(name) || before.has(name.slice(0, -3)) || seen.has(name)
    seen.add(name)
    if (entry.conflict && strategy === 'skip') continue
    let next = name
    if (entry.conflict) {
      for (let suffix = 1; ; suffix++) {
        next = name.slice(0, -3) + '-' + suffix + '.md'
        watched.add(next)
        watched.add(next.slice(0, -3))
        if (!occupied(next)) break
      }
    }
    reserved.add(next)
    entry.path = folder + '/' + next.slice(0, -3)
    validateDocumentMutation({ operation: 'create', destinationPath: entry.path })
  }
  signal?.throwIfAborted()
  rewriteImportedReferences(drafts)
  if (drafts.reduce((total, item) => total + (item.entry.path ? Buffer.byteLength(item.raw) : 0), 0) > NOTE_IMPORT_LIMITS.totalBytes) {
    throw new NoteImportError('resource-limit', 413)
  }
  const createCount = drafts.filter(({ entry }) => entry.path !== null).length
  const preview: Omit<NoteImportPreview, 'token'> = {
    folder, strategy, entries: drafts.map(({ entry }) => entry), createCount,
    skipCount: drafts.filter(({ entry }) => !entry.issue && entry.path === null).length,
  }
  // Include identities for related incumbent paths, without reading their
  // bodies or invalidating a plan on unrelated directory activity.
  const occupiedPaths = []
  for (const name of names.filter(name => watched.has(name.toLowerCase())).sort()) {
    const stat = await fs.lstat(path.join(parent.resolution.absolute, name), { bigint: true })
    occupiedPaths.push([name, String(stat.dev), String(stat.ino), String(stat.mtimeNs), String(stat.ctimeNs), String(stat.size)])
  }
  const revision = sha256Hex(JSON.stringify([
    preview, parent.generation, parent.resolution.identities,
    occupiedPaths, [...watched].sort().filter(name => before.has(name)),
    drafts.map(item => [sha256Hex(item.raw), item.metadata]),
  ]))
  return { preview, drafts, parent, revision }
}
