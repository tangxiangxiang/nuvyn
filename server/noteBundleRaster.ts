import { Readable, addAbortSignal } from 'node:stream'
import { createInflate, crc32 } from 'node:zlib'
import { detectNoteImageFormat, NOTE_IMAGE_UPLOAD_MAX_BYTES } from '../shared/noteImageProtocol.js'
import { NoteBundleValidationError } from './noteBundleZip.js'

const MiB = 1024 * 1024
export const NOTE_BUNDLE_RASTER_LIMITS = {
  side: 16_384, aspectRatio: 1024, pixels: 32_000_000, framePixels: 96_000_000, frames: 256,
  bundlePixels: 256_000_000, inflatedPng: 128 * MiB, structureEntries: 32_768,
  verificationMs: 15_000,
} as const

function invalid(): never { throw new NoteBundleValidationError('invalid-bundle-image') }
function limit(): never { throw new NoteBundleValidationError('resource-limit') }

export interface NoteBundleRasterBudget { remainingPixels: number }
export function noteBundleRasterBudget(): NoteBundleRasterBudget {
  return { remainingPixels: NOTE_BUNDLE_RASTER_LIMITS.bundlePixels }
}

class ImageBytes {
  readonly view: DataView
  private entries = 0
  private readonly deadline = performance.now() + NOTE_BUNDLE_RASTER_LIMITS.verificationMs
  readonly bytes: Uint8Array
  readonly signal: AbortSignal
  constructor(bytes: Uint8Array, signal: AbortSignal) {
    this.bytes = bytes
    this.signal = signal
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  range(i: number, n: number, end = this.bytes.length): void {
    if (!Number.isSafeInteger(i) || !Number.isSafeInteger(n) || i < 0 || n < 0 || i + n > end) invalid()
  }
  u8(i: number) { this.range(i, 1); return this.bytes[i]! }
  u16(i: number, le = false) { this.range(i, 2); return this.view.getUint16(i, le) }
  u32(i: number, le = false) { this.range(i, 4); return this.view.getUint32(i, le) }
  u24le(i: number) { return this.u16(i, true) + this.u8(i + 2) * 65536 }
  str(i: number, n: number) {
    this.range(i, n)
    return String.fromCharCode(...this.bytes.subarray(i, i + n))
  }
  check() {
    this.signal.throwIfAborted()
    if (performance.now() >= this.deadline) throw new DOMException('Raster verification timed out', 'TimeoutError')
  }
  entry() {
    this.check()
    if (++this.entries > NOTE_BUNDLE_RASTER_LIMITS.structureEntries) limit()
  }
}

class FrameBudget {
  total = 0
  frames = 0
  readonly budget: NoteBundleRasterBudget
  constructor(budget: NoteBundleRasterBudget) { this.budget = budget }
  dimensions(width: number, height: number) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) invalid()
    const pixels = width * height
    if (width > NOTE_BUNDLE_RASTER_LIMITS.side || height > NOTE_BUNDLE_RASTER_LIMITS.side
      || Math.max(width, height) > NOTE_BUNDLE_RASTER_LIMITS.aspectRatio * Math.min(width, height)
      || pixels > NOTE_BUNDLE_RASTER_LIMITS.pixels) limit()
    return pixels
  }
  add(width: number, height: number, frames = 1) {
    const pixels = this.dimensions(width, height) * frames
    this.frames += frames
    this.total += pixels
    if (this.frames > NOTE_BUNDLE_RASTER_LIMITS.frames || this.total > NOTE_BUNDLE_RASTER_LIMITS.framePixels
      || pixels > this.budget.remainingPixels) limit()
    this.budget.remainingPixels -= pixels
  }
}

type PngFrame = { width: number; height: number; chunks: Uint8Array[] }
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
async function pngScanlines(frame: PngFrame, bits: number, interlace: number, signal: AbortSignal) {
  const passes = (interlace ? adam7 : [[0, 0, 1, 1]]).flatMap(([x, y, xs, ys]) => {
    const width = Math.ceil((frame.width - x!) / xs!), rows = Math.ceil((frame.height - y!) / ys!)
    return width > 0 && rows > 0 ? [{ rows, size: 1 + Math.ceil(width * bits / 8) }] : []
  })
  const expected = passes.reduce((sum, pass) => sum + pass.rows * pass.size, 0)
  if (expected > NOTE_BUNDLE_RASTER_LIMITS.inflatedPng) limit()
  let pass = 0, row = 0, remaining = 0, got = 0
  const source = Readable.from(frame.chunks)
  const inflater = createInflate()
  const compressed = frame.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  source.on('error', error => inflater.destroy(error))
  addAbortSignal(signal, inflater)
  source.pipe(inflater)
  try {
    for await (const data of inflater) {
      signal.throwIfAborted()
      got += data.length
      if (got > expected) invalid()
      let i = 0
      while (i < data.length) {
        if (!remaining) {
          if (pass === passes.length || data[i] > 4) invalid()
          remaining = passes[pass]!.size
        }
        const take = Math.min(remaining, data.length - i)
        remaining -= take
        i += take
        if (!remaining && ++row === passes[pass]!.rows) { pass++; row = 0 }
      }
    }
    if (got !== expected || inflater.bytesWritten !== compressed) invalid()
  } catch {
    signal.throwIfAborted()
    invalid()
  } finally {
    source.destroy()
    inflater.destroy()
  }
}

async function png(p: ImageBytes, budget: FrameBudget) {
  const base: PngFrame = { width: 0, height: 0, chunks: [] }
  const extra: PngFrame[] = []
  let bits = 0, type = 0, interlace = 0, ended = false, palette = false, animation = 0, sequence = 0, idatEnded = false
  let active: PngFrame | undefined
  let animatedBase = false
  for (let i = 8; i < p.bytes.length;) {
    p.entry()
    p.range(i, 12)
    const n = p.u32(i), kind = p.str(i + 4, 4), start = i + 8, end = start + n
    p.range(end, 4)
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/u.test(kind)
      || crc32(p.bytes.subarray(i + 4, end)) !== p.u32(end)) invalid()
    if (base.chunks.length && kind !== 'IDAT') idatEnded = true
    if (kind === 'IHDR') {
      if (i !== 8 || n !== 13) invalid()
      base.width = p.u32(start); base.height = p.u32(start + 4)
      budget.add(base.width, base.height)
      const depth = p.u8(start + 8)
      type = p.u8(start + 9)
      const allowed = new Map([[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]])
      if (!allowed.get(type)?.includes(depth) || p.u8(start + 10) || p.u8(start + 11)
        || (interlace = p.u8(start + 12)) > 1) invalid()
      bits = depth * (type === 2 ? 3 : type === 4 ? 2 : type === 6 ? 4 : 1)
    } else if (!bits) invalid()
    else if (kind === 'PLTE') {
      if (palette || base.chunks.length || !n || n % 3 || n > 768 || type === 0 || type === 4 || (type === 3 && n / 3 > 2 ** bits)) invalid()
      palette = true
    } else if (kind === 'IDAT') {
      if (idatEnded || (type === 3 && !palette)) invalid()
      base.chunks.push(p.bytes.subarray(start, end))
    } else if (kind === 'IEND') {
      if (n || !base.chunks.length || end + 4 !== p.bytes.length) invalid()
      ended = true
    } else if (kind === 'acTL') {
      if (n !== 8 || animation || base.chunks.length) invalid()
      animation = p.u32(start)
      if (!animation) invalid()
      if (animation > NOTE_BUNDLE_RASTER_LIMITS.frames) limit()
    } else if (kind === 'fcTL') {
      if (!animation || n !== 26 || p.u32(start) !== sequence++ || (active && !active.chunks.length)) invalid()
      const width = p.u32(start + 4), height = p.u32(start + 8)
      if (!width || !height || p.u32(start + 12) + width > base.width || p.u32(start + 16) + height > base.height
        || p.u8(start + 24) > 2 || p.u8(start + 25) > 1) invalid()
      if (!base.chunks.length) {
        if (width !== base.width || height !== base.height) invalid()
        animatedBase = true
        active = base
      } else {
        budget.add(base.width, base.height)
        active = { width, height, chunks: [] }
        extra.push(active)
      }
    } else if (kind === 'fdAT') {
      if (!active || active === base || n < 4 || p.u32(start) !== sequence++) invalid()
      active.chunks.push(p.bytes.subarray(start + 4, end))
    } else if (/^[A-Z]/u.test(kind)) invalid() // Unknown critical chunk.
    i = end + 4
  }
  if (!ended || (animation && (extra.length + Number(animatedBase) !== animation || (active && !active.chunks.length)))) invalid()
  for (const frame of [base, ...extra]) await pngScanlines(frame, bits, interlace, p.signal)
}

function jpeg(p: ImageBytes, budget: FrameBudget) {
  let i = 2, dimensions = false, scans = 0, entropy = false, scanBytes = 0
  while (i < p.bytes.length) {
    if (entropy) {
      const marker = p.bytes.indexOf(255, i)
      if (marker === -1) invalid()
      scanBytes += marker - i
      i = marker
    }
    p.entry()
    if (p.u8(i++) !== 255) invalid()
    while (p.u8(i) === 255) i++
    const tag = p.u8(i++)
    if (entropy && (tag === 0 || (tag >= 0xd0 && tag <= 0xd7))) { scanBytes++; continue }
    if (entropy && !scanBytes) invalid()
    entropy = false
    if (tag === 0xd9) {
      if (!dimensions || !scans || i !== p.bytes.length) invalid()
      return
    }
    if (tag < 0xc0 || (tag >= 0xd0 && tag <= 0xd8)) invalid()
    const n = p.u16(i), start = i + 2, end = i + n
    if (n < 2) invalid()
    p.range(i, n)
    if (tag >= 0xc0 && tag <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(tag)) {
      const components = n >= 8 ? p.u8(start + 5) : 0
      if (dimensions || n !== 8 + 3 * components || !components || components > 4 || ![8, 12, 16].includes(p.u8(start))) invalid()
      budget.add(p.u16(start + 3), p.u16(start + 1))
      dimensions = true
    } else if (tag === 0xda) {
      const components = n >= 6 ? p.u8(start) : 0
      if (!dimensions || !components || components > 4 || n !== 6 + components * 2 || ++scans > 256) invalid()
      entropy = true
      scanBytes = 0
    }
    i = end
  }
  invalid()
}

function gif(p: ImageBytes, budget: FrameBudget) {
  p.range(0, 13)
  const width = p.u16(6, true), height = p.u16(8, true), flags = p.u8(10)
  budget.dimensions(width, height)
  let i = 13 + ((flags & 128) ? 3 * (2 << (flags & 7)) : 0)
  function blocks() {
    let blocks = 0
    for (;;) {
      if (!(blocks++ & 1023)) p.check()
      const size = p.u8(i++)
      if (!size) return
      p.range(i, size)
      i += size
    }
  }

  function lzw(minSize: number, expected: number, palette: number) {
    // Track only length of each dictionary string; no pixel buffer or frame
    // compositing is needed to validate the indexed stream.
    const clear = 1 << minSize, end = clear + 1
    const lengths = new Uint16Array(4096)
    let codeWidth = minSize + 1, next = end + 1, previousLength = 0, output = 0
    let bits = 0, value = 0, remaining = 0, checked = 0
    function code(): number {
      while (bits < codeWidth) {
        if (!remaining) {
          remaining = p.u8(i++)
          if (!remaining) invalid()
          p.range(i, remaining)
        }
        if (!(checked++ & 4095)) p.check()
        value |= p.u8(i++) << bits
        remaining--
        bits += 8
      }
      const result = value & ((1 << codeWidth) - 1)
      value >>>= codeWidth
      bits -= codeWidth
      return result
    }
    // Some readers tolerate a skipped initial clear per the GIF89a
    // recommendation; dictionary state initially matches a clear anyway.
    for (;;) {
      const current = code()
      if (current === clear) {
        codeWidth = minSize + 1; next = end + 1; previousLength = 0
        continue
      }
      if (current === end) {
        if (output !== expected) invalid()
        i += remaining
        if (p.u8(i++) !== 0) invalid()
        return
      }
      const length = current < clear ? (current < palette ? 1 : 0)
        : current < next ? lengths[current]!
          : current === next && previousLength ? previousLength + 1 : 0
      if (!length || (output += length) > expected) invalid()
      if (previousLength && next < 4096) {
        lengths[next++] = previousLength + 1
        if (codeWidth < 12 && next === 1 << codeWidth) codeWidth++
      }
      previousLength = length
    }
  }

  while (i < p.bytes.length) {
    p.entry()
    switch (p.u8(i++)) {
      case 0x3b:
        if (!budget.frames || i !== p.bytes.length) invalid()
        return
      case 0x21: {
        const kind = p.u8(i++)
        if (![0xf9, 0xfe, 0xff, 0x01].includes(kind)) invalid()
        if (kind === 0xf9 && (p.u8(i) !== 4 || p.u8(i + 5))) invalid()
        if (kind === 0xff && p.u8(i) !== 11) invalid()
        if (kind === 0x01 && p.u8(i) !== 12) invalid()
        blocks()
        break
      }
      case 0x2c: {
        p.range(i, 9)
        const x = p.u16(i, true), y = p.u16(i + 2, true), w = p.u16(i + 4, true), h = p.u16(i + 6, true)
        const local = p.u8(i + 8)
        if (!w || !h || x + w > width || y + h > height || !(local & 128 || flags & 128)) invalid()
        budget.add(width, height)
        const palette = 2 << ((local & 128 ? local : flags) & 7)
        i += 9 + (local & 128 ? 3 * palette : 0)
        const minSize = p.u8(i++)
        if (minSize < 2 || minSize > 8) invalid()
        lzw(minSize, w * h, palette)
        break
      }
      default: invalid()
    }
  }
  invalid()
}

function webp(p: ImageBytes, budget: FrameBudget) {
  if (p.u32(4, true) + 8 !== p.bytes.length) invalid()
  let canvas: [number, number] | undefined, flags = 0, still = false, animation = false
  function chunks(start: number, end: number, frame?: [number, number]): void {
    let image = false
    for (let i = start; i < end;) {
      p.entry()
      p.range(i, 8, end)
      const kind = p.str(i, 4), n = p.u32(i + 4, true), data = i + 8, next = data + n + (n & 1)
      p.range(data, n + (n & 1), end)
      if ((n & 1) && p.u8(next - 1)) invalid()
      if (kind === 'VP8X') {
        if (frame || i !== 12 || n !== 10) invalid()
        flags = p.u8(data)
        if ((flags & 0xc1) || p.u24le(data + 1)) invalid()
        canvas = [p.u24le(data + 4) + 1, p.u24le(data + 7) + 1]
        budget.dimensions(...canvas)
      } else if (kind === 'VP8 ' || kind === 'VP8L') {
        if (image) invalid()
        let w: number, h: number
        if (kind === 'VP8 ') {
          if (n < 11 || (p.u8(data) & 1) || p.u24le(data + 3) !== 0x2a019d
            || (p.u24le(data) >>> 5) > n - 10) invalid()
          w = p.u16(data + 6, true) & 0x3fff; h = p.u16(data + 8, true) & 0x3fff
        } else {
          if (n < 6 || p.u8(data) !== 0x2f) invalid()
          const bits = p.u32(data + 1, true)
          if (bits >>> 29) invalid()
          w = (bits & 0x3fff) + 1; h = ((bits >>> 14) & 0x3fff) + 1
        }
        if (frame) {
          if (w !== frame[0] || h !== frame[1]) invalid()
        } else {
          if ((flags & 2) || (canvas && (w !== canvas[0] || h !== canvas[1]))) invalid()
          still = true
          budget.add(w, h)
        }
        image = true
      } else if (kind === 'ANIM') {
        if (frame || !canvas || !(flags & 2) || n !== 6 || animation) invalid()
        animation = true
      } else if (kind === 'ANMF') {
        if (frame || !canvas || !animation || n < 24) invalid()
        const x = p.u24le(data) * 2, y = p.u24le(data + 3) * 2
        const w = p.u24le(data + 6) + 1, h = p.u24le(data + 9) + 1
        if (x + w > canvas[0] || y + h > canvas[1] || (p.u8(data + 15) & 0xfc)) invalid()
        budget.add(...canvas)
        chunks(data + 16, data + n, [w, h])
      }
      i = next
    }
    if (frame && !image) invalid()
  }
  chunks(12, p.bytes.length)
  if (!still && (!animation || !budget.frames)) invalid()
}

type Box = { kind: string; start: number; end: number }
function avif(p: ImageBytes, budget: FrameBudget) {
  function *boxes(start: number, end: number): Generator<Box> {
    for (let i = start; i < end;) {
      p.entry()
      p.range(i, 8, end)
      const kind = p.str(i + 4, 4)
      let n = p.u32(i), header = 8
      if (n === 1) {
        p.range(i, 16, end)
        if (p.u32(i + 8)) invalid()
        n = p.u32(i + 12)
        header = 16
      } else if (!n) n = end - i
      if (n < header) invalid()
      p.range(i, n, end)
      yield { kind, start: i + header, end: i + n }
      i += n
    }
  }
  function one(rows: Box[], kind: string) {
    const filtered = rows.filter(row => row.kind === kind)
    if (filtered.length > 1) invalid()
    return filtered[0]
  }
  const top = [...boxes(0, p.bytes.length)]
  const ftyp = one(top, 'ftyp')
  if (!ftyp || top[0] !== ftyp || ftyp.end - ftyp.start < 8 || (ftyp.end - ftyp.start) % 4) invalid()
  const meta = one(top, 'meta'), moov = one(top, 'moov')
  const mdat = top.filter(box => box.kind === 'mdat' && box.start < box.end)
  if (!meta && !moov) invalid()
  let coded = false
  const mediaBytes = mdat.reduce((sum, box) => sum + box.end - box.start, 0)
  if (meta) {
    p.range(meta.start, 4, meta.end)
    if (p.u32(meta.start)) invalid()
    const rows = [...boxes(meta.start + 4, meta.end)]
    const iloc = one(rows, 'iloc'), pitm = one(rows, 'pitm'), iprp = one(rows, 'iprp'), idat = one(rows, 'idat')
    if (!iloc || !pitm || !iprp) invalid()
    p.range(pitm.start, 6, pitm.end)
    const pver = p.u8(pitm.start)
    if (pver > 1 || (pitm.end - pitm.start !== (pver ? 8 : 6))) invalid()
    const primary = pver ? p.u32(pitm.start + 4) : p.u16(pitm.start + 4)
    const props = one([...boxes(iprp.start, iprp.end)], 'ipco')
    if (!props) invalid()
    let dimensions = 0, codec = false
    for (const property of boxes(props.start, props.end)) {
      if (property.kind === 'ispe') {
        if (property.end - property.start !== 12 || p.u32(property.start)) invalid()
        budget.add(p.u32(property.start + 4), p.u32(property.start + 8))
        dimensions++
      } else if (property.kind === 'av1C') {
        if (property.end - property.start < 4 || p.u8(property.start) !== 0x81) invalid()
        codec = true
      }
    }
    if (!dimensions || !codec) invalid()
    p.range(iloc.start, 8, iloc.end)
    const version = p.u8(iloc.start)
    if (version > 2) invalid()
    const offsetSize = p.u8(iloc.start + 4) >>> 4, lengthSize = p.u8(iloc.start + 4) & 15
    const baseSize = p.u8(iloc.start + 5) >>> 4, indexSize = version ? p.u8(iloc.start + 5) & 15 : 0
    if (![offsetSize, lengthSize, baseSize, indexSize].every(n => n <= 8)) invalid()
    let i = iloc.start + 6
    function int(n: number) {
      p.range(i, n, iloc!.end)
      let value = 0
      for (let k = 0; k < n; k++) value = value * 256 + p.u8(i++)
      if (!Number.isSafeInteger(value)) invalid()
      return value
    }
    const count = int(version === 2 ? 4 : 2)
    const ids = new Set<number>()
    for (let index = 0; index < count; index++) {
      p.entry()
      const id = int(version === 2 ? 4 : 2), method = version ? int(2) : 0
      if (ids.has(id) || method > 1 || int(2)) invalid()
      ids.add(id)
      const base = int(baseSize), extents = int(2)
      for (let k = 0; k < extents; k++) {
        p.entry()
        int(indexSize)
        const offset = base + int(offsetSize), length = int(lengthSize)
        const areas = method === 0 ? mdat : idat ? [idat] : []
        const valid = areas.some(area => {
          const begin = method ? area.start + offset : offset
          return begin >= area.start && begin < area.end && (!length || begin + length <= area.end)
        })
        if (!valid) invalid()
        if (id === primary) coded = true
      }
    }
    if (i !== iloc.end || !coded) invalid()
  }
  if (moov) {
    let sequences = 0
    for (const track of boxes(moov.start, moov.end)) {
      if (track.kind !== 'trak') continue
      const mdia = one([...boxes(track.start, track.end)], 'mdia')
      if (!mdia) invalid()
      const minf = one([...boxes(mdia.start, mdia.end)], 'minf')
      if (!minf) invalid()
      const stbl = one([...boxes(minf.start, minf.end)], 'stbl')
      if (!stbl) invalid()
      const tables = [...boxes(stbl.start, stbl.end)]
      const desc = one(tables, 'stsd'), size = one(tables, 'stsz'), compact = one(tables, 'stz2')
      if (!desc || (!size && !compact) || (size && compact)) invalid()
      const sampleTable = (size ?? compact)!
      p.range(sampleTable.start, 12, sampleTable.end)
      p.range(desc.start, 8, desc.end)
      const frames = p.u32(sampleTable.start + 8)
      if (!frames) invalid()
      if (frames > NOTE_BUNDLE_RASTER_LIMITS.frames) limit()
      const entrySize = size ? p.u32(size.start + 4) : p.u8(compact!.start + 7)
      const tableSize = size ? (entrySize ? 0 : frames * 4) : Math.ceil(frames * entrySize / 8)
      if ((!size && ![4, 8, 16].includes(entrySize)) || sampleTable.end - sampleTable.start !== 12 + tableSize) invalid()
      let codedBytes = 0
      for (let j = 0; j < frames; j++) {
        const offsets = sampleTable.start + 12
        const bytes = size ? (entrySize || p.u32(offsets + 4 * j))
          : entrySize === 16 ? p.u16(offsets + 2 * j)
          : entrySize === 8 ? p.u8(offsets + j)
          : (p.u8(offsets + (j >> 1)) >> ((j & 1) ? 0 : 4)) & 15
        if (!bytes || (codedBytes += bytes) > mediaBytes) invalid()
      }
      const descriptions = [...boxes(desc.start + 8, desc.end)]
      if (p.u32(desc.start + 4) !== descriptions.length) invalid()
      for (const item of descriptions) if (item.kind === 'av01') {
        p.range(item.start, 78, item.end)
        const config = one([...boxes(item.start + 78, item.end)], 'av1C')
        if (!config || config.end - config.start < 4 || p.u8(config.start) !== 0x81) invalid()
        budget.add(p.u16(item.start + 24), p.u16(item.start + 26), frames)
        sequences++
      }
    }
    if (!sequences || !mdat.length) invalid()
    coded = true
  }
  if (!coded || (p.str(ftyp.start, 4) === 'avis' && !moov)) invalid()
}

/** Bundle-only validation. Keeps the original bytes and does not render or reencode them.
 * PNG also checks the zlib stream, exact scanline shape and filter bytes.
 * GIF checks bounded LZW index production. JPEG/WebP/AVIF checks are structural, not pixel/codec decoding. */
export async function validateNoteBundleRaster(
  bytes: Uint8Array, mime: string, requestSignal: AbortSignal, budget: NoteBundleRasterBudget,
) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(NOTE_BUNDLE_RASTER_LIMITS.verificationMs)])
  signal.throwIfAborted()
  if (bytes.length > NOTE_IMAGE_UPLOAD_MAX_BYTES) limit()
  if (detectNoteImageFormat(bytes)?.mimeType !== mime) invalid()
  const p = new ImageBytes(bytes, signal)
  const frames = new FrameBudget(budget)
  switch (mime) {
    case 'image/png': await png(p, frames); break
    case 'image/jpeg': jpeg(p, frames); break
    case 'image/gif': gif(p, frames); break
    case 'image/webp': webp(p, frames); break
    case 'image/avif': avif(p, frames); break
    default: invalid()
  }
  signal.throwIfAborted()
}
