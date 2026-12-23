import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Database as DatabaseT } from 'better-sqlite3'
import { NOTE_IMAGE_UPLOAD_MAX_BYTES } from '../../shared/noteImageProtocol.js'
import { isAssetId } from '../../shared/assetProtocol.js'
import type { AttachmentCleanupPreview, AttachmentStorageBlockReason, AttachmentTrashItem, AttachmentTrashPage } from '../../shared/attachmentProtocol.js'
import { ApiRequestError } from '../apiErrors.js'
import { readSafeRelativeFile, resolveSafeRelativePathDetailed, verifySafePathResolution } from '../paths.js'
import { isPendingNoteImportPath } from '../noteImportJournalRead.js'
import { withVaultMutation } from '../vaultMutation.js'
import { captureDurableDirectoryIdentity, matchesDurableDirectoryIdentity } from '../durableDirectoryIdentity.js'
import { isWindowsDirectorySyncUnsupported } from '../durableDirectorySync.js'
import { recordAttachmentOperation, attachmentFailureCategory, isSafeVaultImageIdentity } from './audit.js'
import { managedNoteImage } from './managedNoteImage.js'
import { BOARD_TRASH_ID_PREFIX, BOARD_TRASH_OWNER, BOARD_TRASH_PURPOSE } from './boardTrash.js'
import { bundleImageRegistration, isBundleImageTrashIdentity, matchesBundleImageRegistration } from '../noteBundleOwnership.js'
import { forgetPurgedVaultAttachment, hasProjectAttachmentReference } from './vaultAttachmentIdentity.js'
import { attachmentVaultKey } from './storageIdentity.js'

export const ATTACHMENT_TRASH_DIRECTORY = '.nuvyn/attachment-trash'
const tokenSecret = randomBytes(32)
const TOKEN_LIFETIME_MS = 60_000

interface Identity {
  vault_key: string
  path: string
  resource_id: string
  mime_type: string
  byte_size: number
  sha256: string
  dev: string
  ino: string
  mtime: string
}
interface TrashRow extends Identity {
  id: string
  recycled_at: number
  restored_at: number | null
  state: 'recycling' | 'trashed' | 'restoring' | 'restored' | 'blocked' | 'purging'
}

function unavailable(): never {
  throw new ApiRequestError('ATTACHMENT_TRASH_CONFLICT', 409, 'Attachment identity or storage changed. Refresh and try again.')
}

class AttachmentStorageBlock extends ApiRequestError {
  readonly reason: AttachmentStorageBlockReason

  constructor(reason: AttachmentStorageBlockReason) {
    super('ATTACHMENT_TRASH_CONFLICT', 409, 'Attachment identity or storage changed. Refresh and try again.')
    this.reason = reason
  }
}

function storageBlockReason(error: unknown): AttachmentStorageBlockReason {
  if (error instanceof AttachmentStorageBlock) return error.reason
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'EROFS': return 'storage-read-only'
    case 'EACCES':
    case 'EPERM': return 'storage-permission'
    default: return 'storage-unavailable'
  }
}

async function inspect(root: string, relativePath: string): Promise<{ bytes: Buffer; dev: string; ino: string; mtime: string; sha256: string } | null> {
  let resolution
  try {
    resolution = await resolveSafeRelativePathDetailed(root, relativePath, { allowMissingFinal: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const bytes = await readSafeRelativeFile(root, relativePath, undefined, { maxBytes: NOTE_IMAGE_UPLOAD_MAX_BYTES })
  if (bytes === null) return null
  if (!Buffer.isBuffer(bytes)) unavailable()
  const stat = await fs.lstat(resolution.absolute, { bigint: true })
  await verifySafePathResolution(resolution)
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== BigInt(bytes.length)) unavailable()
  return { bytes, dev: String(stat.dev), ino: String(stat.ino), mtime: String(stat.mtimeNs), sha256: createHash('sha256').update(bytes).digest('hex') }
}

async function verify(root: string, relativePath: string, row: Identity): Promise<Buffer | null> {
  const observed = await inspect(root, relativePath)
  if (!observed) return null
  if (observed.dev !== row.dev || observed.ino !== row.ino || observed.mtime !== row.mtime
    || observed.bytes.length !== row.byte_size || observed.sha256 !== row.sha256) {
    throw new AttachmentStorageBlock('identity-changed')
  }
  return observed.bytes
}

export type VerifiedNoteImage = Omit<Identity, 'vault_key'>

export async function verifyNoteImageForRegistration(root: string, resourcePath: string): Promise<VerifiedNoteImage> {
  const resource = managedNoteImage(resourcePath)
  if (!resource) unavailable()
  const observed = await inspect(root, resourcePath)
  if (!observed) unavailable()
  return {
    path: resourcePath, resource_id: resource.id, mime_type: resource.mimeType,
    byte_size: observed.bytes.length, sha256: observed.sha256, dev: observed.dev, ino: observed.ino, mtime: observed.mtime,
  }
}

/** For the normal upload or for a coordinator already inside its SQLite transaction. */
export function registerVerifiedNoteImage(db: DatabaseT, root: string, verified: VerifiedNoteImage): void {
  db.prepare(`INSERT INTO note_image_identity (vault_key, path, resource_id, mime_type, byte_size, sha256, dev, ino, mtime)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(attachmentVaultKey(root), verified.path, verified.resource_id, verified.mime_type,
    verified.byte_size, verified.sha256, verified.dev, verified.ino, verified.mtime)
}

/** Called only after the existing authenticated upload has validated and durably created bytes. */
export async function registerNoteImage(db: DatabaseT, root: string, resourcePath: string): Promise<void> {
  registerVerifiedNoteImage(db, root, await verifyNoteImageForRegistration(root, resourcePath))
}

async function syncDirectory(root: string, relativePath: string): Promise<void> {
  const resolution = await resolveSafeRelativePathDetailed(root, relativePath)
  const windowsDevelopment = process.platform === 'win32' && process.env.NODE_ENV === 'development'
  const identity = windowsDevelopment ? await captureDurableDirectoryIdentity(resolution.absolute) : null
  const handle = await fs.open(resolution.absolute, 'r')
  try {
    if (identity && !matchesDurableDirectoryIdentity(await handle.stat({ bigint: true }), identity)) unavailable()
    try {
      await handle.sync()
    } catch (error) {
      const unsupportedOnWindows = isWindowsDirectorySyncUnsupported(error)
      // Vite development on Windows can open an ordinary directory but
      // cannot fsync that handle. Keep file/handle checks and the recovery
      // journal, but do not claim directory durability after power loss.
      // Production, other platforms and real I/O errors stay fail-closed.
      if (!(windowsDevelopment && unsupportedOnWindows)) {
        if (unsupportedOnWindows || ['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          throw new AttachmentStorageBlock('storage-sync-unsupported')
        }
        throw error
      }
    }
    await verifySafePathResolution({ ...resolution, identities: resolution.identities.map((item) => ({ ...item, isFinal: false })) })
    if (identity && !matchesDurableDirectoryIdentity(await fs.lstat(resolution.absolute, { bigint: true }), identity)) unavailable()
  } finally { await handle.close() }
}

async function ensureTrash(root: string, sourcePath: string, requireSourceParent = true): Promise<void> {
  for (const relative of ['.nuvyn', ATTACHMENT_TRASH_DIRECTORY]) {
    // Check parents before mkdir so a replaced .nuvyn cannot redirect creation.
    if (relative.includes('/')) await syncDirectory(root, '.nuvyn')
    else {
      const stat = await fs.lstat(root)
      if (!stat.isDirectory() || stat.isSymbolicLink()) unavailable()
    }
    await fs.mkdir(path.join(root, relative), { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    await syncDirectory(root, relative)
  }
  if (requireSourceParent) {
    const parent = path.posix.dirname(sourcePath)
    const source = await resolveSafeRelativePathDetailed(root, parent)
    await verifySafePathResolution({ ...source, identities: source.identities.map(item => ({ ...item, isFinal: false })) })
    const [sourceStat, target] = await Promise.all([fs.lstat(source.absolute), fs.lstat(path.join(root, ATTACHMENT_TRASH_DIRECTORY))])
    if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) unavailable()
    if (sourceStat.dev !== target.dev) throw new AttachmentStorageBlock('storage-cross-device')
    await syncDirectory(root, parent)
  }
  await syncDirectory(root, '.nuvyn')
}

function trashPath(row: TrashRow): string {
  if (!isAssetId(row.id) || (!managedNoteImage(row.path) && !isBundleImageTrashIdentity(row))) unavailable()
  return `${ATTACHMENT_TRASH_DIRECTORY}/${row.id}${path.posix.extname(row.path)}`
}

type TrashDisplayRow = Pick<TrashRow, 'id' | 'path' | 'resource_id' | 'mime_type' | 'byte_size' | 'sha256' | 'recycled_at' | 'state'>
function publicRow(row: TrashDisplayRow): AttachmentTrashItem {
  if (row.state === 'restored') unavailable()
  return { id: row.id, path: row.path, resourceId: row.resource_id, mimeType: row.mime_type,
    byteSize: row.byte_size, sha256: row.sha256, recycledAt: row.recycled_at, state: row.state }
}

const RECYCLED_TRASH = `
  WITH recycled AS (
    SELECT id, path, resource_id, mime_type, byte_size, sha256, recycled_at, state, NULL AS kind
    FROM attachment_trash WHERE vault_key = @vaultKey AND state != 'restored'
    UNION ALL
    SELECT @prefix || ar.owner_id, a.id, a.id, a.mime_type, a.byte_size, a.sha256, ar.created_at, 'trashed', 'board-asset'
    FROM asset_references ar JOIN assets a ON a.id = ar.asset_id
    WHERE ar.owner_type = @owner AND ar.purpose = @purpose
  )
`

export class AttachmentTrash {
  readonly db: DatabaseT
  readonly root: string

  constructor(db: DatabaseT, root: string) { this.db = db; this.root = root }

  private async durable<T>(operation: () => Promise<T>): Promise<T> {
    const previous = Number(this.db.pragma('synchronous', { simple: true }))
    if (previous < 2) this.db.pragma('synchronous = FULL')
    try {
      if (Number(this.db.pragma('synchronous', { simple: true })) < 2) unavailable()
      return await operation()
    } finally {
      if (previous < 2) this.db.pragma(`synchronous = ${previous}`)
    }
  }

  private identity(resourcePath: string): Identity | undefined {
    return this.db.prepare('SELECT * FROM note_image_identity WHERE vault_key = ? AND path = ?').get(attachmentVaultKey(this.root), resourcePath) as Identity | undefined
  }

  private row(id: string): TrashRow {
    if (!isAssetId(id)) unavailable()
    const row = this.db.prepare('SELECT * FROM attachment_trash WHERE vault_key = ? AND id = ?').get(attachmentVaultKey(this.root), id) as TrashRow | undefined
    if (!row) throw new ApiRequestError('ATTACHMENT_TRASH_NOT_FOUND', 404, 'Recycled attachment is unavailable.')
    return row
  }

  private audit(row: Identity, operation: 'attachment-quarantine' | 'attachment-restore' | 'attachment-purge', error?: unknown): void {
    try {
      recordAttachmentOperation(this.db, { operation, resourceType: 'vault-image', resourceId: row.resource_id,
        sourceWorkspace: 'vault-image', sourceResourceId: row.path.length <= 128 && isSafeVaultImageIdentity(row.path) ? row.path : null, targetWorkspace: 'note-library',
        result: error ? 'failure' : 'success', failureCategory: error ? attachmentFailureCategory(error) : null })
    } catch { /* Durable lifecycle records never depend on bounded audit availability. */ }
  }

  supports(resourcePath: string): boolean {
    return !!managedNoteImage(resourcePath) || !!bundleImageRegistration(this.db, resourcePath)
  }

  private bundleRegistrationExists(resourcePath: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM note_bundle_entries WHERE path = ?').get(resourcePath)
  }

  private async verifiedBundleImage(resourcePath: string): Promise<Identity> {
    const registration = bundleImageRegistration(this.db, resourcePath)
    if (!registration) throw new AttachmentStorageBlock('identity-changed')
    const observed = await inspect(this.root, resourcePath)
    if (!observed || observed.sha256 !== registration.sha256 || observed.bytes.length !== registration.byte_size) {
      throw new AttachmentStorageBlock('identity-changed')
    }
    return { vault_key: attachmentVaultKey(this.root), ...registration, dev: observed.dev, ino: observed.ino, mtime: observed.mtime }
  }

  async preview(preview: AttachmentCleanupPreview, sessionId: number, catalogComplete: boolean): Promise<AttachmentCleanupPreview> {
    const result = { ...preview, quarantineAllowed: false }
    if (preview.resource.kind !== 'vault-file' || !this.supports(preview.resource.path)) return { ...result, quarantineReason: 'unsupported' }
    if (!preview.stale && preview.currentFinding === 'in-use') return { ...result, quarantineReason: 'in-use' }
    if (!catalogComplete || preview.stale || preview.currentFinding !== 'no-current-reference'
      || preview.coverage.currentNotes !== 'complete' || preview.coverage.boardReferences !== 'complete' || !preview.snapshotId) {
      return { ...result, quarantineReason: 'index-unverified' }
    }
    try {
      const bundle = !managedNoteImage(preview.resource.path)
      const registered = this.identity(preview.resource.path)
      if (bundle && registered) return { ...result, quarantineReason: 'identity-changed' }
      // Bind legacy images to the inspected generation without inventing upload provenance.
      const row = bundle ? await this.verifiedBundleImage(preview.resource.path)
        : registered ?? { vault_key: attachmentVaultKey(this.root), ...await verifyNoteImageForRegistration(this.root, preview.resource.path) }
      if (hasProjectAttachmentReference(this.db, row)) return { ...result, quarantineReason: 'in-use' }
      if (registered && !await verify(this.root, row.path, row)) return { ...result, quarantineReason: 'identity-changed' }
      await ensureTrash(this.root, row.path)
      const existing = this.db.prepare("SELECT id FROM attachment_trash WHERE vault_key = ? AND path = ? AND state != 'restored'").get(attachmentVaultKey(this.root), row.path)
      if (existing) return { ...result, quarantineReason: 'trash-operation-pending' }
      const payload = Buffer.from(JSON.stringify({ sessionId, snapshot: preview.snapshotId, legacy: !bundle && !registered, row, expires: Date.now() + TOKEN_LIFETIME_MS })).toString('base64url')
      const signature = createHmac('sha256', tokenSecret).update(payload).digest('base64url')
      return { ...result, quarantineAllowed: true, quarantineToken: `${payload}.${signature}`,
        quarantineGeneration: createHash('sha256').update(JSON.stringify(row)).digest('hex') }
    } catch (error) { return { ...result, quarantineReason: storageBlockReason(error) } }
  }

  async quarantine(token: string, sessionId: number, validate: (snapshot: string, resourcePath: string) => Promise<void>): Promise<AttachmentTrashItem> {
    if (typeof token !== 'string' || token.length > 4096) unavailable()
    const parts = token.split('.')
    if (parts.length !== 2) unavailable()
    const [payload, signature] = parts
    if (!payload || !signature) unavailable()
    const expected = createHmac('sha256', tokenSecret).update(payload).digest()
    const supplied = Buffer.from(signature, 'base64url')
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) unavailable()
    let parsed: { sessionId: number; snapshot: string; legacy?: boolean; row: Identity; expires: number }
    try { parsed = JSON.parse(Buffer.from(payload, 'base64url').toString()) } catch { unavailable() }
    if (parsed.sessionId !== sessionId || parsed.expires < Date.now() || parsed.row.vault_key !== attachmentVaultKey(this.root)) unavailable()
    return withVaultMutation(this.root, () => this.durable(async () => {
      this.assertImportDoesNotOwn(parsed.row.path)
      const registered = this.identity(parsed.row.path)
      if (managedNoteImage(parsed.row.path)) {
        if (parsed.legacy ? registered !== undefined : JSON.stringify(registered) !== JSON.stringify(parsed.row)) unavailable()
      } else if (registered || !isBundleImageTrashIdentity(parsed.row) || !matchesBundleImageRegistration(this.db, parsed.row)) unavailable()
      const identity = parsed.row
      try {
        await this.reconcile()
        await validate(parsed.snapshot, identity.path)
        if (hasProjectAttachmentReference(this.db, identity)) unavailable()
        if (!await verify(this.root, identity.path, identity)) unavailable()
        await ensureTrash(this.root, identity.path)
        const row: TrashRow = { ...identity, id: randomUUID(), recycled_at: Date.now(), restored_at: null, state: 'recycling' }
        this.db.prepare(`INSERT INTO attachment_trash (id, vault_key, path, resource_id, mime_type, byte_size, sha256, dev, ino, mtime, recycled_at, state)
          VALUES (@id, @vault_key, @path, @resource_id, @mime_type, @byte_size, @sha256, @dev, @ino, @mtime, @recycled_at, @state)`).run(row)
        await this.finish(row)
        this.audit(identity, 'attachment-quarantine')
        return publicRow(this.row(row.id))
      } catch (error) { this.audit(identity, 'attachment-quarantine', error); throw error }
    }))
  }

  async restore(id: string): Promise<void> {
    return withVaultMutation(this.root, () => this.durable(async () => {
      const row = this.row(id)
      if (row.state === 'restored') return
      this.assertImportDoesNotOwn(row.path)
      try {
        await this.reconcile()
        const current = this.row(id)
        if (current.state === 'restored') return
        if (current.state !== 'trashed') unavailable()
        if (!managedNoteImage(current.path) && (!isBundleImageTrashIdentity(current)
          || this.identity(current.path) || this.bundleRegistrationExists(current.path))) unavailable()
        // Never adopt or overwrite an incumbent, even if its bytes match.
        if (await inspect(this.root, current.path)) unavailable()
        if (!await verify(this.root, trashPath(current), current)) unavailable()
        this.db.prepare("UPDATE attachment_trash SET state = 'restoring' WHERE id = ?").run(id)
        await this.finish({ ...current, state: 'restoring' })
        this.audit(current, 'attachment-restore')
      } catch (error) { this.audit(row, 'attachment-restore', error); throw error }
    }))
  }

  /** Caller holds the instance write fence and Vault mutation lock. */
  async purge(id: string, validate: (resourcePath: string, resourceId: string) => Promise<void>, signal: AbortSignal): Promise<void> {
    await this.durable(async () => {
      const row = this.row(id)
      if (row.state !== 'trashed') {
        throw new ApiRequestError('ATTACHMENT_TRASH_STALE', 409, 'The trash entry is no longer available for deletion.')
      }
      this.assertImportDoesNotOwn(row.path)
      const relative = trashPath(row)
      let claimed = false
      try {
        if (await inspect(this.root, row.path) || !await verify(this.root, relative, row)) unavailable()
        this.assertPurgeRegistration(row)
        await validate(row.path, row.resource_id)
        if (hasProjectAttachmentReference(this.db, row)) unavailable()
        await ensureTrash(this.root, row.path, !!managedNoteImage(row.path))
        // Do not cross the irreversible boundary for a new file generation.
        const target = await resolveSafeRelativePathDetailed(this.root, relative)
        if (await inspect(this.root, row.path) || !await verify(this.root, relative, row)) unavailable()
        await verifySafePathResolution(target)
        signal.throwIfAborted()
        claimed = this.db.prepare("UPDATE attachment_trash SET state = 'purging' WHERE id = ? AND state = 'trashed'").run(id).changes === 1
        if (!claimed) unavailable()
        await fs.unlink(target.absolute)
        await this.finishPurge({ ...row, state: 'purging' })
      } catch (error) {
        this.audit(row, 'attachment-purge', error)
        if (claimed) {
          try {
            // Do not leave a recoverable, unchanged file stuck in a busy state
            // merely because the filesystem refused to unlink it.
            if (await this.recoverPurge({ ...row, state: 'purging' })) return
          } catch {
            throw new ApiRequestError('ATTACHMENT_PURGE_PENDING', 503, 'The attachment cleanup is pending recovery.')
          }
        }
        throw error
      }
    })
  }

  private assertPurgeRegistration(row: TrashRow): void {
    const registered = this.identity(row.path)
    if (!managedNoteImage(row.path) && (registered || !isBundleImageTrashIdentity(row) || this.bundleRegistrationExists(row.path))) unavailable()
    if (registered && (registered.resource_id !== row.resource_id || registered.sha256 !== row.sha256
      || registered.dev !== row.dev || registered.ino !== row.ino || registered.mtime !== row.mtime
      || registered.byte_size !== row.byte_size)) unavailable()
  }

  private async finishPurge(row: TrashRow): Promise<void> {
    this.assertImportDoesNotOwn(row.path)
    this.assertPurgeRegistration(row)
    if (await inspect(this.root, row.path) || await verify(this.root, trashPath(row), row)) unavailable()
    await syncDirectory(this.root, ATTACHMENT_TRASH_DIRECTORY)
    this.db.transaction(() => {
      this.assertPurgeRegistration(row)
      forgetPurgedVaultAttachment(this.db, row)
      this.db.prepare('DELETE FROM note_image_identity WHERE vault_key = ? AND path = ?').run(row.vault_key, row.path)
      const deleted = this.db.prepare("DELETE FROM attachment_trash WHERE id = ? AND state = 'purging'").run(row.id)
      if (deleted.changes !== 1) unavailable()
    }).immediate()
    this.audit(row, 'attachment-purge')
  }

  /** True when a previous unlink had completed; false when cancelled
   * without any change to the verified bytes. */
  private async recoverPurge(row: TrashRow): Promise<boolean> {
    if (await verify(this.root, trashPath(row), row)) {
      this.db.prepare("UPDATE attachment_trash SET state = 'trashed' WHERE id = ? AND state = 'purging'").run(row.id)
      return false
    }
    await this.finishPurge(row)
    return true
  }

  /** Hard-link publication is exclusive, same-filesystem, and preserves generation.
   * The journal is committed BEFORE linking/unlinking. Each restart can prove
   * both entries against the same inode/hash before finishing an interrupted move. */
  private assertImportDoesNotOwn(relative: string): void {
    if (isPendingNoteImportPath(this.db, relative)) {
      throw new ApiRequestError('NOTE_IMPORT_RECOVERY_REQUIRED', 409, 'Note import recovery is required.')
    }
  }

  private async finish(row: TrashRow): Promise<void> {
    this.assertImportDoesNotOwn(row.path)
    const recycling = row.state === 'recycling'
    const bundle = !managedNoteImage(row.path)
    if (bundle && (!isBundleImageTrashIdentity(row) || this.identity(row.path)
      || (recycling ? !matchesBundleImageRegistration(this.db, row) : this.bundleRegistrationExists(row.path)))) unavailable()
    await ensureTrash(this.root, row.path)
    const from = recycling ? row.path : trashPath(row)
    const to = recycling ? trashPath(row) : row.path
    const source = await verify(this.root, from, row)
    let target = await verify(this.root, to, row)
    if (!source && !target) unavailable()
    if (!target) {
      const [sourceResolution, targetResolution] = await Promise.all([
        resolveSafeRelativePathDetailed(this.root, from),
        resolveSafeRelativePathDetailed(this.root, to, { allowMissingFinal: true }),
      ])
      await verifySafePathResolution(sourceResolution)
      await verifySafePathResolution(targetResolution)
      await fs.link(sourceResolution.absolute, targetResolution.absolute)
      // Windows FlushFileBuffers requires a writable file handle. Open the
      // existing link without truncating it, and verify the handle before sync.
      const handle = await fs.open(targetResolution.absolute, process.platform === 'win32' ? 'r+' : 'r')
      try {
        const generation = await handle.stat({ bigint: true })
        if (!generation.isFile() || String(generation.dev) !== row.dev || String(generation.ino) !== row.ino
          || String(generation.mtimeNs) !== row.mtime || generation.size !== BigInt(row.byte_size)) unavailable()
        await handle.sync()
      } finally { await handle.close() }
      await syncDirectory(this.root, path.posix.dirname(to))
      target = await verify(this.root, to, row)
      if (!target) unavailable()
    }
    if (source) {
      // Repeat the proof immediately before unlink; an external replacement is
      // never removed. Portable filesystems still require the single-writer contract.
      if (!await verify(this.root, from, row) || !await verify(this.root, to, row)) unavailable()
      await fs.unlink(path.join(this.root, from))
      await syncDirectory(this.root, path.posix.dirname(from))
    }
    this.db.transaction(() => {
      // The journal owns the image bytes while recycled. Transfer the existing
      // Bundle registration atomically with the journal state; crash replay
      // can therefore verify the original import evidence before finishing.
      if (bundle) {
        if (recycling) {
          if (!matchesBundleImageRegistration(this.db, row)) unavailable()
          if (this.db.prepare("DELETE FROM note_bundle_entries WHERE path = ? AND kind = 'project-image'").run(row.path).changes !== 1) unavailable()
        } else {
          if (this.bundleRegistrationExists(row.path)) unavailable()
          this.db.prepare("INSERT INTO note_bundle_entries(path, import_id, kind, byte_size, sha256) VALUES (?, ?, 'project-image', ?, ?)")
            .run(row.path, row.resource_id, row.byte_size, row.sha256)
        }
      }
      const updated = this.db.prepare('UPDATE attachment_trash SET state = ?, restored_at = ? WHERE id = ? AND state = ?')
        .run(recycling ? 'trashed' : 'restored', recycling ? null : Date.now(), row.id, row.state)
      if (updated.changes !== 1) unavailable()
    }).immediate()
  }

  /** Caller holds the Vault mutation lock, including startup recovery. */
  async reconcile(): Promise<void> {
    return this.durable(async () => {
      const rows = this.db.prepare("SELECT * FROM attachment_trash WHERE vault_key = ? AND state IN ('recycling', 'restoring', 'purging')").all(attachmentVaultKey(this.root)) as TrashRow[]
      for (const row of rows) {
        const operation = row.state === 'purging' ? 'attachment-purge' : row.state === 'recycling' ? 'attachment-quarantine' : 'attachment-restore'
        try {
          if (row.state === 'purging') {
            // A crash before unlink is not permission to delete on startup:
            // current references might have changed meanwhile.
            await this.recoverPurge(row)
            continue
          }
          await this.finish(row)
          this.audit(row, operation)
        } catch (error) {
          this.audit(row, operation, error)
          // Keep the journal and binaries intact; retry on the next recovery.
        }
      }
    })
  }

  list(search = '', offset = 0, limit = 30): AttachmentTrashPage {
    const parameters = {
      vaultKey: attachmentVaultKey(this.root), prefix: BOARD_TRASH_ID_PREFIX,
      owner: BOARD_TRASH_OWNER, purpose: BOARD_TRASH_PURPOSE,
      pattern: `%${search.replace(/[\\%_]/gu, '\\$&')}%`, limit, offset,
    }
    const stats = this.db.prepare(`${RECYCLED_TRASH} SELECT count(*) AS overallTotal, coalesce(sum(byte_size), 0) AS bytes FROM recycled`).get(parameters) as { overallTotal: number; bytes: number }
    const filter = "path LIKE @pattern ESCAPE '\\'"
    const total = this.db.prepare(`${RECYCLED_TRASH} SELECT count(*) AS total FROM recycled WHERE ${filter}`).get(parameters) as { total: number }
    const rows = this.db.prepare(`${RECYCLED_TRASH} SELECT * FROM recycled WHERE ${filter} ORDER BY recycled_at DESC, id LIMIT @limit OFFSET @offset`).all(parameters) as Array<TrashDisplayRow & { kind: 'board-asset' | null }>
    return { items: rows.map(row => row.kind ? { ...publicRow(row), kind: row.kind } : publicRow(row)),
      total: total.total, overallTotal: stats.overallTotal, knownBytes: stats.bytes, offset, limit }
  }

  /** SQLite snapshots only bounded-size lifecycle IDs, never an in-memory JS
   * list of the bin. TEMP stays out of exports and dies with the connection.
   * The table is indexed by plan and ID so fetching a batch is bounded. */
  snapshotForEmpty(plan: string): { count: number; readyCount: number } {
    this.db.exec(`CREATE TEMP TABLE IF NOT EXISTS attachment_empty_snapshot (
      plan TEXT NOT NULL,
      id TEXT NOT NULL CHECK(length(CAST(id AS BLOB)) BETWEEN 1 AND 42),
      ready INTEGER NOT NULL,
      PRIMARY KEY (plan, id)
    ) WITHOUT ROWID`)
    return this.db.transaction(() => {
      this.db.prepare(`${RECYCLED_TRASH}
        INSERT INTO temp.attachment_empty_snapshot (plan, id, ready)
        SELECT @plan, id, state = 'trashed' FROM recycled
      `).run({
        vaultKey: attachmentVaultKey(this.root), prefix: BOARD_TRASH_ID_PREFIX,
        owner: BOARD_TRASH_OWNER, purpose: BOARD_TRASH_PURPOSE, plan,
      })
      return this.db.prepare(`
        SELECT count(*) AS count, coalesce(sum(ready), 0) AS readyCount
        FROM temp.attachment_empty_snapshot WHERE plan = ?
      `).get(plan) as { count: number; readyCount: number }
    })()
  }

  emptySnapshotBatch(plan: string, after: string, limit: number): Array<{ id: string; ready: 0 | 1 }> {
    return this.db.prepare(`
      SELECT id, ready FROM temp.attachment_empty_snapshot
      WHERE plan = ? AND id > ? ORDER BY id LIMIT ?
    `).all(plan, after, limit) as Array<{ id: string; ready: 0 | 1 }>
  }

  discardEmptySnapshot(plan: string): void {
    this.db.prepare('DELETE FROM temp.attachment_empty_snapshot WHERE plan = ?').run(plan)
  }

  async read(resourcePath: string): Promise<Buffer | null> {
    const row = this.db.prepare("SELECT * FROM attachment_trash WHERE vault_key = ? AND path = ? AND state != 'restored'").get(attachmentVaultKey(this.root), resourcePath) as TrashRow | undefined
    if (!row) return null
    if (!managedNoteImage(row.path) && !isBundleImageTrashIdentity(row)) unavailable()
    // During crash recovery both paths may exist, but only the recorded generation can be read.
    const source = await verify(this.root, row.path, row)
    return source ?? await verify(this.root, trashPath(row), row)
  }
}
