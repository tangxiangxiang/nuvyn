import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { classifyDiaryPath } from '../shared/diaryProtocol.js'
import { scopeRootsFor } from '../shared/scopeProtocol.js'
import { createWikiTargetResolver } from '../shared/linkResolve.js'
import type {
  IntegrityCategory, IntegrityIssue, IntegrityReason, IntegrityReport, ReferenceLocation,
} from '../shared/knowledgeIntegrity.js'
import { analyzeMarkdownDependencies, type MarkdownDependencyAnalysis } from '../shared/markdown/markdownDependencies.js'
import { parseBoardReference } from '../shared/markdown/boardReferences.js'
import { parseDoc } from '../shared/markdown/frontmatter.js'
import { isAllowedResourcePath, type MarkdownResourceResolver } from '../shared/markdown/markdownResources.js'
import { AttachmentTrash } from './attachments/trash.js'
import { createAssetRepository } from './assets/repository.js'
import { AssetStorage } from './assets/storage.js'
import { BOARD_REFERENCE_OWNER_TYPE, BOARD_SCENE_REFERENCE_PURPOSE } from './board/types.js'
import { assertSupportedBoardSceneContract } from './board/validation.js'
import { noteBatchPathAllowed } from './noteBatchPlan.js'
import { isPendingNoteImportPath, pendingNoteImportFence } from './noteImportJournalRead.js'
import { MarkdownResourceError, readMarkdownResource, validateCanonicalResourcePath } from './markdownResources.js'
import { naturalPathCompare } from './tree.js'
import {
  isValidPathSyntax, isValidSegment, readSafeRelativeFile, resolveSafeRelativePath, resolveSafeRelativePathDetailed,
  verifySafePathResolution,
} from './paths.js'

const MAX_DOCUMENTS = 20_000
const MAX_NOTE_BYTES = 2 * 1024 * 1024
const MAX_REFERENCE_BYTES = 24 * 1024 * 1024
const MAX_REFERENCE_LENGTH = 8_192
const MAX_ISSUES = 10_000
const MAX_REPORT_BYTES = 8 * 1024 * 1024
const TEXT_CACHE_BYTES = 8 * 1024 * 1024
const MAX_TARGETS = 24_000
const MAX_DIRECTORY_DEPTH = 64
const MAX_BOARD_ASSET_BYTES = 32 * 1024 * 1024

type SourceData = { title: string; documentId?: string; savedHash?: string }
type Finding = { category: IntegrityCategory; reason: IntegrityReason; chain?: string[] }
type BoardPreviewState = 'available' | 'trashed' | 'missing' | 'unavailable' | 'unverifiable'

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function isIntegrityNotePath(value: string): boolean {
  return noteBatchPathAllowed(value) && !protectedPath(value)
}

function protectedPath(resource: string): boolean {
  const value = resource.replace(/\.md$/iu, '')
  return classifyDiaryPath(value) !== 'outside' || scopeRootsFor('ledger').some(root => value === root || value.startsWith(root + '/'))
}

function fingerprint(stat: Awaited<ReturnType<typeof fs.lstat>>): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
}

async function resourceFingerprint(root: string, relative: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  try {
    const absolute = await resolveSafeRelativePath(root, relative, { signal })
    return fingerprint(await fs.lstat(absolute))
  } catch (error) {
    signal.throwIfAborted()
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unavailable'
  }
}

async function inventory(root: string, db: Database, signal: AbortSignal) {
  const documents = new Map<string, string>()
  let incomplete = false
  let capped = false

  const fenced = pendingNoteImportFence(db)
  async function visit(relative: string, depth: number): Promise<void> {
    signal.throwIfAborted()
    if (depth > MAX_DIRECTORY_DEPTH) { incomplete = true; return }
    try {
      const directory = relative ? await resolveSafeRelativePathDetailed(root, relative, { signal }) : null
      const absolute = directory?.absolute ?? root
      const before = await fs.lstat(absolute)
      if (!before.isDirectory() || before.isSymbolicLink()) { incomplete = true; return }
      const entries = await fs.opendir(absolute)
      for await (const entry of entries) {
        signal.throwIfAborted()
        const logical = relative ? relative + '/' + entry.name : entry.name
        if (fenced(logical)) { incomplete = true; continue }
        if (entry.isDirectory() && isValidSegment(entry.name) && !protectedPath(logical)) {
          await visit(logical, depth + 1)
        } else if (entry.name.endsWith('.md') && isIntegrityNotePath(logical.slice(0, -3))) {
          if (documents.size === MAX_DOCUMENTS) { capped = true; incomplete = true; break }
          documents.set(logical.slice(0, -3), await resourceFingerprint(root, logical, signal))
        }
        if (capped) break
      }
      if (fingerprint(await fs.lstat(absolute)) !== fingerprint(before)) incomplete = true
      // Physical directory identities are checked again after the walk, including the root.
      if (directory) await verifySafePathResolution({
        ...directory, identities: directory.identities.map(identity => ({ ...identity, isFinal: false })),
      })
    } catch {
      signal.throwIfAborted()
      if (!relative) throw new Error('Vault inventory unavailable')
      incomplete = true
    }
  }
  await visit('', 0)
  return { documents, incomplete }
}

function readSources(db: Database) {
  const metadata = db.prepare('SELECT id, path, title, updated_at FROM documents WHERE path = ?')
  return (path: string) => metadata.get(path) as { id: string; path: string; title: string; updated_at: number } | undefined
}

function resourceFinding(issue: MarkdownDependencyAnalysis['resourceIssues'][number], rootPath: string): Finding {
  const category = issue.kind
  switch (issue.code) {
    case 'include-cycle': {
      const chain = [rootPath + '.md', ...issue.includeChain, issue.resourcePath!]
      return { category, reason: 'include-cycle', chain: chain.slice(chain.indexOf(issue.resourcePath!)) }
    }
    case 'resource-size-limit':
    case 'expanded-size-limit':
    case 'include-depth-limit':
    case 'scan-resource-limit': return { category, reason: 'resource-limit' }
    case 'invalid-directive': return { category, reason: 'invalid-directive' }
    case 'resource-invalid-path':
    case 'resource-path-rejected':
    case 'resource-unsupported-type': return { category, reason: 'invalid-resource-path' }
    case 'resource-selection-rejected': return { category, reason: 'invalid-selection' }
    case 'resource-unavailable': return { category, reason: 'missing-resource' }
    case 'protected-target': return { category, reason: 'protected-target' }
    default: return { category, reason: 'unverifiable' }
  }
}

function isUnverified(reason: IntegrityReason): boolean {
  return reason === 'unverifiable' || reason === 'resource-limit'
}

export async function scanKnowledgeIntegrity(options: {
  root: string
  dataDirectory?: string
  db: Database
  signal: AbortSignal
  progress?: (processed: number, total: number, phase: 'analyzing' | 'verifying') => void | Promise<void>
  now?: () => number
}): Promise<IntegrityReport> {
  const { root, db, signal } = options
  const initial = await inventory(root, db, signal)
  const paths = [...initial.documents.keys()].sort((a, b) => naturalPathCompare(a, b) || compare(a, b))
  const total = paths.length
  const resolveWiki = createWikiTargetResolver(paths)
  const metadataFor = readSources(db)
  const metadataAtStart = new Map(paths.map(path => [path, metadataFor(path)]))
  const sourceInfo = new Map<string, SourceData>()
  const analyses = new Map<string, MarkdownDependencyAnalysis>()
  const issues = new Map<string, IntegrityIssue>()
  const incomplete = new Set<string>()
  const affected = new Set<string>()
  const assets = new Map<string, Finding | null>()
  const boards = new Map<string, BoardPreviewState>()
  const boardRevisions = new Map<string, string>()
  const resourceFingerprints = new Map<string, string>()
  const retainedTrashImages = new Map<string, string>()
  const trash = new AttachmentTrash(db, root)
  const trashFingerprint = () => JSON.stringify(db.prepare(
    "SELECT id, state, sha256 FROM attachment_trash WHERE state != 'restored' ORDER BY id LIMIT ?",
  ).all(MAX_TARGETS + 1))
  let trashAtStart: string | undefined
  let changed = false
  let overBudget = false
  let referenceBytes = 0
  let reportBytes = 0

  const textCache = new Map<string, { content: string; bytes: number } | MarkdownResourceError>()
  let cachedBytes = 0
  async function observeFile(relative: string) {
    if (resourceFingerprints.has(relative)) return
    if (resourceFingerprints.size >= MAX_TARGETS) throw new MarkdownResourceError('scan-resource-limit')
    resourceFingerprints.set(relative, await resourceFingerprint(root, relative, signal))
  }
  const resourceResolver: MarkdownResourceResolver = {
    async read({ kind, path: relative }) {
      signal.throwIfAborted()
      if (protectedPath(relative) || isPendingNoteImportPath(db, relative)) throw new MarkdownResourceError('protected-target')
      const key = kind + ':' + relative
      const cached = textCache.get(key)
      if (cached instanceof MarkdownResourceError) throw cached
      if (cached) return { kind, path: relative, content: cached.content }
      await observeFile(relative)
      try {
        const value = await readMarkdownResource(kind, relative, signal, root)
        if (typeof value.content !== 'string') throw new MarkdownResourceError('resource-not-text')
        const bytes = Buffer.byteLength(value.content)
        while (cachedBytes + bytes > TEXT_CACHE_BYTES) {
          const [oldKey, old] = textCache.entries().next().value!
          textCache.delete(oldKey)
          if (!(old instanceof MarkdownResourceError)) cachedBytes -= old.bytes
        }
        textCache.set(key, { content: value.content, bytes })
        cachedBytes += bytes
        return { kind, path: relative, content: value.content }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof MarkdownResourceError) textCache.set(key, error)
        throw error
      }
    },
  }

  function record(rootNote: string, source: ReferenceLocation, finding: Finding): void {
    if (source.line < 1) return
    const { reason } = finding
    // A failed dependency limits both the saved source and the Reader surface
    // that included it. Advice remains visible without counting as damage.
    const limited = isUnverified(reason) || reason === 'protected-target'
    const advisory = reason === 'ambiguous-document' || reason === 'uncreated-wiki' || reason === 'board-in-trash'
    for (const note of [rootNote, source.path]) {
      if (limited) incomplete.add(note)
      else if (!advisory) affected.add(note)
    }
    const id = createHash('sha256').update(JSON.stringify([
      source.path, source.line, source.column, source.raw, finding.reason,
    ])).digest('hex')
    if (issues.has(id)) return
    if (issues.size >= MAX_ISSUES || source.raw.length > MAX_REFERENCE_LENGTH) {
      overBudget = true
      return
    }
    const { category, chain } = finding
    const info = sourceInfo.get(source.path)
    const issue: IntegrityIssue = {
      id, category, reason,
      severity: reason === 'protected-target' || reason === 'board-in-trash' ? 'info'
        : advisory || limited ? 'warning' : 'error',
      source: {
        ...source, ...info, title: info?.title ?? source.path.split('/').at(-1)!,
        navigable: isIntegrityNotePath(source.path),
      },
      ...(chain ? { dependencyChain: chain } : {}),
    }
    const bytes = Buffer.byteLength(JSON.stringify(issue))
    if (reportBytes + bytes > MAX_REPORT_BYTES) { overBudget = true; return }
    reportBytes += bytes
    issues.set(id, issue)
  }

  // Legacy archives are checked in their original schema before any upgrade.
  const hasBoardTrash = db.prepare("SELECT 1 FROM pragma_table_info('boards') WHERE name = 'deleted_at'").get()
  const boardStatement = db.prepare(`
    SELECT b.updated_at, s.engine, s.scene_version, s.revision,
           ${hasBoardTrash ? 'b.deleted_at' : 'NULL'} AS deleted_at
      FROM boards b LEFT JOIN board_scenes s ON s.board_id = b.id
      WHERE b.id = ?
  `)
  const assetRepository = createAssetRepository(db)
  const assetStorage = new AssetStorage(options.dataDirectory ? path.join(options.dataDirectory, 'assets') : undefined)
  const verifiedBoardAssets = new Map<string, boolean>()
  const boardAssetFingerprints = new Map<string, string>()
  const boardHeader = (id: string) => boardStatement.get(id) as {
    engine: unknown; scene_version: unknown; revision: number | null; updated_at: number; deleted_at: number | null
  } | undefined
  async function checkBoard(id: string): Promise<BoardPreviewState> {
    const cached = boards.get(id)
    if (cached) return cached
    if (boards.size >= MAX_TARGETS) return 'unverifiable'
    const header = boardHeader(id)
    boardRevisions.set(id, JSON.stringify(header ?? null))
    let state: BoardPreviewState = 'missing'
    if (header) {
      state = header.deleted_at === null ? 'available' : 'trashed'
      try {
        assertSupportedBoardSceneContract(header.engine, header.scene_version)
        const refs = assetRepository.listReferenceIds({
          ownerType: BOARD_REFERENCE_OWNER_TYPE, ownerId: id, purpose: BOARD_SCENE_REFERENCE_PURPOSE,
        })
        for (const asset of refs) {
          signal.throwIfAborted()
          let valid = verifiedBoardAssets.get(asset)
          if (valid === undefined) {
            if (verifiedBoardAssets.size >= MAX_TARGETS) { state = 'unverifiable'; break }
            try {
              const metadata = assetRepository.findAsset(asset)
              assetStorage.pathForAssetId(asset)
              boardAssetFingerprints.set(asset, await resourceFingerprint(assetStorage.directory, asset, signal))
              if (metadata?.storageKey !== asset) { state = 'unavailable'; break }
              if (metadata.byteSize > MAX_BOARD_ASSET_BYTES) { state = 'unverifiable'; break }
              const data = await readSafeRelativeFile(assetStorage.directory, asset, undefined, {
                maxBytes: metadata.byteSize, signal,
              })
              valid = Buffer.isBuffer(data) && data.byteLength === metadata.byteSize
                && createHash('sha256').update(data).digest('hex') === metadata.sha256
            } catch {
              signal.throwIfAborted()
              valid = false
            }
            verifiedBoardAssets.set(asset, valid)
          }
          if (!valid) { state = 'unavailable'; break }
        }
      } catch {
        signal.throwIfAborted()
        state = 'unavailable'
      }
    }
    boards.set(id, state)
    return state
  }

  async function checkAsset(target: string): Promise<Finding | null> {
    const category = 'asset'
    if (assets.has(target)) return assets.get(target)!
    if (assets.size >= MAX_TARGETS) return { category, reason: 'resource-limit' }
    let finding: Finding | null = null
    try {
      const relative = validateCanonicalResourcePath(target)
      if (protectedPath(relative) || isPendingNoteImportPath(db, relative)) return { category, reason: 'protected-target' }
      if (!isAllowedResourcePath('image', relative)) return { category, reason: 'invalid-asset' }
      await observeFile(relative)
      trashAtStart ??= trashFingerprint()
      await readMarkdownResource('image', relative, signal, root, async path => {
        const value = await trash.read(path)
        if (value) retainedTrashImages.set(path, createHash('sha256').update(value).digest('hex'))
        return value
      })
    } catch (error) {
      signal.throwIfAborted()
      const code = error instanceof MarkdownResourceError ? error.code : ''
      const reason = code === 'resource-unavailable' ? 'missing-asset'
        : code.endsWith('size-limit') || code === 'scan-resource-limit' ? 'resource-limit'
          : ['resource-invalid-path', 'resource-invalid-svg', 'resource-unsupported-type'].includes(code)
            ? 'invalid-asset' : 'unverifiable'
      finding = { category, reason }
    }
    assets.set(target, finding)
    return finding
  }

  const progress = options.progress
  await progress?.(0, total, 'analyzing')
  for (let index = 0; index < paths.length; index += 1) {
    signal.throwIfAborted()
    const source = paths[index]!
    try {
      if (isPendingNoteImportPath(db, source)) throw new Error('Note unavailable')
      const data = await readSafeRelativeFile(root, source + '.md', undefined, { maxBytes: MAX_NOTE_BYTES, signal })
      if (!Buffer.isBuffer(data)) throw new Error('Note unavailable')
      if (await resourceFingerprint(root, source + '.md', signal) !== initial.documents.get(source)) changed = true
      const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
      const metadata = metadataAtStart.get(source)
      const fallbackTitle = parseDoc(raw).frontmatter.title
      sourceInfo.set(source, {
        title: (metadata?.title || (typeof fallbackTitle === 'string' ? fallbackTitle : '') || source.split('/').at(-1)!).slice(0, 256),
        documentId: metadata?.id,
        savedHash: createHash('sha256').update(raw.replace(/\r\n?/gu, '\n')).digest('hex'),
      })
      const analysis = await analyzeMarkdownDependencies(raw, source, resourceResolver, signal)
      const size = Buffer.byteLength(JSON.stringify([
        analysis.dependencies, analysis.resourceIssues, [...analysis.headingIds],
      ]))
      referenceBytes += size
      if (referenceBytes > MAX_REFERENCE_BYTES) {
        overBudget = true
        break
      }
      analyses.set(source, analysis)
      if (analysis.unmapped) incomplete.add(source)
    } catch {
      signal.throwIfAborted()
      incomplete.add(source)
    }
    if (index % 16 === 15 || index + 1 === total) await progress?.(index + 1, total, 'analyzing')
  }

  await progress?.(0, analyses.size, 'verifying')
  let verified = 0
  for (const [source, analysis] of analyses) {
    signal.throwIfAborted()
    for (const issue of analysis.resourceIssues) {
      if (!issue.sourcePath) continue
      record(source, { path: issue.sourcePath.slice(0, -3), line: issue.line, raw: issue.raw }, resourceFinding(issue, source))
    }
    for (const dependency of analysis.dependencies) {
      signal.throwIfAborted()
      const { source: location, target } = dependency
      if (dependency.relation === 'navigation') {
        const addressed = target.replace(/^@\//u, '').replace(/\.md$/iu, '')
        const match = dependency.kind === 'anchor' ? { target, ambiguous: false } : resolveWiki(target, location.path)
        const targetPath = match.target
        if (!targetPath) {
          // A locked Diary is out of scope even when it has no plaintext file.
          const relative = target.startsWith('.') ? path.posix.join(path.posix.dirname(location.path), target) : addressed
          const isProtected = protectedPath(relative)
          record(source, location, isProtected
            ? { category: 'verification', reason: 'protected-target' }
            : initial.incomplete
              ? { category: 'document', reason: 'unverifiable' }
              : { category: 'document', reason: dependency.kind === 'wiki' && !dependency.anchor && isValidPathSyntax(relative)
                ? 'uncreated-wiki' : 'missing-document' })
          continue
        }
        if (match.ambiguous) record(source, location, { category: 'ambiguity', reason: 'ambiguous-document' })
        if (!dependency.anchor) continue
        const targetAnalysis = analyses.get(targetPath)
        let anchor = dependency.anchor
        try { anchor = decodeURIComponent(anchor) } catch {
          record(source, location, { category: 'anchor', reason: 'unverifiable' })
          continue
        }
        if (targetAnalysis?.headingIds.has(anchor)) continue
        const uncertain = !targetAnalysis || targetAnalysis.rawHtmlAnchors || targetAnalysis.resourceIssues.some(issue => issue.kind === 'include')
          || (dependency.kind === 'anchor' && /^fn(?:ref)?\d+$/u.test(anchor))
        record(source, location, { category: 'anchor', reason: uncertain ? 'unverifiable' : 'missing-anchor' })
      } else {
        let finding: Finding | null = null
        if (dependency.kind === 'image' || dependency.kind === 'attachment') {
          finding = await checkAsset(target)
        } else if (dependency.kind === 'board') {
          const id = parseBoardReference(target)
          const state = id ? await checkBoard(id) : null
          const reason = state === 'missing' ? 'missing-board' : state === 'unavailable' ? 'board-preview-unavailable'
            : state === 'trashed' ? 'board-in-trash' : state === 'unverifiable' ? 'unverifiable' : id ? null : 'invalid-board'
          if (reason) finding = { category: 'board', reason }
        }
        if (finding) record(source, location, finding)
      }
    }
    verified += 1
    if (verified % 16 === 0 || verified === analyses.size) await progress?.(verified, analyses.size, 'verifying')
  }

  // Do not report an authoritative result across conflicting file generations.
  const final = await inventory(root, db, signal)
  changed ||= final.documents.size !== total || paths.some(path =>
    initial.documents.get(path) !== final.documents.get(path)
    || JSON.stringify(metadataAtStart.get(path)) !== JSON.stringify(metadataFor(path)))
  for (const [relative, before] of resourceFingerprints) {
    if (await resourceFingerprint(root, relative, signal) !== before) changed = true
  }
  for (const [asset, before] of boardAssetFingerprints) {
    if (await resourceFingerprint(assetStorage.directory, asset, signal) !== before) changed = true
  }
  for (const [relative, before] of retainedTrashImages) {
    signal.throwIfAborted()
    try {
      const value = await trash.read(relative)
      if (!value || createHash('sha256').update(value).digest('hex') !== before) changed = true
    } catch { changed = true }
  }
  changed ||= [...boardRevisions].some(([id, before]) => JSON.stringify(boardHeader(id) ?? null) !== before)
  changed ||= trashAtStart !== undefined && trashAtStart !== trashFingerprint()
  const checked = paths.filter(path => analyses.has(path) && !incomplete.has(path)).length
  const clean = paths.filter(path => analyses.has(path) && !incomplete.has(path) && !affected.has(path)).length
  const withIssues = paths.filter(path => affected.has(path)).length
  const incompleteCount = paths.filter(path => !analyses.has(path) || incomplete.has(path)).length
  return {
    state: changed ? 'stale' : initial.incomplete || final.incomplete || overBudget || incompleteCount > 0 ? 'partial' : 'completed',
    checkedAt: (options.now ?? Date.now)(),
    total, checked, clean, affected: withIssues, incomplete: incompleteCount,
    issues: [...issues.values()].sort((a, b) => compare(a.source.path, b.source.path)
      || a.source.line - b.source.line || (a.source.column ?? 0) - (b.source.column ?? 0) || compare(a.reason, b.reason)),
  }
}
