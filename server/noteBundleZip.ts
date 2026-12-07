import { addAbortSignal } from 'node:stream'
import { createInflateRaw, crc32 } from 'node:zlib'
import { assertBundlePath, assertUniqueBundlePaths } from '../shared/markdownBundlePaths.js'
import type { NoteBundleIssue } from '../shared/noteImportProtocol.js'
import { NOTE_BUNDLE_LIMITS } from '../shared/noteBundleLimits.js'

export { NOTE_BUNDLE_LIMITS } from '../shared/noteBundleLimits.js'

export class NoteBundleValidationError extends Error {
  readonly code: string
  readonly details?: NoteBundleIssue

  constructor(code: string, details?: NoteBundleIssue) {
    super(code)
    this.name = 'NoteBundleValidationError'
    this.code = code
    this.details = details
  }
}

function fail(code = 'invalid-bundle-zip'): never { throw new NoteBundleValidationError(code) }
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

interface ZipEntry {
  name: string
  directory: boolean
  flags: number
  method: number
  crc: number
  size: number
  compressed: number
  local: number
  data: number
}

function inspect(zip: Uint8Array): ZipEntry[] {
  if (zip.length > NOTE_BUNDLE_LIMITS.zipBytes) fail('resource-limit')
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  const u16 = (i: number) => view.getUint16(i, true)
  const u32 = (i: number) => view.getUint32(i, true)
  // Nuvyn v1 writes standard, single-volume ZIP with no archive comment.
  const eocd = zip.length - 22
  if (eocd < 0 || u32(eocd) !== 0x06054b50 || u32(eocd + 4) !== 0 || u16(eocd + 20) !== 0) fail()
  const count = u16(eocd + 10)
  const central = u32(eocd + 16)
  if (central + u32(eocd + 12) !== eocd || u16(eocd + 8) !== count || !count) fail()
  if (count > NOTE_BUNDLE_LIMITS.entries) fail('resource-limit')
  const entries: ZipEntry[] = []
  const spellings = new Map<string, { name: string; directory: boolean; explicit: boolean }>()
  let total = 0
  let cursor = central
  for (let i = 0; i < count; i += 1) {
    if (cursor + 46 > eocd || u32(cursor) !== 0x02014b50 || u16(cursor + 34) !== 0) fail()
    const flags = u16(cursor + 8)
    const method = u16(cursor + 10)
    const crc = u32(cursor + 16)
    const compressed = u32(cursor + 20)
    const size = u32(cursor + 24)
    const nameSize = u16(cursor + 28)
    const extra = u16(cursor + 30)
    const comment = u16(cursor + 32)
    const attrs = u32(cursor + 38)
    const local = u32(cursor + 42)
    if (cursor + 46 + nameSize + extra + comment > eocd || extra || comment || !nameSize) fail()
    if ((method !== 0 && method !== 8) || (flags & ~(0x0808 | (method === 8 ? 6 : 0))) !== 0
      || (method === 0 && compressed !== size) || u16(cursor + 6) > 20) fail()
    const encodedName = zip.subarray(cursor + 46, cursor + 46 + nameSize)
    if (!(flags & 0x0800) && encodedName.some(byte => byte >= 128)) fail()
    let fullName: string
    try { fullName = utf8.decode(encodedName) } catch { fail() }
    const directory = fullName.endsWith('/')
    const name = directory ? fullName.slice(0, -1) : fullName
    try { assertBundlePath(name) } catch { fail('invalid-bundle-path') }
    const segments = name.split('/')
    if (segments.length > NOTE_BUNDLE_LIMITS.depth) fail('resource-limit')
    if (directory && !/^(?:vault|boards)(?:\/|$)/u.test(name)) fail('invalid-bundle-path')
    // Interpret type bits regardless of the creator OS. The slash and any
    // explicit directory bit must agree. Ordinary permission bits are inert.
    const type = (attrs >>> 16) & 0o170000
    if ((type !== 0 && type !== (directory ? 0o040000 : 0o100000))
      || (!directory && (attrs & 0x10)) || (directory && (size || crc))) fail()
    for (let j = 1; j <= segments.length; j += 1) {
      const prefix = segments.slice(0, j).join('/')
      const key = prefix.normalize('NFC').toLowerCase()
      const explicit = j === segments.length
      const isDirectory = !explicit || directory
      const earlier = spellings.get(key)
      if (earlier && (earlier.name !== prefix || !earlier.directory || !isDirectory || (explicit && earlier.explicit))) {
        fail('invalid-bundle-path')
      }
      spellings.set(key, { name: prefix, directory: isDirectory, explicit: explicit || !!earlier?.explicit })
    }
    const max = name === 'manifest.json' ? NOTE_BUNDLE_LIMITS.manifestBytes
      : name === 'README.md' ? NOTE_BUNDLE_LIMITS.readmeBytes : NOTE_BUNDLE_LIMITS.entryBytes
    total += size
    if (size > max || total > NOTE_BUNDLE_LIMITS.expandedBytes) fail('resource-limit')

    if (local + 30 + nameSize > central || u32(local) !== 0x04034b50 || u16(local + 4) !== u16(cursor + 6)
      || u16(local + 6) !== flags || u16(local + 8) !== method || u32(local + 10) !== u32(cursor + 12)
      || u16(local + 26) !== nameSize || u16(local + 28)
      || !encodedName.every((byte, offset) => zip[local + 30 + offset] === byte)) fail()
    const data = local + 30 + nameSize
    const end = data + compressed
    if (end > central) fail()
    if (flags & 8) {
      if (u32(local + 14) || u32(local + 18) || u32(local + 22)
        || end + 16 > central || u32(end) !== 0x08074b50
        || u32(end + 4) !== crc || u32(end + 8) !== compressed || u32(end + 12) !== size) fail()
    } else if (u32(local + 14) !== crc || u32(local + 18) !== compressed || u32(local + 22) !== size) fail()
    entries.push({ name, directory, flags, method, crc, size, compressed, local, data })
    cursor += 46 + nameSize
  }
  if (cursor !== eocd) fail()
  cursor = 0
  for (const file of entries.sort((a, b) => a.local - b.local)) {
    if (file.local !== cursor) fail()
    cursor = file.data + file.compressed + (file.flags & 8 ? 16 : 0)
  }
  if (cursor !== central) fail()
  // Assert directly against the same file collision policy as the exporter.
  assertUniqueBundlePaths(entries.filter(entry => !entry.directory).map(entry => entry.name))
  return entries
}

/** Never extracts to disk. Trust sizes only after verifying the stream. */
export async function readNoteBundleArchive(zip: Uint8Array, requestSignal: AbortSignal) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(NOTE_BUNDLE_LIMITS.verificationMs)])
  signal.throwIfAborted()
  const entries = inspect(zip)
  const files = new Map<string, Uint8Array>()
  const directories = new Set<string>()
  let expanded = 0
  for (const file of entries) {
    signal.throwIfAborted()
    const compressed = zip.subarray(file.data, file.data + file.compressed)
    let bytes: Uint8Array = compressed
    if (file.method === 8) {
      const inflater = addAbortSignal(signal, createInflateRaw({ chunkSize: 16 * 1024 }))
      bytes = new Uint8Array(file.size)
      inflater.end(compressed)
      let offset = 0
      try {
        for await (const chunk of inflater as AsyncIterable<Buffer>) {
          signal.throwIfAborted()
          if (offset + chunk.length > file.size || expanded + offset + chunk.length > NOTE_BUNDLE_LIMITS.expandedBytes) fail('resource-limit')
          bytes.set(chunk, offset)
          offset += chunk.length
        }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof NoteBundleValidationError) throw error
        fail()
      } finally { inflater.destroy() }
      if (offset !== file.size || inflater.bytesWritten !== file.compressed) fail()
    }
    expanded += bytes.length
    if (expanded > NOTE_BUNDLE_LIMITS.expandedBytes) fail('resource-limit')
    if (crc32(bytes) !== file.crc) fail()
    if (file.directory) directories.add(file.name)
    else files.set(file.name, bytes)
  }
  return { files, directories }
}

export async function readNoteBundleZip(zip: Uint8Array, requestSignal: AbortSignal) {
  return (await readNoteBundleArchive(zip, requestSignal)).files
}
