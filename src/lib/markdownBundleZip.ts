import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { HTML_EXPORT_LIMITS, checkExportSignal } from './htmlExportResources'

import { assertUniqueBundlePaths } from '../../shared/markdownBundlePaths'
export { assertBundlePath, assertUniqueBundlePaths } from '../../shared/markdownBundlePaths'
export const BUNDLE_MAX_ZIP_BYTES = HTML_EXPORT_LIMITS.totalBytes + 256 * 1024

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
