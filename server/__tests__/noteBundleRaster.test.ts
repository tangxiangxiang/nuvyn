import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import Database from 'better-sqlite3'
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildMarkdownBundle } from '../../src/lib/markdownBundle'
import { analyzeNoteBundleGraph } from '../noteBundleGraph'
import { readNoteBundle } from '../noteBundleManifest'
import { planNoteBundle } from '../noteBundlePlan'
import { noteBundleRasterBudget, NOTE_BUNDLE_RASTER_LIMITS, validateNoteBundleRaster } from '../noteBundleRaster'

// Tiny synthetic solid/gradient images made by ImageMagick and FFmpeg.
const samples = {
  png: ['image/png', 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC'],
  jpg: ['image/jpeg', '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAACAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAGCf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AD3VTB3/2Q=='],
  gif: ['image/gif', 'R0lGODlhAwACAPAAAAAA/wAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAwACAAACAoRfACH5BAAAAAAALAAAAAADAAIAgP8AAAAAAAIChF8AOw=='],
  webp: ['image/webp', 'UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoDAAIAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA=='],
  avif: ['image/avif', 'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAgAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAEAAAABAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAobWRhdAoJAAAAAI+f/zAIMhMQAMAAAAKAAAAAsBNRPxROfLRg'],
} as const

const signal = () => new AbortController().signal
const asset = 'attachments/photo.png'
const bundleAsset = 'vault/' + asset
const pngSig = Buffer.from('89504e470d0a1a0a', 'hex')
const png = Buffer.from(samples.png[1], 'base64')

function chunk(code: string, contents: Buffer) {
  const result = Buffer.alloc(12 + contents.length)
  result.writeUInt32BE(contents.length)
  result.write(code, 4, 'ascii')
  contents.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, result.length - 4)), result.length - 4)
  return result
}
function rgbaPng(width: number, height: number, data: Buffer) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([pngSig, chunk('IHDR', ihdr), chunk('IDAT', data), chunk('IEND', Buffer.alloc(0))])
}

async function exported(raw: string, bytes: Uint8Array) {
  return (await buildMarkdownBundle({ path: 'inbox/raster', title: 'Raster', filename: 'raster.md', raw }, {
    notePaths: ['inbox/raster'],
    read: async () => ({ content: bytes, verify: async () => true }),
    board: async () => { throw Error('no Board') },
  }, signal())).zip
}

describe('Bundle raster validation', () => {
  it.each(Object.entries(samples))('accepts a real %s image and rejects signature-only and truncated content', async (extension, [mime, base64]) => {
    const image = Buffer.from(base64, 'base64')
    const original = Buffer.from(image)
    await validateNoteBundleRaster(image, mime, signal(), noteBundleRasterBudget())
    expect(image).toEqual(original)
    const length = extension === 'avif' || extension === 'webp' ? 12 : extension === 'gif' ? 6 : extension === 'png' ? 8 : 3
    for (const wrong of [image.subarray(0, length), image.subarray(0, image.length - 1)]) {
      await expect(validateNoteBundleRaster(wrong, mime, signal(), noteBundleRasterBudget()))
        .rejects.toMatchObject({ code: 'invalid-bundle-image' })
    }
  })


  it.each([
    ['animated AVIF', 'image/avif', 'AAAALGZ0eXBhdmlzAAAAAGF2aXNhdmlmbXNmMWlzbzhtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAA+gAAABGAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAIAAAACAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAK7bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAkd0cmFrAAAAaHRraGQBAAADAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAf/////////8AAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAgAAAAIAAAAAAAkZWR0cwAAABxlbHN0AAAAAQAAAAEAAAPoAAAAAAABAAAAAAGzbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAAL2hkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAABQaWN0dXJlSGFuZGxlcgAAAAFcbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAABHHN0YmwAAACcc3RzZAAAAAAAAAABAAAAjGF2MDEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAACAAIAEgAAABIAAAAAAAAAAEYTGF2YzYxLjE5LjEwMSBsaWJhb20tYXYxAAAAAAAAAAAY//8AAAAMYXYxQ4EADAAAAAAKZmllbAEAAAAAEHBhc3AAAAABAAAAAQAAABBjY3N0AAAAAHwAAAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAIAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAAAgAAAAEAAAAcc3RzegAAAAAAAAAAAAAAAgAAAEYAAAAiAAAAFHN0Y28AAAAAAAAAAQAAA+gAAABwbWRhdAoJAAAAARfn/8wCMjkQAL8AAAJNFACgrYBQV8tk2+/yv20U5TP5+MdQsB3CLnVqHHaHcf5Di4TT0ylBhEgFNxT2oezi03AyIDADwIAAAAbAAAACiisAgAAedBHifZdDNrr3Bzk3+Jug'],
    ['animated WebP', 'image/webp', 'UklGRsAAAABXRUJQVlA4WAoAAAACAAAAAwAAAwAAQU5JTQYAAAD/////AABBTk1GRAAAAAAAAAAAAAMAAAMAAHgAAAJWUDggLAAAAJABAJ0BKgQABAACADQloAJ0ugADmAD++ZNv/5Af/5Af/5Af/yA/4hd7IDAAQU5NRkgAAAAAAAAAAAADAAADAAB4AAAAVlA4IDAAAADUAQCdASoEAAQAAAA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA='],
  ])('validates and accounts for %s animation', async (_name, mime, base64) => {
    const budget = noteBundleRasterBudget()
    await validateNoteBundleRaster(Buffer.from(base64, 'base64'), mime, signal(), budget)
    expect(NOTE_BUNDLE_RASTER_LIMITS.bundlePixels - budget.remainingPixels)
      .toBe(mime === 'image/avif' ? 3 * 8 * 8 : 2 * 4 * 4)
  })

  it('rejects a correct-container PNG with invalid zlib, invalid filter, or short scanline', async () => {
    for (const body of [Buffer.from([0, 0, 0]), deflateSync(Buffer.from([5, 0, 0, 0, 0])), deflateSync(Buffer.from([0, 0]))]) {
      await expect(validateNoteBundleRaster(rgbaPng(1, 1, body), 'image/png', signal(), noteBundleRasterBudget()))
        .rejects.toMatchObject({ code: 'invalid-bundle-image' })
    }
  })

  it('enforces dimensions, GIF frame budget, AVIF extent bounds, and a shared package pixel budget', async () => {
    const oversized = rgbaPng(NOTE_BUNDLE_RASTER_LIMITS.side + 1, 1, Buffer.alloc(0))
    await expect(validateNoteBundleRaster(oversized, 'image/png', signal(), noteBundleRasterBudget())).rejects.toMatchObject({ code: 'resource-limit' })
    const extreme = rgbaPng(NOTE_BUNDLE_RASTER_LIMITS.aspectRatio + 1, 1, Buffer.alloc(0))
    await expect(validateNoteBundleRaster(extreme, 'image/png', signal(), noteBundleRasterBudget())).rejects.toMatchObject({ code: 'resource-limit' })
    const gif = Buffer.from(samples.gif[1], 'base64')
    const firstImage = gif.indexOf(0x2c), secondImage = gif.indexOf(0x2c, firstImage + 1)
    const excess = Buffer.concat([gif.subarray(0, firstImage), ...Array(257).fill(gif.subarray(secondImage, -1)), gif.subarray(-1)])
    await expect(validateNoteBundleRaster(excess, 'image/gif', signal(), noteBundleRasterBudget())).rejects.toMatchObject({ code: 'resource-limit' })
    const avif = Buffer.from(samples.avif[1], 'base64')
    const iloc = avif.indexOf('iloc')
    avif.writeUInt32BE(avif.length + 1, iloc + 18)
    await expect(validateNoteBundleRaster(avif, 'image/avif', signal(), noteBundleRasterBudget())).rejects.toMatchObject({ code: 'invalid-bundle-image' })
    const budget = { remainingPixels: 11 }
    await validateNoteBundleRaster(png, 'image/png', signal(), budget)
    await expect(validateNoteBundleRaster(png, 'image/png', signal(), budget)).rejects.toMatchObject({ code: 'resource-limit' })
  })

  it('honors request cancellation during PNG inflate', async () => {
    const controller = new AbortController()
    const run = validateNoteBundleRaster(png, 'image/png', controller.signal, noteBundleRasterBudget())
    controller.abort(new DOMException('cancelled', 'AbortError'))
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('honors verification deadlines instead of consuming more raster data', async () => {
    const deadline = AbortSignal.timeout(0)
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    await expect(validateNoteBundleRaster(png, 'image/png', deadline, noteBundleRasterBudget()))
      .rejects.toMatchObject({ name: 'TimeoutError' })
  })

  it('rejects invalid raster with matching manifest hash before creating any Vault entries', async () => {
    const files = unzipSync(await exported('![Photo](@/' + asset + ')', png))
    const invalid = rgbaPng(1, 1, deflateSync(Buffer.from([0, 0])))
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']))
    const item = manifest.resources.find((row: { bundlePath: string }) => row.bundlePath === bundleAsset)
    item.bytes = invalid.length
    item.sha256 = createHash('sha256').update(invalid).digest('hex')
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest))
    files[bundleAsset] = invalid
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-invalid-raster-'))
    const db = new Database(':memory:')
    try {
      await fs.mkdir(path.join(root, 'inbox'))
      await expect(planNoteBundle(root, db, 'inbox', 'keep-both', zipSync(files), 'fixture', [], signal()))
        .rejects.toMatchObject({ code: 'invalid-bundle-image' })
      expect(await fs.readdir(root)).toEqual(['inbox'])
      expect(await fs.readdir(path.join(root, 'inbox'))).toEqual([])
    } finally {
      db.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('also verifies raster data URLs independently of archive resources', async () => {
    const invalid = rgbaPng(1, 1, deflateSync(Buffer.from([0, 0])))
    const zip = await exported('![Photo](data:image/png;base64,' + invalid.toString('base64') + ')', png)
    await expect(analyzeNoteBundleGraph(await readNoteBundle(zip, signal()), signal()))
      .rejects.toMatchObject({ code: 'invalid-bundle-image' })
  })
})
