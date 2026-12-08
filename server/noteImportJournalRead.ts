import type { Database } from 'better-sqlite3'
import path from 'node:path'
import { imageMimeTypeForPath } from '../shared/markdown/markdownResources.js'
import { assertBundlePath } from '../shared/markdownBundlePaths.js'
import { NOTE_BUNDLE_LIMITS } from '../shared/noteBundleLimits.js'
import { NOTE_IMPORT_LIMITS, isNoteImportNamespace } from '../shared/noteImportProtocol.js'
import { managedNoteImage } from './attachments/managedNoteImage.js'
import { isDurableDirectoryIdentity, type DurableDirectoryIdentity } from './durableDirectoryIdentity.js'
import { assertNoteImportFolder } from './noteImportPlan.js'
import { isValidPathSyntax, type SafePathResolution } from './paths.js'
import { NUVYN_NOTE_IMPORT_STAGE_PREFIX } from './technicalNamespace.js'

// The persisted journal is the sole authority. This module reads and
// interprets it; only the import coordinator writes or clears the row.
type ImportPhase = 'planned' | 'staging' | 'prepared' | 'published'
export type NoteImportJournalFile = {
  path: string
  hash: string
  size: number
  phase?: ImportPhase
  generation?: DurableDirectoryIdentity
}
export type NoteImportJournal = {
  version: 1 | 2
  id: string
  folder: string
  directory: DurableDirectoryIdentity
  ancestors: SafePathResolution['identities']
  files: NoteImportJournalFile[]
}

type Kind = 'document' | 'snippet' | 'image' | 'project-image'
type Phase = 'planned' | 'staging' | 'prepared' | 'published'
export type BundleJournalFile = {
  path: string; kind: Kind; size: number; hash: string; phase: Phase; generation?: DurableDirectoryIdentity
}
type Parent = {
  path: string; owned: boolean; generation: DurableDirectoryIdentity | null
  /** Absent on legacy v3 records and on a directory not yet attempted. */
  creation?: 'creating' | 'owned' | 'ready'
}
export type BundleJournal = {
  version: 3; id: string; folder: string; vaultRoot: DurableDirectoryIdentity; ancestors: SafePathResolution['identities']; directories: Parent[]; files: BundleJournalFile[]
}

export function bundleStageName(record: BundleJournal, index: number): string {
  return NUVYN_NOTE_IMPORT_STAGE_PREFIX + record.id + '-' + index
}

export function isBundleJournalScope(pathname: string, folder: string): boolean {
  return pathname === folder || pathname.startsWith(folder + '/')
}

export function validateBundleJournal(record: BundleJournal): BundleJournal {
  const validDirectory = (name: string) => isValidPathSyntax(name)
    && (isBundleJournalScope(name, record.folder) || name === 'attachments' || name === 'attachments/images')
  if (typeof record.id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(record.id)
    || typeof record.folder !== 'string' || !isValidPathSyntax(record.folder) || !isNoteImportNamespace(record.folder)
    || !isDurableDirectoryIdentity(record.vaultRoot) || !Array.isArray(record.ancestors) || !Array.isArray(record.files) || record.files.length > NOTE_BUNDLE_LIMITS.resources
    || !Array.isArray(record.directories) || record.directories.length > NOTE_BUNDLE_LIMITS.entries) throw Error('Invalid Bundle recovery journal')
  const directories = new Map<string, Parent>()
  for (const dir of record.directories) {
    if (!dir || typeof dir.path !== 'string' || !validDirectory(dir.path)
      || typeof dir.owned !== 'boolean' || (!dir.owned && dir.generation === null)
      || (dir.generation !== null && !isDurableDirectoryIdentity(dir.generation))
      || (dir.creation !== undefined && (!dir.owned
        || !['creating', 'owned', 'ready'].includes(dir.creation)
        || ((dir.creation === 'creating') !== (dir.generation === null))))
      || directories.has(dir.path)) throw Error('Invalid Bundle recovery directory')
    const parent = directories.get(path.posix.dirname(dir.path))
    if (dir.path !== record.folder && dir.path !== 'attachments' && (!parent || ((!parent.generation || parent.creation === 'owned') && (dir.generation || dir.creation)))) {
      throw Error('Invalid Bundle recovery ancestry')
    }
    directories.set(dir.path, dir)
  }
  const selected = directories.get(record.folder)
  if (!selected?.generation || selected.owned) throw Error('Invalid Bundle recovery target')
  let sum = 0
  const used = new Set<string>()
  for (const file of record.files) {
    if (!file || typeof file.path !== 'string') throw Error('Invalid Bundle recovery file')
    assertBundlePath(file.path)
    const logical = file.path.replace(/\.md$/u, '')
    const parent = directories.get(path.posix.dirname(file.path))
    if (!parent || (file.kind === 'document' ? !isValidPathSyntax(logical) || !file.path.endsWith('.md') || !isBundleJournalScope(file.path, record.folder)
      : file.kind === 'snippet' ? !isBundleJournalScope(file.path, record.folder) || !/\.[a-z\d]+$/iu.test(file.path)
        : file.kind === 'image' ? !managedNoteImage(file.path)
          : file.kind === 'project-image' ? !isBundleJournalScope(file.path, record.folder) || !imageMimeTypeForPath(file.path) : true)
      || !/^[a-f\d]{64}$/u.test(file.hash) || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > NOTE_BUNDLE_LIMITS.entryBytes
      || !['planned', 'staging', 'prepared', 'published'].includes(file.phase)
      || (file.phase === 'planned' ? file.generation !== undefined : !parent.generation || parent.creation === 'owned' || !isDurableDirectoryIdentity(file.generation))
      || used.has(file.path.toLowerCase())) throw Error('Invalid Bundle recovery file')
    used.add(file.path.toLowerCase())
    sum += file.size
  }
  if (sum > NOTE_BUNDLE_LIMITS.expandedBytes) throw Error('Invalid Bundle recovery budget')
  return record
}

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u
const hash = /^[\da-f]{64}$/u

export function noteImportStageName(record: NoteImportJournal, index: number): string {
  return NUVYN_NOTE_IMPORT_STAGE_PREFIX + record.id + '-' + index
}

export function readNoteImportJournal(db: Database): NoteImportJournal | BundleJournal | null {
  const row = db.prepare('SELECT manifest FROM note_import_journal WHERE id = 1').get() as { manifest: string } | undefined
  if (!row) return null
  const parsed = JSON.parse(row.manifest) as NoteImportJournal | BundleJournal | null
  if (parsed?.version === 3) return validateBundleJournal(parsed)
  const record = parsed
  if (!record || (record.version !== 1 && record.version !== 2)
    || typeof record.id !== 'string' || !uuid.test(record.id) || typeof record.folder !== 'string'
    || !isDurableDirectoryIdentity(record.directory)
    || !Array.isArray(record.ancestors) || !Array.isArray(record.files)
    || record.files.length > NOTE_IMPORT_LIMITS.files
    || record.files.some(file => !file || typeof file.path !== 'string' || !isValidPathSyntax(file.path) || path.posix.dirname(file.path) !== record.folder
      || typeof file.hash !== 'string' || !hash.test(file.hash) || !Number.isSafeInteger(file.size) || file.size < 0
      || file.size > NOTE_IMPORT_LIMITS.fileBytes
      || (file.generation !== undefined && !isDurableDirectoryIdentity(file.generation))
      || (record.version === 1
        ? file.phase !== undefined
        : file.phase === 'planned'
          ? file.generation !== undefined
          : !file.generation || (file.phase !== 'staging' && file.phase !== 'prepared' && file.phase !== 'published')))
    || new Set(record.files.map(file => file.path.toLowerCase())).size !== record.files.length) {
    throw new Error('Invalid Note import recovery record')
  }
  assertNoteImportFolder(record.folder)
  return record
}

export function pendingNoteImportPaths(db: Database): ReadonlySet<string> {
  const record = readNoteImportJournal(db)
  return new Set(record?.version === 3
    ? record.files.filter(file => file.kind === 'document').map(file => file.path.slice(0, -3))
    : record?.files.map(file => file.path))
}

export function hasPendingNoteImport(db: Database): boolean {
  return db.prepare('SELECT 1 FROM note_import_journal WHERE id = 1').get() !== undefined
}

const fenceKey = (value: string) => value.normalize('NFC').toLowerCase()
const containsPath = (parent: string, child: string) => parent === child || parent === '' || child.startsWith(parent + '/')

/** Snapshot a journal's write reservations. Existing parents are not owned
 * subtrees; only changes that enclose an owned or planned entry conflict. */
export function pendingNoteImportFence(db: Database): (target: string, subtree?: boolean) => boolean {
  try {
    const record = readNoteImportJournal(db)
    if (!record) return () => false
    if (record.version === 3) {
      const folders = record.directories.filter(dir => dir.owned).map(dir => fenceKey(dir.path))
      const files = record.files.flatMap((file, i) => [
        file.path,
        ...(file.kind === 'document' ? [file.path.slice(0, -3)] : []),
        path.posix.join(path.posix.dirname(file.path), bundleStageName(record, i)),
      ]).map(fenceKey)
      return (target, subtree = false) => {
        const key = fenceKey(target)
        return folders.some(dir => containsPath(dir, key) || (subtree && containsPath(key, dir)))
          || files.some(file => key === file || (subtree && containsPath(key, file)))
      }
    }
    const folder = fenceKey(record.folder)
    const files = new Set(record.files.flatMap((file, i) => [
      file.path, file.path + '.md', path.posix.join(record.folder, noteImportStageName(record, i)),
    ]).map(fenceKey))
    return (target, subtree = false) => {
      const key = fenceKey(target)
      return files.has(key) || (subtree && (containsPath(key, folder) || [...files].some(file => containsPath(key, file))))
    }
  } catch {
    // An unreadable journal cannot provide a safe subset of reservations.
    return () => true
  }
}

export function isPendingNoteImportPath(db: Database, target: string, subtree = false): boolean {
  return pendingNoteImportFence(db)(target, subtree)
}

export function pendingBundleFolders(db: Database): ReadonlySet<string> {
  const record = readNoteImportJournal(db)
  return new Set(record?.version === 3 ? record.directories.filter(dir => dir.owned).map(dir => dir.path) : [])
}

export function pendingBundleResources(db: Database): ReadonlySet<string> {
  const pending = readNoteImportJournal(db)
  return new Set(pending?.version === 3 ? pending.files.flatMap((file, i) => [
    file.path, path.posix.join(path.posix.dirname(file.path), bundleStageName(pending, i)),
  ]) : [])
}

export function isPendingBundleResource(db: Database, path: string): boolean {
  return isPendingNoteImportPath(db, path)
}
