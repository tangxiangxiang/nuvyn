import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { HTML_EXPORT_LIMITS, checkExportSignal } from './htmlExportResources'

const encoder = new TextEncoder()
export const BUNDLE_MAX_ZIP_BYTES = HTML_EXPORT_LIMITS.totalBytes + 256 * 1024

export function assertBundlePath(path: string): void {
  if (!path || encoder.encode(path).length > 1024
    || path.split('/').some(segment => !segment || segment.startsWith('.')
      || /[<>:"\\|?*%\u0000-\u001f\u007f]/u.test(segment) || /[. ]$/u.test(segment)
      || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/iu.test(segment)
      || encoder.encode(segment).length > 255)) throw new Error('unsafe-path')
}

export function assertUniqueBundlePaths(paths: Iterable<string>): void {
  const seen = new Map<string, { path: string; file: boolean }>()
  for (const path of paths) {
    assertBundlePath(path)
    const segments = path.split('/')
    for (let i = 0; i < segments.length; i += 1) {
      const prefix = segments.slice(0, i + 1).join('/')
      const key = prefix.normalize('NFC').toLowerCase()
      const file = i === segments.length - 1
      const previous = seen.get(key)
      if (previous && (previous.file || file || previous.path !== prefix)) throw new Error('path-collision')
      seen.set(key, { path: prefix, file })
    }
  }
}

export function createMarkdownBundleZip(entries: ReadonlyMap<string, Uint8Array>, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  checkExportSignal(signal)
  assertUniqueBundlePaths(entries.keys())
  let size = 0
  for (const bytes of entries.values()) {
    size += bytes.length
    if (size > HTML_EXPORT_LIMITS.totalBytes) throw new Error('resource-limit')
  }
  return pack(entries, signal)
}

async function pack(entries: ReadonlyMap<string, Uint8Array>, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = []
  let size = 0
  let finished = false
  const zip = new Zip((error, chunk, final) => {
    if (error) throw new Error('zip-failed')
    size += chunk.length
    if (size > BUNDLE_MAX_ZIP_BYTES) throw new Error('resource-limit')
    chunks.push(chunk)
    finished = final
  })
  let lastYield = performance.now()
  try {
    // One data stream at a time. Yield between bounded slices instead of
    // spawning a worker for every asset or blocking cancel on one large file.
    for (const [path, bytes] of entries) {
      checkExportSignal(signal)
      const compressed = /\.(?:png|jpe?g|gif|webp|avif)$/iu.test(path)
      const entry = compressed ? new ZipPassThrough(path) : new ZipDeflate(path, { level: 3 })
      entry.os = 0
      entry.mtime = new Date(2000, 0, 1)
      zip.add(entry)
      if (!bytes.length) entry.push(new Uint8Array(), true)
      for (let offset = 0; offset < bytes.length; offset += 256 * 1024) {
        if (performance.now() - lastYield >= 8) {
          await new Promise<void>(resolve => setTimeout(resolve, 0))
          lastYield = performance.now()
        }
        checkExportSignal(signal)
        const end = Math.min(offset + 256 * 1024, bytes.length)
        entry.push(bytes.subarray(offset, end), end === bytes.length)
      }
    }
    checkExportSignal(signal)
    zip.end()
    if (!finished) throw new Error('zip-failed')
    const output = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length }
    return output
  } finally {
    zip.terminate()
  }
}
