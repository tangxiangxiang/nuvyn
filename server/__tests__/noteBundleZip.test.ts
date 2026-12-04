import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createMarkdownBundleZip } from '../../src/lib/markdownBundleZip'
import { NOTE_BUNDLE_LIMITS, readNoteBundleZip } from '../noteBundleZip'

const active = () => new AbortController().signal
const bytes = new TextEncoder().encode('a short, ordinary Markdown note\n')
const fixture = () => createMarkdownBundleZip(new Map([['vault/note.md', bytes]]), active())
const viewOf = (zip: Uint8Array) => new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
function headers(zip: Uint8Array) {
  const view = viewOf(zip)
  const central = view.getUint32(zip.length - 6, true)
  const data = 30 + view.getUint16(26, true)
  const descriptor = data + view.getUint32(central + 20, true)
  return { view, central, data, descriptor }
}

describe('Note Bundle ZIP parser', () => {
  it('reads a production compressed entry with a data descriptor', async () => {
    expect(await readNoteBundleZip(await fixture(), active())).toEqual(new Map([['vault/note.md', bytes]]))
  })

  it.each([
    ['different local filename', ({ data }: ReturnType<typeof headers>, zip: Uint8Array) => { zip[data - 1] = 120 }],
    ['inconsistent checksum', ({ view, central, descriptor }: ReturnType<typeof headers>) => {
      view.setUint32(central + 16, 0, true)
      view.setUint32(descriptor + 4, 0, true)
    }],
    ['bad compressed data', ({ data }: ReturnType<typeof headers>, zip: Uint8Array) => { zip[data] = 0x07 }],
    ['unsupported compression', ({ view, central }: ReturnType<typeof headers>) => {
      view.setUint16(8, 99, true)
      view.setUint16(central + 10, 99, true)
    }],
    ['nonregular symbolic-link entry type', ({ view, central }: ReturnType<typeof headers>) => {
      view.setUint32(central + 38, 0o120777 << 16, true)
    }],
  ] as const)('rejects a %s', async (_name, change) => {
    const zip = await fixture()
    change(headers(zip), zip)
    await expect(readNoteBundleZip(zip, active())).rejects.toMatchObject({ code: 'invalid-bundle-zip' })
  })

  it.each([
    ['Unicode canonical collision', ['vault/café.md', 'vault/cafe\u0301.md']],
    ['file/directory prefix collision', ['vault/section.md', 'vault/section.md/child.md']],
    ['noncanonical relative segments', ['vault/topic/../note.md']],
  ])('rejects %s during header inspection', async (_label, names) => {
    const zip = zipSync(Object.fromEntries(names.map(name => [name, bytes])))
    await expect(readNoteBundleZip(zip, active())).rejects.toMatchObject({ code: 'invalid-bundle-path' })
  })

  it('rejects two Central Directory entries with the same normalized name', async () => {
    const zip = zipSync({ 'vault/a.md': bytes, 'vault/b.md': bytes })
    const view = viewOf(zip)
    const central = view.getUint32(zip.length - 6, true)
    const second = central + 46 + 'vault/a.md'.length
    zip[second + 46 + 'vault/'.length] = 'a'.charCodeAt(0)
    await expect(readNoteBundleZip(zip, active())).rejects.toMatchObject({ code: 'invalid-bundle-path' })
  })

  it.each([1, NOTE_BUNDLE_LIMITS.entryBytes + 1])('rejects incorrect declared output size %s without large fixtures', async size => {
    const zip = await fixture()
    const { view, central, descriptor } = headers(zip)
    view.setUint32(central + 24, size, true)
    view.setUint32(descriptor + 12, size, true)
    await expect(readNoteBundleZip(zip, active())).rejects.toMatchObject({ code: 'resource-limit' })
  })

  it('propagates cancellation while a bounded deflate entry is being read', async () => {
    const zip = await fixture()
    const controller = new AbortController()
    const verification = readNoteBundleZip(zip, controller.signal)
    controller.abort()
    await expect(verification).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('preserves the verification deadline reason without sleeping for the production timeout', async () => {
    const zip = await fixture()
    const controller = new AbortController()
    const verification = readNoteBundleZip(zip, controller.signal)
    controller.abort(new DOMException('validation period elapsed', 'TimeoutError'))
    await expect(verification).rejects.toMatchObject({ name: 'TimeoutError' })
  })
})
