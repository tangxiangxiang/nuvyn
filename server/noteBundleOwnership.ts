import { moveVaultAttachmentIdentityPrefix } from './attachments/vaultAttachmentIdentity.js'
import type { Database } from 'better-sqlite3'
import { imageMimeTypeForPath, isAllowedResourcePath, resolveLogicalResourceReference } from '../shared/markdown/markdownResources.js'
import { isAssetId } from '../shared/assetProtocol.js'
import { NOTE_BUNDLE_LIMITS } from '../shared/noteBundleLimits.js'
import { isNoteImportNamespace } from '../shared/noteImportProtocol.js'
import { NOTE_BUNDLE_OWNERSHIP_SCHEMA_VERSION } from './databaseSchema.js'
import { requireMigration } from './migration/errors.js'
import { safeName } from './migration/inventory.js'
import { isValidPathSyntax } from './paths.js'

type Bytes = { size: number; sha256: string }
export type BundleEntry = { name: string; importId: string } & (
  { kind: 'directory' } | ({ kind: 'project-image' | 'snippet' } & Bytes)
)

export function isBundleResourceLocation(name: string): boolean {
  return isNoteImportNamespace(name)
    && resolveLogicalResourceReference(undefined, '@/' + name) === name
}

/** Project-local images have durable Bundle provenance, not upload UUID paths.
 * In the existing trash journal resource_id carries the original import ID;
 * the exact path, digest and physical generation identify the individual file. */
export function isBundleImageTrashIdentity(row: { path: string; resource_id: string; mime_type: string; byte_size: number; sha256: string }): boolean {
  try { safeName(row.path) } catch { return false }
  return isBundleResourceLocation(row.path) && isAssetId(row.resource_id)
    && imageMimeTypeForPath(row.path) === row.mime_type
    && Number.isSafeInteger(row.byte_size) && row.byte_size >= 0 && row.byte_size <= NOTE_BUNDLE_LIMITS.entryBytes
    && /^[a-f0-9]{64}$/.test(row.sha256)
}

export function bundleImageRegistration(db: Database, resourcePath: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'note_bundle_entries'").get()) return undefined
  const row = db.prepare("SELECT path, import_id AS resource_id, byte_size, sha256 FROM note_bundle_entries WHERE path = ? AND kind = 'project-image'")
    .get(resourcePath) as { path: string; resource_id: string; byte_size: number; sha256: string } | undefined
  const mime_type = imageMimeTypeForPath(resourcePath)
  if (!row || !mime_type) return undefined
  const identity = { ...row, mime_type }
  return isBundleImageTrashIdentity(identity) ? identity : undefined
}

export function matchesBundleImageRegistration(db: Database, row: Parameters<typeof isBundleImageTrashIdentity>[0]): boolean {
  const registered = bundleImageRegistration(db, row.path)
  return !!registered && registered.resource_id === row.resource_id && registered.mime_type === row.mime_type
    && registered.byte_size === row.byte_size && registered.sha256 === row.sha256
}

export function readBundleEntries(db: Database, version: number, folder?: string): BundleEntry[] {
  if (version < NOTE_BUNDLE_OWNERSHIP_SCHEMA_VERSION) return []
  // '/' and '0' are adjacent ASCII code points; use the primary-key range for descendants.
  const where = folder === undefined ? '' : ' WHERE path = ? OR (path >= ? AND path < ?)'
  const params = folder === undefined ? [] : [folder, folder + '/', folder + '0']
  const rows = db.prepare('SELECT path AS name, import_id AS importId, kind, byte_size AS size, sha256 FROM note_bundle_entries' + where + ' ORDER BY path')
    .iterate(...params) as Iterable<BundleEntry>
  const result: BundleEntry[] = []
  for (const entry of rows) {
    safeName(entry.name)
    requireMigration(result.length < 100_000 && isBundleResourceLocation(entry.name) && /^[0-9a-f-]{36}$/.test(entry.importId)
      && (entry.kind === 'directory' ? isValidPathSyntax(entry.name)
        : isAllowedResourcePath(entry.kind === 'project-image' ? 'image' : 'snippet', entry.name)
          && Number.isSafeInteger(entry.size) && entry.size <= NOTE_BUNDLE_LIMITS.entryBytes
          && /^[a-f0-9]{64}$/.test(entry.sha256)), 'invalid-note-bundle-registration')
    result.push(entry)
  }
  return result
}

/** Move existing DB evidence with the same prefix as the completed folder
 * transaction. Replay is a no-op after commit; never synthesize rows from a
 * filesystem journal or replace another project's registration. */
export function moveBundleEntryPrefix(db: Database, from: string, to: string) {
  moveVaultAttachmentIdentityPrefix(db, from, to)
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'note_bundle_entries'").get()) return
  db.prepare('UPDATE note_bundle_entries SET path = ? || substr(path, length(?) + 1) WHERE path = ? OR path LIKE ?')
    .run(to, from, from, from + '/%')
}
