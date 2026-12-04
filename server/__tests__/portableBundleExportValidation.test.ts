import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildFolderBundle, buildMarkdownBundle } from '../../src/lib/markdownBundle'
import app, { __setMetadataDbForTesting } from '../index'
import { readPortableBundle } from '../noteBundleManifest'
import { NOTE_BUNDLE_LIMITS } from '../../shared/noteBundleLimits'
import { analyzeNoteBundleGraph } from '../noteBundleGraph'
import { CONTENT_DIR, setContentDir } from '../paths'
import { closeAuthTestContext, createAuthenticatedTestContext, withAuthCookie } from './helpers/auth'

const origin = 'http://127.0.0.1:3000'
const original = CONTENT_DIR
const endpoint = '/api/note-bundle-export/validate'
const active = () => new AbortController().signal
let root: string
let auth: ReturnType<typeof createAuthenticatedTestContext>

const sources = {
  notePaths: ['inbox/untitled'],
  async read(): Promise<never> { throw Error('No resource read expected') },
  async board(): Promise<never> { throw Error('No Board read expected') },
}
const pack = (raw: string) => buildMarkdownBundle({
  path: 'inbox/untitled', raw, title: 'Draft', filename: 'untitled.md', origin: 'editor',
}, sources, active())

function request(bytes: Uint8Array, authRequired = true, options: { origin?: string | null; url?: string; signal?: AbortSignal; length?: number } = {}) {
  const headers = new Headers({ 'Content-Type': 'application/zip' })
  if (options.origin !== null) headers.set('Origin', options.origin ?? origin)
  if (options.length !== undefined) headers.set('Content-Length', String(options.length))
  const req = new Request(origin + (options.url ?? endpoint), {
    method: 'POST', headers, body: Uint8Array.from(bytes), signal: options.signal,
  })
  return app.fetch(authRequired ? withAuthCookie(auth, req) : req)
}
function gifWithExcessFrames() {
  const gif = Buffer.from('R0lGODlhAwACAPAAAAAA/wAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAwACAAACAoRfACH5BAAAAAAALAAAAAADAAIAgP8AAAAAAAIChF8AOw==', 'base64')
  const first = gif.indexOf(0x2c), second = gif.indexOf(0x2c, first + 1)
  return Buffer.concat([gif.subarray(0, first), ...Array(257).fill(gif.subarray(second, -1)), gif.subarray(-1)])
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'nuvyn-bundle-verify-'))
  setContentDir(root)
  auth = createAuthenticatedTestContext()
  __setMetadataDbForTesting(auth.db)
})
afterEach(async () => {
  __setMetadataDbForTesting(null)
  closeAuthTestContext(auth)
  setContentDir(original)
  await rm(root, { recursive: true, force: true })
})
describe('shared portable Bundle verification endpoint', () => {
  it('validates an editor-only Markdown snapshot and an empty Folder Bundle without writing anything', async () => {
    const note = await pack('# This unsaved editor content never exits the request\n')
    const empty = await buildFolderBundle({
      sourceFolder: 'inbox/project', directories: ['inbox/project'], documents: [],
      excludedFiles: [], resources: [], notePaths: [],
    }, sources, active())
    for (const zip of [note.zip, empty.zip]) expect((await request(zip)).status).toBe(204)
    const old = '/api/note-folder-export/validate'
    expect((await request(empty.zip, true, { url: old })).status).toBe(204)
    expect((await request(note.zip, true, { url: old })).status).toBe(422)
    expect(await readdir(root)).toEqual([])
    for (const table of ['documents', 'note_import_journal', 'note_import_receipts']) {
      expect(auth.db.prepare('SELECT count(*) AS count FROM ' + table).get()).toEqual({ count: 0 })
    }
  })

  it('blocks a standalone-browser build that violates the current importer GIF budget', async () => {
    const gif = gifWithExcessFrames().toString('base64')
    const built = await pack('![Frames](data:image/gif;base64,' + gif + ')\n')
    const archive = await readPortableBundle(built.zip, active())
    await expect(analyzeNoteBundleGraph(archive, active())).rejects.toMatchObject({ code: 'resource-limit' })
    const response = await request(built.zip)
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ code: 'resource-limit' })
    expect(await readdir(root)).toEqual([])
  })

  it('requires authentication and same origin and releases the request slot on cancellation', async () => {
    const { zip } = await pack('# Check Origin\n')
    expect((await request(zip, false)).status).toBe(401)
    expect((await request(zip, true, { origin: null })).status).toBe(403)
    expect((await request(zip, true, { origin: 'https://other.example' })).status).toBe(403)
    const controller = new AbortController()
    controller.abort()
    expect((await request(zip, true, { signal: controller.signal })).status).toBe(499)
    expect((await request(zip)).status).toBe(204)
  })

  it('returns a bounded timeout without keeping the upload slot occupied', async () => {
    const { zip } = await pack('# Validation deadline\n')
    const timer = vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(() =>
      AbortSignal.abort(new DOMException('deadline reached', 'TimeoutError')))
    try {
      const response = await request(zip)
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ code: 'execution-limit' })
    } finally { timer.mockRestore() }
    expect((await request(zip)).status).toBe(204)
  })

  it('rejects a declared body over the archive transport budget before reading ZIP bytes', async () => {
    const response = await request(new Uint8Array([0]), true, { length: NOTE_BUNDLE_LIMITS.zipBytes + 1 })
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ code: 'resource-limit' })
  })
})
