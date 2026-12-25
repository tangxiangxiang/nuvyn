import { createHash, randomUUID } from 'node:crypto'
import { promises as fs, lstatSync } from 'node:fs'
import path from 'node:path'
import { BOARD_ASSET_MIME_TYPES } from '../../shared/assetProtocol.js'
import { ACTIVE_BOARD_ASSET_SQL } from './adapters/boardAssets.js'
import type { AttachmentReference } from '../../shared/attachmentProtocol.js'
import type { Database } from 'better-sqlite3'
import { isAllowedVaultAttachmentPath, vaultAttachmentMimeType } from './adapters/vaultFiles.js'
import { readSafeRelativeFile, resolveSafeRelativePathDetailed, verifySafePathResolution } from '../paths.js'
import { attachmentVaultKey } from './storageIdentity.js'
import { isPendingNoteImportPath, pendingNoteImportFence } from '../noteImportJournalRead.js'
import { managedNoteImage } from './managedNoteImage.js'

export const MAX_VAULT_ATTACHMENT_BYTES = 64 * 1024 * 1024

export type FileGeneration = { dev: string; ino: string; mtime: string; byte_size: number }
export type VaultAttachmentIdentity = FileGeneration & {
  id: string; vault_key: string; path: string; mime_type: string; sha256: string; available: number; created_at: number
}
type IdentityProof = FileGeneration & { path: string; vault_key: string; mime_type: string; sha256: string }

export function publicVaultAttachmentMime(path: string): string | null {
  if (!isAllowedVaultAttachmentPath(path) || path.split('/')[0]?.toLowerCase() === 'diary') return null
  return vaultAttachmentMimeType(path)
}

export function generationOf(stat: { dev: bigint; ino: bigint; mtimeNs: bigint; size: bigint }): FileGeneration {
  return { dev: String(stat.dev), ino: String(stat.ino), mtime: String(stat.mtimeNs), byte_size: Number(stat.size) }
}
export function sameFileGeneration(a: FileGeneration, b: FileGeneration): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mtime === b.mtime && a.byte_size === b.byte_size
}
export function candidateGeneration(path: string, generation: FileGeneration): string {
  return createHash('sha256').update(JSON.stringify([path, generation.dev, generation.ino, generation.mtime, generation.byte_size])).digest('hex')
}

export async function statPublicVaultAttachment(db: Database, root: string, relative: string): Promise<FileGeneration | null> {
  if (!publicVaultAttachmentMime(relative) || isPendingNoteImportPath(db, relative)) return null
  try {
    const resolution = await resolveSafeRelativePathDetailed(root, relative)
    const stat = await fs.lstat(resolution.absolute, { bigint: true })
    await verifySafePathResolution(resolution)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.ino <= 0n || stat.size <= 0n || stat.size > BigInt(MAX_VAULT_ATTACHMENT_BYTES)) return null
    if (isPendingNoteImportPath(db, relative)) return null
    return generationOf(stat)
  } catch { return null }
}

export async function readPublicVaultAttachment(db: Database, root: string, relative: string, expected?: FileGeneration, signal?: AbortSignal) {
  const before = await statPublicVaultAttachment(db, root, relative)
  if (!before || (expected && !sameFileGeneration(before, expected))) return null
  try {
    const bytes = await readSafeRelativeFile(root, relative, undefined, { maxBytes: MAX_VAULT_ATTACHMENT_BYTES, signal })
    const after = await statPublicVaultAttachment(db, root, relative)
    if (!Buffer.isBuffer(bytes) || !after || !sameFileGeneration(before, after) || bytes.length !== before.byte_size || signal?.aborted) return null
    return { bytes, generation: before, sha256: createHash('sha256').update(bytes).digest('hex') }
  } catch { return null }
}

/** Find the existing generation, never associate a replacement by pathname. */
export function findVaultAttachmentIdentity(db: Database, root: string, path: string, stat: FileGeneration): VaultAttachmentIdentity | undefined {
  return db.prepare(`SELECT * FROM vault_attachment_identities WHERE vault_key=? AND path=? AND available=1
    AND dev=? AND ino=? AND mtime=? AND byte_size=? ORDER BY created_at,id LIMIT 1`)
    .get(attachmentVaultKey(root), path, stat.dev, stat.ino, stat.mtime, stat.byte_size) as VaultAttachmentIdentity | undefined
}

export function registerVaultAttachmentIdentity(db: Database, root: string, path: string, generation: FileGeneration, sha256: string): VaultAttachmentIdentity {
  const existing = findVaultAttachmentIdentity(db, root, path, generation)
  if (existing?.sha256 === sha256) return existing
  // If identical stat evidence was reused for different contents, retire that
  // identity instead of silently attaching its projects to the replacement.
  if (existing) db.prepare('UPDATE vault_attachment_identities SET available=0 WHERE id=?').run(existing.id)
  const row = { id: randomUUID(), vault_key: attachmentVaultKey(root), path, mime_type: publicVaultAttachmentMime(path)!,
    sha256, ...generation, available: 1, created_at: Date.now() }
  db.prepare(`INSERT INTO vault_attachment_identities(id,vault_key,path,mime_type,byte_size,sha256,dev,ino,mtime,available,created_at)
    VALUES(@id,@vault_key,@path,@mime_type,@byte_size,@sha256,@dev,@ino,@mtime,@available,@created_at)`).run(row)
  return row
}

// A missing or relocated image is still owned by every project linked to its stable ID.
export function projectNoteImageReferenceQuery(db: Database) {
  return db.prepare("SELECT 1 FROM project_references WHERE kind='attachment-note-image' AND target_id=? LIMIT 1")
}

/** Called with the existing verified trash generation and under its write fence. */
export function hasProjectAttachmentReference(db: Database, row: IdentityProof): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vault_attachment_identities'").get()) return false
  const managed = managedNoteImage(row.path)
  if (managed && projectNoteImageReferenceQuery(db).get(managed.id)) return true
  return !!db.prepare(`SELECT 1 FROM vault_attachment_identities i JOIN project_references r
    ON r.kind='attachment-file' AND r.target_id=i.id
    WHERE i.vault_key=@vault_key AND i.path=@path AND i.sha256=@sha256
      AND i.dev=@dev AND i.ino=@ino AND i.mtime=@mtime AND i.byte_size=@byte_size AND i.available=1`).get(row)
}

/** Only a completed verified purge can erase the corresponding registered generation. */
export function forgetPurgedVaultAttachment(db: Database, row: IdentityProof) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vault_attachment_identities'").get()) return
  db.prepare(`DELETE FROM vault_attachment_identities WHERE vault_key=@vault_key AND path=@path AND sha256=@sha256
    AND dev=@dev AND ino=@ino AND mtime=@mtime AND byte_size=@byte_size`).run(row)
}

export function moveVaultAttachmentIdentityPrefix(db: Database, from: string, to: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vault_attachment_identities'").get()) return
  db.prepare('UPDATE vault_attachment_identities SET path=? || substr(path,length(?) + 1) WHERE path=? OR substr(path,1,length(?) + 1)=? || \'/\'')
    .run(to, from, from, from, from)
}

export async function hasLinkedVaultAttachmentInPrefix(db: Database, root: string, prefix: string): Promise<boolean> {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vault_attachment_identities'").get()) return false
  const rows = db.prepare(`SELECT i.* FROM vault_attachment_identities i WHERE i.available=1 AND i.vault_key=?
    AND (i.path=? OR substr(i.path,1,length(?) + 1)=? || '/')
    AND EXISTS (SELECT 1 FROM project_references r WHERE r.kind='attachment-file' AND r.target_id=i.id)
    UNION ALL SELECT i.resource_id AS id,i.vault_key,i.path,i.mime_type,i.byte_size,i.sha256,i.dev,i.ino,i.mtime,1,0
    FROM note_image_identity i WHERE i.vault_key=? AND (i.path=? OR substr(i.path,1,length(?) + 1)=? || '/')
    AND EXISTS (SELECT 1 FROM project_references r WHERE r.kind='attachment-note-image' AND r.target_id=i.resource_id)`)
    .all(attachmentVaultKey(root), prefix, prefix, prefix, attachmentVaultKey(root), prefix, prefix, prefix) as VaultAttachmentIdentity[]
  for (const row of rows) {
    const stat = await statPublicVaultAttachment(db, root, row.path)
    if (stat && sameFileGeneration(stat, row)) return true
  }
  return false
}


/** A catalog projection uses the same registered generation as cleanup. */
export function projectAttachmentReferences(db: Database, root: string, projectIds?: readonly string[]): Map<string, AttachmentReference[]> {
  const result = new Map<string, AttachmentReference[]>()
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vault_attachment_identities'").get()) return result
  if (projectIds && !projectIds.length) return result
  const scope = projectIds ? ' AND p.id IN (' + projectIds.map(() => '?').join(',') + ')' : ''
  const rows = db.prepare(`
    SELECT r.kind,r.target_id,p.id,p.name,i.path,i.dev,i.ino,i.mtime,i.byte_size
    FROM project_references r JOIN projects p ON p.id=r.project_id
    LEFT JOIN vault_attachment_identities i ON r.kind='attachment-file' AND i.id=r.target_id AND i.available=1 AND i.vault_key=?
    WHERE (r.kind='attachment-asset' AND EXISTS (SELECT 1 FROM assets WHERE assets.id=r.target_id
       AND assets.mime_type IN (${BOARD_ASSET_MIME_TYPES.map(mime => "'" + mime + "'").join(',')})
       AND ${ACTIVE_BOARD_ASSET_SQL}) OR i.id IS NOT NULL)${scope}
    UNION ALL SELECT r.kind,r.target_id,p.id,p.name,i.path,i.dev,i.ino,i.mtime,i.byte_size
    FROM project_references r JOIN projects p ON p.id=r.project_id JOIN note_image_identity i ON r.target_id=i.resource_id
    WHERE r.kind='attachment-note-image' AND i.vault_key=?
      AND NOT EXISTS (SELECT 1 FROM attachment_trash t WHERE t.vault_key=i.vault_key AND t.path=i.path AND t.state!='restored')${scope}
  `).all(attachmentVaultKey(root), ...(projectIds ?? []), attachmentVaultKey(root), ...(projectIds ?? [])) as Array<FileGeneration & {kind:string;target_id:string;id:string;name:string;path:string|null}>
  const pending = pendingNoteImportFence(db)
  const verified = new Map<string, FileGeneration | null>()
  for (const row of rows) {
    const isAsset = row.kind === 'attachment-asset'
    if (!isAsset) {
      if (!row.path || !publicVaultAttachmentMime(row.path) || pending(row.path)
        || (row.kind === 'attachment-note-image' && managedNoteImage(row.path)?.id !== row.target_id)) continue
      if (!verified.has(row.path)) {
        let stat: FileGeneration | null = null
        try {
          let full = root
          const segments = row.path.split('/')
          for (let i=0;i<segments.length;i++) {
            full = path.join(full, segments[i]!)
            const part = lstatSync(full, {bigint:true})
            if (part.isSymbolicLink() || (i < segments.length-1 ? !part.isDirectory() : !part.isFile())) throw new Error('invalid path')
            if (i === segments.length-1 && part.ino > 0n && part.size > 0n && part.size <= BigInt(MAX_VAULT_ATTACHMENT_BYTES)) stat = generationOf(part)
          }
        } catch { /* not a verified generation */ }
        verified.set(row.path, stat)
      }
      const stat = verified.get(row.path)
      if (!stat || !sameFileGeneration(stat,row)) continue
    }
    const target = { kind: isAsset ? 'asset' as const : 'vault-file' as const, id: isAsset ? row.target_id : row.path! }
    const key = target.kind + ':' + target.id
    const refs = result.get(key) ?? []
    refs.push({owner:{kind:'project',id:row.id,title:row.name},kind:'project-attachment',relation:'direct',target,navigable:false})
    result.set(key,refs)
  }
  return result
}
