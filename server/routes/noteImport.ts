import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { NOTE_IMPORT_LIMITS, type NoteImportStrategy } from '../../shared/noteImportProtocol.js'
import { withVaultStructureLock } from '../documentWriteLock.js'
import { getIndex } from '../linkIndex.js'
import { readPendingNoteBatch } from '../noteBatchSourceProof.js'
import { NoteImportError, planNoteImport, validateNoteImportInput } from '../noteImportPlan.js'
import { executeNoteBundle, executeNoteImport, readBundleImportReceipt, readNoteImportReceipt } from '../noteImportTransaction.js'
import { hasPendingNoteImport, isPendingNoteImportPath } from '../noteImportJournalRead.js'
import { inspectFolderBundle } from '../folderBundleInventory.js'
import { readPortableBundle } from '../noteBundleManifest.js'
import { analyzeNoteBundleGraph } from '../noteBundleGraph.js'
import { planNoteBundle } from '../noteBundlePlan.js'
import { NOTE_BUNDLE_LIMITS, NoteBundleValidationError } from '../noteBundleZip.js'
import { readBoundedBody } from '../apiBody.js'
import { ApiRequestError } from '../apiErrors.js'
import { listVaultNotePaths } from '../tree.js'
import { invalidateDefaultAttachmentCatalog } from '../attachments/routes.js'
import { CONTENT_DIR } from '../paths.js'
import { withVaultMutation } from '../vaultMutation.js'
import { bad, metadataDb } from './shared.js'

type Env = { Variables: { authSessionId: number } }
const routes = new Hono<Env>()
const secret = randomBytes(32)
const activeRequests = new Set<string>()
const tokenPattern = /^(\d{13})\.([\da-f-]{36})\.([\da-f]{64})\.([\da-f]{64})$/u

function sign(value: string, session: number, root: string): Buffer {
  return createHmac('sha256', secret).update(JSON.stringify([value, session, root])).digest()
}
function previewToken(revision: string, session: number, root: string, nonce = randomUUID() as string): string {
  const value = [Date.now() + NOTE_IMPORT_LIMITS.previewMs, nonce, revision].join('.')
  return value + '.' + sign(value, session, root).toString('hex')
}
function expectedRevision(token: string, session: number, root: string): string {
  const match = tokenPattern.exec(token)
  if (!match || Number(match[1]) <= Date.now()
    || !timingSafeEqual(sign(token.slice(0, -65), session, root), Buffer.from(match[4]!, 'hex'))) {
    throw new NoteImportError('stale', 409)
  }
  return match[3]!
}

async function withImportUploadSlot(c: Parameters<typeof bad>[0], next: () => Promise<void>) {
  const root = CONTENT_DIR
  if (activeRequests.has(root)) return bad(c, 'Another import request is in progress', 409, 'busy')
  activeRequests.add(root)
  try { await next() } finally { activeRequests.delete(root) }
}
routes.use('/api/note-import/*', withImportUploadSlot)
routes.use('/api/note-folder-export/validate', withImportUploadSlot)
routes.use('/api/note-bundle-export/validate', withImportUploadSlot)

const markdownBodyLimit = bodyLimit({
  maxSize: NOTE_IMPORT_LIMITS.totalBytes + 128 * 1024,
  onError: c => bad(c, 'Markdown import exceeds upload limits', 413, 'resource-limit'),
})
routes.use('/api/note-import/preview', markdownBodyLimit)
routes.use('/api/note-import/apply', markdownBodyLimit)

async function upload(request: Request) {
  // FormData retains unmodified names in a separate JSON field because
  // multipart implementations may normalize Content-Disposition filenames.
  if (!/^multipart\/form-data;/iu.test(request.headers.get('content-type') ?? '')) {
    throw new NoteImportError('invalid-request', 415)
  }
  const form = await request.formData().catch(() => null)
  const fields = form?.getAll('manifest')
  const manifest = fields?.length === 1 && typeof fields[0] === 'string' && fields[0].length <= 20_000
    ? JSON.parse(fields[0]) as { folder?: unknown; strategy?: unknown; names?: unknown; token?: unknown } | null
    : null
  const files = form?.getAll('file') ?? []
  if (!manifest || typeof manifest.folder !== 'string'
    || (manifest.strategy !== 'keep-both' && manifest.strategy !== 'skip')
    || !Array.isArray(manifest.names) || manifest.names.length !== files.length
    || manifest.names.some(name => typeof name !== 'string')) throw new NoteImportError('invalid-request')
  if (!files.length || files.length > NOTE_IMPORT_LIMITS.files
    || files.reduce((size, file) => size + (typeof file === 'string' ? 0 : file.size), 0) > NOTE_IMPORT_LIMITS.totalBytes) {
    throw new NoteImportError('resource-limit', 413)
  }
  const names = manifest.names as string[]
  const input = []
  for (const [index, file] of files.entries()) {
    request.signal.throwIfAborted()
    if (typeof file === 'string') throw new NoteImportError('invalid-request')
    if (file.size > NOTE_IMPORT_LIMITS.fileBytes) throw new NoteImportError('resource-limit', 413)
    input.push({ name: names[index]!, bytes: new Uint8Array(await file.arrayBuffer()) })
  }
  return { folder: manifest.folder, strategy: manifest.strategy as NoteImportStrategy, token: manifest.token, input }
}

function failure(c: Parameters<typeof bad>[0], error: unknown) {
  if (error instanceof NoteImportError) return bad(c, error.code, error.status, error.code)
  if (error instanceof SyntaxError) return bad(c, 'Invalid Markdown import request', 422, 'invalid-request')
  return bad(c, 'Markdown import could not be completed', 500, 'write-failed')
}

routes.post('/api/note-import/preview', async (c) => {
  const session = c.get('authSessionId')
  if (session === undefined) return bad(c, 'Authentication required', 401)
  try {
    const root = CONTENT_DIR
    const data = await upload(c.req.raw)
    const db = metadataDb()
    if (isPendingNoteImportPath(db, data.folder)) throw new NoteImportError('recovery-required', 409)
    const plan = await planNoteImport(root, db, data.folder, data.strategy, data.input, c.req.raw.signal)
    const valid = !plan.preview.entries.some(entry => entry.issue)
    return c.json({ ...plan.preview, token: valid ? previewToken(plan.revision, session, root) : null })
  } catch (error) { return failure(c, error) }
})

routes.post('/api/note-import/apply', async (c) => {
  const session = c.get('authSessionId')
  if (session === undefined) return bad(c, 'Authentication required', 401)
  try {
    const root = CONTENT_DIR
    const data = await upload(c.req.raw)
    const token = data.token
    if (typeof token !== 'string' || !tokenPattern.test(token)) throw new NoteImportError('stale', 409)
    const db = metadataDb()
    const receipt = readNoteImportReceipt(db, token, session)
    if (receipt) return c.json(receipt)
    const revision = expectedRevision(token, session, root)
    const deadline = Date.now() + NOTE_IMPORT_LIMITS.executionMs
    const result = await withVaultMutation(root, () => withVaultStructureLock(async () => {
      c.req.raw.signal.throwIfAborted()
      const replay = readNoteImportReceipt(db, token, session)
      if (replay) return replay
      if (readPendingNoteBatch(db) || hasPendingNoteImport(db)) throw new NoteImportError('recovery-required', 409)
      const plan = await planNoteImport(root, db, data.folder, data.strategy, data.input, c.req.raw.signal)
      if (plan.revision !== revision || plan.preview.entries.some(entry => entry.issue)) throw new NoteImportError('stale', 409)
      // After the first durable intent, the server owns completion even if
      // the original HTTP connection disappears.
      const committed = await executeNoteImport(root, db, plan, token, session, deadline)
      if (committed.paths.length) {
        try {
          const index = await getIndex()
          index.applyNoteImport(plan.drafts.flatMap(({ entry, raw }) =>
            entry.path && entry.title ? [{ path: entry.path, raw, title: entry.title }] : []))
        } catch { /* The committed import is authoritative. A cold rebuild repairs the derived index. */ }
      }
      return committed
    }))
    return c.json(result)
  } catch (error) { return failure(c, error) }
})

async function bundleUpload(request: Request) {
  const contentType = request.headers.get('content-type')
  if (!contentType || !/^multipart\/form-data;/iu.test(contentType)) throw new NoteImportError('invalid-request', 415)
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(NOTE_BUNDLE_LIMITS.verificationMs)])
  const body = await readBoundedBody(request, NOTE_BUNDLE_LIMITS.zipBytes + 128 * 1024, 'resource-limit',
    'Bundle upload exceeds limits', signal)
  const form = await new Response(body as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': contentType } }).formData()
    .catch(() => null)
  const batches = form?.getAll('manifest')
  const selected = form?.getAll('file')
  if (!batches || batches.length !== 1 || typeof batches[0] !== 'string' || batches[0].length > 4096
    || !selected || selected.length !== 1 || typeof selected[0] === 'string' || [...form!.keys()].length !== 2) {
    throw new NoteImportError('invalid-request')
  }
  const data = JSON.parse(batches[0]) as { folder?: unknown; strategy?: unknown; names?: unknown; token?: unknown } | null
  if (!data || typeof data.folder !== 'string' || (data.strategy !== 'skip' && data.strategy !== 'keep-both')
    || !Array.isArray(data.names) || data.names.length !== 1 || typeof data.names[0] !== 'string'
    || data.names[0].length > 255 || !/\.zip$/iu.test(data.names[0])) throw new NoteImportError('invalid-request')
  const zip = selected[0]!
  if (zip.size > NOTE_BUNDLE_LIMITS.zipBytes) throw new NoteImportError('resource-limit', 413)
  return { folder: data.folder, strategy: data.strategy as NoteImportStrategy, token: data.token,
    bytes: new Uint8Array(await zip.arrayBuffer()) }
}

function bundleFailure(c: Parameters<typeof bad>[0], error: unknown) {
  if (error instanceof NoteBundleValidationError) {
    const status = error.code === 'resource-limit' ? 413 : 422
    if (!error.details) return bad(c, error.code, status, error.code)
    c.header('Cache-Control', 'no-store')
    return c.json({ error: error.code, code: error.code, details: error.details }, status)
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') return bad(c, 'Bundle verification timed out', 503, 'execution-limit')
  if (error instanceof ApiRequestError) return bad(c, error.message, error.status as 400, error.code)
  return failure(c, error)
}

routes.get('/api/note-folder-export/inventory', async c => {
  if (c.get('authSessionId') === undefined) return bad(c, 'Authentication required', 401)
  c.header('Cache-Control', 'no-store')
  try {
    const result = await inspectFolderBundle(CONTENT_DIR, metadataDb(), c.req.query('folder') ?? '', c.req.raw.signal)
    const expected = c.req.query('verify')
    if (expected === undefined) return c.json(result)
    return expected === result.revision ? c.body(null, 204) : bad(c, 'Folder changed', 409, 'resource-changed')
  } catch (error) { return bundleFailure(c, error) }
})

async function validatePortableExport(c: Parameters<typeof bad>[0], requireFolder: boolean) {
  c.header('Cache-Control', 'no-store')
  if (c.get('authSessionId') === undefined) return bad(c, 'Authentication required', 401)
  try {
    if (c.req.header('content-type') !== 'application/zip') throw new NoteImportError('invalid-request', 415)
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(NOTE_BUNDLE_LIMITS.verificationMs)])
    const bytes = await readBoundedBody(c.req.raw, NOTE_BUNDLE_LIMITS.zipBytes, 'resource-limit', 'Folder Bundle exceeds upload limits', signal)
    const bundle = await readPortableBundle(bytes, signal)
    if (requireFolder && !bundle.project) throw new NoteBundleValidationError('invalid-bundle-manifest')
    await analyzeNoteBundleGraph(bundle, signal)
    return c.body(null, 204)
  } catch (error) {
    if (c.req.raw.signal.aborted) return bad(c, 'Bundle verification cancelled', 499, 'cancelled')
    return bundleFailure(c, error)
  }
}
routes.post('/api/note-bundle-export/validate', c => validatePortableExport(c, false))
routes.post('/api/note-folder-export/validate', c => validatePortableExport(c, true))

routes.post('/api/note-import/bundle-preview', async c => {
  const session = c.get('authSessionId')
  if (session === undefined) return bad(c, 'Authentication required', 401)
  try {
    const input = await bundleUpload(c.req.raw)
    const seed = randomUUID()
    const signal = c.req.raw.signal
    const db = metadataDb()
    if (isPendingNoteImportPath(db, input.folder)) throw new NoteImportError('recovery-required', 409)
    const plan = await planNoteBundle(CONTENT_DIR, db, input.folder, input.strategy, input.bytes, seed,
      await listVaultNotePaths(CONTENT_DIR, signal, db), signal)
    return c.json({ ...plan.preview, token: previewToken(plan.revision, session, CONTENT_DIR, seed) })
  } catch (error) { return bundleFailure(c, error) }
})

routes.post('/api/note-import/bundle-apply', async c => {
  const session = c.get('authSessionId')
  if (session === undefined) return bad(c, 'Authentication required', 401)
  try {
    const input = await bundleUpload(c.req.raw)
    const token = input.token
    if (typeof token !== 'string' || !tokenPattern.test(token)) throw new NoteImportError('stale', 409)
    const db = metadataDb()
    const stored = readBundleImportReceipt(db, token, session, input.bytes, input.folder, input.strategy)
    if (stored) return c.json(stored)
    const revision = expectedRevision(token, session, CONTENT_DIR)
    const signal = c.req.raw.signal
    const result = await withVaultMutation(CONTENT_DIR, () => withVaultStructureLock(async () => {
      signal.throwIfAborted()
      if (readPendingNoteBatch(db) || hasPendingNoteImport(db)) throw new NoteImportError('recovery-required', 409)
      const plan = await planNoteBundle(CONTENT_DIR, db, input.folder, input.strategy, input.bytes, token.split('.')[1]!,
        await listVaultNotePaths(CONTENT_DIR, signal, db), signal)
      if (revision !== plan.revision) throw new NoteImportError('stale', 409)
      const committed = await executeNoteBundle(CONTENT_DIR, db, plan, token, session, Date.now() + NOTE_IMPORT_LIMITS.executionMs)
      if (committed.paths.length || committed.projectFolder) {
        invalidateDefaultAttachmentCatalog()
        try {
          const index = await getIndex()
          index.applyNoteImport([...plan.results.values()].flatMap(file => file.raw === undefined ? [] : [{
            path: file.path.slice(0, -3), raw: file.raw,
            title: file.metadata?.title ?? validateNoteImportInput({ name: file.path.split('/').at(-1)!, bytes: file.bytes }).metadata!.title,
          }]))
        } catch { /* A cold rebuild repairs derived state. */ }
      }
      return committed
    }))
    return c.json(result)
  } catch (error) { return bundleFailure(c, error) }
})

export default routes
