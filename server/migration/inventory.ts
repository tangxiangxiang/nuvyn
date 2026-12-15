import { constants, createWriteStream, type BigIntStats } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readdir, realpath, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { MIGRATION_MAX_PAYLOAD_BYTES } from '../../shared/instanceMigration.js'
import { MigrationError, requireMigration } from './errors.js'
import { readRange } from './readRange.js'

export const MAX_BYTES = MIGRATION_MAX_PAYLOAD_BYTES
export const MAX_ENTRIES = 100_000
export const MAX_MANIFEST_BYTES = 32 * 1024 ** 2
export type Entry = { name: string; kind: 'directory' }
  | { name: string; kind: 'file'; size: number; sha256: string }
export type Node = { name: string; kind: 'file' | 'directory'; stat: BigIntStats }

/** Portable relative archive names, not arbitrary host paths. */
export function safeName(name: string): void {
  requireMigration(Buffer.byteLength(name) <= 1024 && name.split('/').length <= 64
    && name.split('/').every(part => part.length > 0 && part !== '.' && part !== '..'
      && Buffer.byteLength(part) <= 255 && !/[\\<>:"|?*\x00-\x1f\x7f]/.test(part)
      && !/[ .]$/.test(part)
      && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)),
  'unsafe-path')
}

export function portableKey(name: string): string {
  return name.normalize('NFC').toUpperCase()
}

export function separateRoots(a: string, b: string): void {
  function within(root: string, candidate: string) {
    const relative = path.relative(root, candidate)
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
  }
  requireMigration(!within(a, b) && !within(b, a), 'overlapping-storage')
}

function kindOf(stat: BigIntStats): 'file' | 'directory' {
  if (stat.isDirectory()) return 'directory'
  requireMigration(stat.isFile() && stat.nlink === 1n, 'unsupported-file-type')
  return 'file'
}

export function sameStat(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
    && left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs
    && left.nlink === right.nlink
}

export async function canonicalDir(directory: string): Promise<string> {
  const dir = await realpath(directory)
  requireMigration((await lstat(dir)).isDirectory(), 'invalid-directory')
  return dir
}

export async function requireCapacity(directory: string, bytes: number): Promise<void> {
  const info = await statfs(directory, { bigint: true })
  requireMigration(info.bavail * info.bsize >= BigInt(Math.ceil(bytes)), 'insufficient-space')
}

export type Classifier = (name: string, kind: Node['kind']) => 'keep' | 'exclude'
export async function scan(directory: string, classify: Classifier, signal: AbortSignal): Promise<Node[]> {
  // Temp roots can resolve through OS aliases (for example /var on macOS).
  // Canonicalize the root once; descendant walks still reject substitutions.
  const root = await canonicalDir(directory)
  const entries: Node[] = []
  const seen = new Set<string>()
  let bytes = 0
  async function walk(prefix: string) {
    signal.throwIfAborted()
    const absolute = path.join(root, prefix)
    const before = await lstat(absolute, { bigint: true })
    requireMigration(before.isDirectory() && await realpath(absolute) === absolute, 'source-changed')
    for (const part of (await readdir(absolute)).sort()) {
      signal.throwIfAborted()
      const name = prefix ? prefix + '/' + part : part
      safeName(name)
      const stat = await lstat(path.join(root, name), { bigint: true })
      const kind = kindOf(stat)
      if (classify(name, kind) === 'exclude') continue
      const key = portableKey(name)
      requireMigration(!seen.has(key) && seen.size < MAX_ENTRIES, 'duplicate-path-or-entry-limit')
      seen.add(key)
      if (kind === 'file') {
        requireMigration(stat.size <= BigInt(MAX_BYTES), 'size-limit')
        bytes += Number(stat.size)
        requireMigration(bytes <= MAX_BYTES, 'size-limit')
      }
      entries.push({ name, kind, stat })
      if (kind === 'directory') await walk(name)
    }
    requireMigration(sameStat(before, await lstat(absolute, { bigint: true })), 'source-changed')
  }
  await walk('')
  return entries
}

export async function copyOrHash(
  root: string, node: Node, signal: AbortSignal, destination?: string,
): Promise<Extract<Entry, { kind: 'file' }>> {
  const filename = path.join(root, node.name)
  requireMigration(await realpath(path.dirname(filename)) === path.dirname(filename), 'source-changed')
  const source = await open(filename, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW))
  try {
    requireMigration(sameStat(await source.stat({ bigint: true }), node.stat), 'source-changed')
    const hash = createHash('sha256')
    let size = 0
    const hashing = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        size += chunk.length
        if (size > Number(node.stat.size)) return next(new MigrationError('source-changed'))
        hash.update(chunk)
        next(null, chunk)
      },
    })
    await pipeline(readRange(source, 0, Number(node.stat.size), signal, 'source-changed'), hashing,
      destination ? createWriteStream(destination, { flags: 'wx', mode: 0o600 }) : new Writable({ write(_chunk, _encoding, next) { next() } }),
      { signal })
    requireMigration(size === Number(node.stat.size)
      && sameStat(await source.stat({ bigint: true }), node.stat)
      && sameStat(await lstat(filename, { bigint: true }), node.stat), 'source-changed')
    return { name: node.name, kind: 'file', size, sha256: hash.digest('hex') }
  } finally {
    await source.close()
  }
}

export async function copyNodes(root: string, entries: Node[], target: string, signal: AbortSignal): Promise<void> {
  for (const item of entries) {
    signal.throwIfAborted()
    const filename = path.join(target, item.name)
    if (item.kind === 'directory') await mkdir(filename, { mode: 0o700 })
    else await copyOrHash(root, item, signal, filename)
  }
}

export function assertSameScan(before: Node[], after: Node[]): void {
  requireMigration(before.length === after.length && before.every((node, i) => {
    const other = after[i]!
    return node.name === other.name && node.kind === other.kind && sameStat(node.stat, other.stat)
  }), 'source-changed')
}
