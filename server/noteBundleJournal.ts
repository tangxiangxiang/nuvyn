import { promises as fs, type BigIntStats } from 'node:fs'
import path from 'node:path'
import { assertBundlePath } from '../shared/markdownBundlePaths.js'
import { isNoteImportNamespace } from '../shared/noteImportProtocol.js'
import { managedNoteImage } from './attachments/trash.js'
import { sha256HexBuffer } from './atomicTextWrite.js'
import { removeCreatedDurableFile } from './durableCreateOnlyFile.js'
import {
  captureDurableDirectoryIdentity, isDurableDirectoryIdentity, matchesDurableDirectoryIdentity, type DurableDirectoryIdentity,
} from './durableDirectoryIdentity.js'
import { NOTE_BUNDLE_LIMITS } from './noteBundleZip.js'
import { isValidPathSyntax, readSafeRelativeFile, resolveSafeRelativePathDetailed, type SafePathResolution } from './paths.js'

type Kind = 'document' | 'snippet' | 'image'
type Phase = 'planned' | 'staging' | 'prepared' | 'published'
export type BundleJournalFile = {
  path: string; kind: Kind; size: number; hash: string; phase: Phase; generation?: DurableDirectoryIdentity
}
type Parent = {
  path: string; owned: boolean; generation: DurableDirectoryIdentity | null
}
export type BundleJournal = {
  version: 3; id: string; folder: string; vaultRoot: DurableDirectoryIdentity; ancestors: SafePathResolution['identities']; directories: Parent[]; files: BundleJournalFile[]
}

export function bundleStageName(record: BundleJournal, index: number): string {
  return '.nuvyn-import-' + record.id + '-' + index
}

function scope(pathname: string, folder: string): boolean {
  return pathname === folder || pathname.startsWith(folder + '/')
}

export function validateBundleJournal(record: BundleJournal): BundleJournal {
  const validDirectory = (name: string) => isValidPathSyntax(name)
    && (scope(name, record.folder) || name === 'attachments' || name === 'attachments/images')
  if (typeof record.id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(record.id)
    || typeof record.folder !== 'string' || !isValidPathSyntax(record.folder) || !isNoteImportNamespace(record.folder)
    || !isDurableDirectoryIdentity(record.vaultRoot) || !Array.isArray(record.ancestors) || !Array.isArray(record.files) || record.files.length > NOTE_BUNDLE_LIMITS.resources
    || !Array.isArray(record.directories) || record.directories.length > NOTE_BUNDLE_LIMITS.entries) throw Error('Invalid Bundle recovery journal')
  const directories = new Map<string, Parent>()
  for (const dir of record.directories) {
    if (!dir || typeof dir.path !== 'string' || !validDirectory(dir.path)
      || typeof dir.owned !== 'boolean' || (!dir.owned && dir.generation === null)
      || (dir.generation !== null && !isDurableDirectoryIdentity(dir.generation))
      || directories.has(dir.path)) throw Error('Invalid Bundle recovery directory')
    const parent = directories.get(path.posix.dirname(dir.path))
    if (dir.path !== record.folder && dir.path !== 'attachments' && (!parent || (!parent.generation && dir.generation))) {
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
    if (!parent || (file.kind === 'document' ? !isValidPathSyntax(logical) || !file.path.endsWith('.md') || !scope(file.path, record.folder)
      : file.kind === 'snippet' ? !scope(file.path, record.folder) || !/\.[a-z\d]+$/iu.test(file.path)
        : file.kind === 'image' ? !managedNoteImage(file.path) : true)
      || !/^[a-f\d]{64}$/u.test(file.hash) || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > NOTE_BUNDLE_LIMITS.entryBytes
      || !['planned', 'staging', 'prepared', 'published'].includes(file.phase)
      || (file.phase === 'planned' ? file.generation !== undefined : !parent.generation || !isDurableDirectoryIdentity(file.generation))
      || used.has(file.path.toLowerCase())) throw Error('Invalid Bundle recovery file')
    used.add(file.path.toLowerCase())
    sum += file.size
  }
  if (sum > NOTE_BUNDLE_LIMITS.expandedBytes) throw Error('Invalid Bundle recovery budget')
  return record
}

export async function bundleParent(root: string, record: BundleJournal, name: string): Promise<string> {
  if (!matchesDurableDirectoryIdentity(await fs.lstat(root, { bigint: true }), record.vaultRoot)) {
    throw Error('Bundle recovery Vault root changed')
  }
  const resolution = await resolveSafeRelativePathDetailed(root, name)
  if (scope(name, record.folder)) {
    const observed = resolution.identities.slice(0, record.ancestors.length).map(item => ({ ...item, isFinal: false }))
    const expected = record.ancestors.map(item => ({ ...item, isFinal: false }))
    if (JSON.stringify(observed) !== JSON.stringify(expected)) throw Error('Bundle recovery target ancestry changed')
  }
  let current = name
  while (current !== '.' && current !== '') {
    const expected = record.directories.find(dir => dir.path === current)
    if (expected?.generation) {
      const observed = await captureDurableDirectoryIdentity(path.join(root, current))
      if (observed.dev !== expected.generation.dev || observed.ino !== expected.generation.ino
        || observed.birthtimeNs !== expected.generation.birthtimeNs) throw Error('Bundle recovery directory changed')
    }
    current = path.posix.dirname(current)
  }
  return resolution.absolute
}

export async function syncBundleDirectory(target: string, identity: DurableDirectoryIdentity): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>>
  try { handle = await fs.open(target, 'r') } catch (error) {
    if (process.platform === 'win32' && ['EISDIR', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return
    throw error
  }
  try {
    if (!matchesDurableDirectoryIdentity(await handle.stat({ bigint: true }), identity)) throw Error('Bundle directory replaced')
    try { await handle.sync() } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'].includes(code ?? '')
        && !(process.platform === 'win32' && (code === 'EPERM' || code === 'EBADF'))) throw error
    }
  } finally { await handle.close() }
}

const sameFile = (stat: BigIntStats, expected: DurableDirectoryIdentity | undefined) =>
  !!expected && stat.isFile() && String(stat.dev) === expected.dev && String(stat.ino) === expected.ino
    && String(stat.birthtimeNs) === expected.birthtimeNs

async function statFile(absolute: string): Promise<BigIntStats | null> {
  return fs.lstat(absolute, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

export async function inspectBundleArtifact(root: string, record: BundleJournal, file: BundleJournalFile, name: string) {
  const relativeParent = path.posix.dirname(file.path)
  const absoluteParent = await bundleParent(root, record, relativeParent)
  const absolute = path.join(absoluteParent, name)
  const stat = await statFile(absolute)
  if (!stat) return { state: 'missing' as const }
  if (!sameFile(stat, file.generation)) return { state: 'foreign' as const, stat }
  if (stat.size !== BigInt(file.size)) return { state: 'modified' as const, stat }
  const bytes = await readSafeRelativeFile(root, relativeParent + '/' + name, undefined, { maxBytes: file.size })
  await bundleParent(root, record, relativeParent)
  const after = await statFile(absolute)
  const state = Buffer.isBuffer(bytes) && bytes.length === file.size && sha256HexBuffer(bytes) === file.hash
    && after && sameFile(after, file.generation) && stat.mtimeNs === after.mtimeNs && stat.ctimeNs === after.ctimeNs
    ? 'owned' as const : 'modified' as const
  return { state, stat }
}

export async function removeBundleArtifact(root: string, record: BundleJournal, file: BundleJournalFile, name: string): Promise<void> {
  const relative = path.posix.dirname(file.path)
  const parentPath = await bundleParent(root, record, relative)
  const identity = record.directories.find(dir => dir.path === relative)!.generation!
  await removeCreatedDurableFile({
    path: path.join(parentPath, name), parentPath, parentIdentity: identity,
    fileIdentity: file.generation!, fileBirthtimeNs: file.generation!.birthtimeNs, contentHash: file.hash,
  })
  await syncBundleDirectory(parentPath, identity)
}

export async function rollbackNoteBundle(root: string, record: BundleJournal): Promise<void> {
  for (const [index, file] of [...record.files.entries()].reverse()) {
    if (!record.directories.find(dir => dir.path === path.posix.dirname(file.path))?.generation) continue
    const stage = bundleStageName(record, index)
    const final = path.posix.basename(file.path)
    const parent = record.directories.find(dir => dir.path === path.posix.dirname(file.path))!
    try { await bundleParent(root, record, parent.path) } catch (error) {
      if (parent.owned && (error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    const [actual, temporary] = await Promise.all([
      inspectBundleArtifact(root, record, file, final), inspectBundleArtifact(root, record, file, stage),
    ])
    if (actual.state === 'foreign' && file.phase === 'published') throw Error('Published Bundle file was replaced')
    if (actual.state === 'owned' || actual.state === 'modified') {
      if (file.phase === 'staging' || actual.state !== 'owned') throw Error('Published Bundle file changed')
      await removeBundleArtifact(root, record, file, final)
    }
    if (temporary.state === 'missing') continue
    if (temporary.state === 'owned' && (file.phase !== 'staging' || temporary.stat!.nlink === 1n)) {
      await removeBundleArtifact(root, record, file, stage)
    } else if ((file.phase === 'planned' && temporary.stat?.isFile())
      || (file.phase === 'staging' && temporary.state === 'modified' && temporary.stat?.nlink === 1n)) {
      console.warn('[nuvyn] Bundle import retained incomplete staging file:', path.posix.dirname(file.path) + '/' + stage)
    } else throw Error('Bundle staging generation changed')
  }
  for (const dir of [...record.directories].reverse()) {
    if (!dir.owned || !dir.generation) continue
    const target = path.join(root, dir.path)
    const observed = await statFile(target)
    if (!observed) continue
    if (!matchesDurableDirectoryIdentity(observed, dir.generation)) throw Error('Bundle recovery directory changed')
    await bundleParent(root, record, dir.path)
    try { await fs.rmdir(target) } catch (error) {
      // An unrelated file or an incomplete staging file must survive.
      if (['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) continue
      throw error
    }
    const parent = path.dirname(target)
    await syncBundleDirectory(parent, await captureDurableDirectoryIdentity(parent))
  }
}
