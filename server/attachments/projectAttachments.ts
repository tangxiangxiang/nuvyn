import type { Database } from 'better-sqlite3'
import path from 'node:path'
import type { AttachmentResourceKey, ManagedAttachment } from '../../shared/attachmentProtocol.js'
import type { ProjectReference, ProjectReferenceKey } from '../../shared/projects.js'
import { MARKDOWN_RESOURCE_IMAGE_MIME_BY_EXTENSION } from '../markdownResources.js'
import { isAssetId, isBoardAssetMimeType } from '../../shared/assetProtocol.js'
import { ApiRequestError } from '../apiErrors.js'
import { createAssetService } from '../assets/service.js'
import { listPublicAttachmentCatalog } from './routes.js'
import { isAttachmentResourceKey } from './references.js'
import { ACTIVE_BOARD_ASSET_SQL } from './adapters/boardAssets.js'
import { managedNoteImage } from './managedNoteImage.js'
import { attachmentVaultKey } from './storageIdentity.js'
import { verifyNoteImageForRegistration, registerVerifiedNoteImage } from './trash.js'
import { withVaultMutation } from '../vaultMutation.js'
import { candidateGeneration, findVaultAttachmentIdentity, registerVaultAttachmentIdentity, readPublicVaultAttachment,
  sameFileGeneration, statPublicVaultAttachment, publicVaultAttachmentMime, type VaultAttachmentIdentity, type FileGeneration } from './vaultAttachmentIdentity.js'

type ImageIdentity = FileGeneration & { vault_key: string; path: string; resource_id: string; mime_type: string; sha256: string }
type AssetRow = { id: string; mime_type: string; byte_size: number; sha256: string; created_at: number }
function missing(): never { throw new ApiRequestError('ATTACHMENT_PROJECT_UNAVAILABLE', 409, 'Attachment is unavailable or its identity changed.') }
function activeAsset(db: Database, id: string): AssetRow | undefined {
  if (!isAssetId(id)) return undefined
  return db.prepare(`SELECT id, mime_type, byte_size, sha256, created_at FROM assets
    WHERE id=? AND ${ACTIVE_BOARD_ASSET_SQL}`)
    .get(id) as AssetRow | undefined
}
function imageIdentity(db: Database, root: string, id: string): ImageIdentity | undefined {
  return db.prepare(`SELECT * FROM note_image_identity WHERE vault_key=? AND resource_id=?
    AND NOT EXISTS (SELECT 1 FROM attachment_trash t WHERE t.vault_key=note_image_identity.vault_key
      AND t.path=note_image_identity.path AND t.state!='restored')`)
    .get(attachmentVaultKey(root), id) as ImageIdentity | undefined
}
function info(key: ProjectReferenceKey, title: string, mime: string, size: number, source: 'asset' | 'vault-file', available = true): ProjectReference {
  return { ...key, title, attachment: { name: title, mimeType: mime, byteSize: size, source, available } }
}
function assetInfo(key: ProjectReferenceKey, row: AssetRow) {
  return { ...info(key, row.id + (Object.entries(MARKDOWN_RESOURCE_IMAGE_MIME_BY_EXTENSION).find(([, mime]) => mime === row.mime_type)?.[0] ?? ''), row.mime_type, row.byte_size, 'asset'), updatedAt: row.created_at }
}
function vaultInfo(key: ProjectReferenceKey, row: { path: string; mime_type: string; byte_size: number; mtime: string }, available = true) {
  const updatedAt = Number(row.mtime) / 1_000_000
  return { ...info(key, path.posix.basename(row.path), row.mime_type, row.byte_size, 'vault-file', available),
    ...(available && Number.isFinite(updatedAt) && Math.abs(updatedAt) <= 8.64e15 ? { updatedAt: Math.trunc(updatedAt) } : {}) }
}

export async function readProjectAttachment(db: Database, root: string, key: ProjectReferenceKey): Promise<ProjectReference | null> {
  if (key.kind === 'attachment-asset') {
    const row = activeAsset(db, key.id)
    return row && isBoardAssetMimeType(row.mime_type) ? assetInfo(key, row) : null
  }
  if (key.kind === 'attachment-note-image') {
    const row = imageIdentity(db, root, key.id)
    if (!row || managedNoteImage(row.path)?.id !== key.id) return null
    const stat = await statPublicVaultAttachment(db, root, row.path)
    return vaultInfo(key, row, !!stat && sameFileGeneration(stat, row))
  }
  if (key.kind !== 'attachment-file') return null
  const row = db.prepare('SELECT * FROM vault_attachment_identities WHERE id=?').get(key.id) as VaultAttachmentIdentity | undefined
  if (!row || !publicVaultAttachmentMime(row.path)) return null
  const stat = row.available && row.vault_key === attachmentVaultKey(root) ? await statPublicVaultAttachment(db, root, row.path) : null
  return vaultInfo(key, row, !!stat && sameFileGeneration(stat, row))
}

async function candidate(db: Database, root: string, item: ManagedAttachment): Promise<ProjectReference | null> {
  const resource = item.key
  if (resource.kind === 'asset') {
    const row = activeAsset(db, resource.id)
    if (!row || !isBoardAssetMimeType(row.mime_type)) return null
    return { ...assetInfo({ kind: 'attachment-asset', id: row.id }, row), attachmentCandidate: { resource, generation: row.sha256 } }
  }
  if (resource.kind !== 'vault-file') return null
  const stat = await statPublicVaultAttachment(db, root, resource.path)
  const mime = publicVaultAttachmentMime(resource.path)
  if (!stat || !mime) return null
  const generation = candidateGeneration(resource.path, stat)
  const managed = managedNoteImage(resource.path)
  const known = managed ? undefined : findVaultAttachmentIdentity(db, root, resource.path, stat)
  const key: ProjectReferenceKey = managed ? { kind: 'attachment-note-image', id: managed.id }
    : { kind: 'attachment-file', id: known?.id ?? 'candidate:' + generation }
  return { ...info(key, path.posix.basename(resource.path), mime, stat.byte_size, 'vault-file'), attachmentCandidate: { resource, generation } }
}

export async function searchProjectAttachments(db: Database, root: string, query: string, offset: number, signal: AbortSignal, type?: 'image' | 'file') {
  const page = await listPublicAttachmentCatalog({ search: query, offset, limit: 20, sort: 'created', type })
  signal.throwIfAborted()
  const results = (await Promise.all(page.items.map(item => candidate(db, root, item)))).filter(row => row !== null)
  signal.throwIfAborted()
  return { results, cursor: offset + page.items.length < page.total ? String(offset + page.items.length) : null }
}

async function visibleResource(key: AttachmentResourceKey): Promise<boolean> {
  const stable = key.kind === 'vault-file' ? 'vault-file:' + key.path : key.kind + ':' + key.id
  const page = await listPublicAttachmentCatalog({ search: stable, limit: 100 })
  return page.items.some(item => item.key.kind === key.kind && (key.kind === 'vault-file'
    ? item.key.kind === 'vault-file' && item.key.path === key.path
    : item.key.kind !== 'vault-file' && item.key.id === key.id))
}

/** Resolve a selected catalog generation, then publish its identity and
 * its reference in one SQLite transaction while the Vault writer owns it. */
export async function linkProjectAttachment(db: Database, root: string, project: string, value: unknown, signal: AbortSignal) {
  const input = value as { resource?: unknown; generation?: unknown } | null
  if (!input || !isAttachmentResourceKey(input.resource) || typeof input.generation !== 'string' || !/^[a-f0-9]{64}$/.test(input.generation)) missing()
  const resource = input.resource
  const generation = input.generation
  if (resource.kind === 'board-material' || !await visibleResource(resource)) missing()
  return withVaultMutation(root, async () => {
    signal.throwIfAborted()
    function insert(key: ProjectReferenceKey) {
      signal.throwIfAborted()
      if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(project)) missing()
      db.prepare('INSERT INTO project_references(project_id,kind,target_id,created_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING')
        .run(project, key.kind, key.id, Date.now())
    }
    if (resource.kind === 'asset') {
      const row = activeAsset(db, resource.id)
      if (!row || row.sha256 !== generation || !isBoardAssetMimeType(row.mime_type)) missing()
      await createAssetService(db).readAssetBinary(row.id)
      db.transaction(() => {
        if (activeAsset(db, row.id)?.sha256 !== generation) missing()
        insert({ kind: 'attachment-asset', id: row.id })
      })()
      return
    }
    if (resource.kind !== 'vault-file') missing()
    const stat = await statPublicVaultAttachment(db, root, resource.path)
    if (!stat || candidateGeneration(resource.path, stat) !== generation) missing()
    const read = await readPublicVaultAttachment(db, root, resource.path, stat, signal)
    if (!read) missing()
    // Do not bless changed bytes in an existing authoritative Bundle registration.
    const bundle = db.prepare("SELECT byte_size,sha256 FROM note_bundle_entries WHERE path=? AND kind<>'directory'")
      .get(resource.path) as {byte_size:number;sha256:string} | undefined
    if (bundle && (bundle.byte_size !== read.bytes.length || bundle.sha256 !== read.sha256)) missing()
    const managed = managedNoteImage(resource.path)
    if (managed) {
      const registered = imageIdentity(db, root, managed.id)
      if (db.prepare("SELECT 1 FROM attachment_trash WHERE vault_key=? AND path=? AND state!='restored'").get(attachmentVaultKey(root), resource.path)) missing()
      if (registered && (!sameFileGeneration(registered, stat) || registered.path !== resource.path || registered.sha256 !== read.sha256)) missing()
      const proof = registered ? null : await verifyNoteImageForRegistration(root, resource.path)
      if (proof && (!sameFileGeneration(proof, stat) || proof.sha256 !== read.sha256)) missing()
      db.transaction(() => {
        if (proof) registerVerifiedNoteImage(db, root, proof)
        insert({ kind: 'attachment-note-image', id: managed.id })
      })()
      return
    }
    db.transaction(() => {
      const row = registerVaultAttachmentIdentity(db, root, resource.path, read.generation, read.sha256)
      insert({ kind: 'attachment-file', id: row.id })
    })()
  })
}

export async function downloadProjectAttachment(db: Database, root: string, project: string, key: ProjectReferenceKey, signal: AbortSignal) {
  const linked = () => db.prepare('SELECT 1 FROM project_references WHERE project_id=? AND kind=? AND target_id=?').get(project, key.kind, key.id)
  if (!linked()) missing()
  const ref = await readProjectAttachment(db, root, key)
  if (!ref?.attachment?.available) missing()
  let bytes: Buffer
  if (key.kind === 'attachment-asset') {
    bytes = await createAssetService(db).readAssetBinary(key.id)
    if (!activeAsset(db, key.id)) missing()
  } else {
    const row = key.kind === 'attachment-note-image' ? imageIdentity(db, root, key.id)
      : db.prepare('SELECT * FROM vault_attachment_identities WHERE id=? AND available=1').get(key.id) as VaultAttachmentIdentity | undefined
    if (!row || row.vault_key !== attachmentVaultKey(root)) missing()
    const observed = await readPublicVaultAttachment(db, root, row.path, row, signal)
    if (!observed || observed.sha256 !== row.sha256) missing()
    bytes = observed.bytes
  }
  if (!linked() || signal.aborted) missing()
  return { bytes, name: ref.title, mimeType: ref.attachment.mimeType }
}
