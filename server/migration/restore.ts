import { PROJECT_ATTACHMENT_SCHEMA_VERSION } from '../databaseSchema.js'
import { generationOf, type VaultAttachmentIdentity } from '../attachments/vaultAttachmentIdentity.js'
import { isBundleImageTrashIdentity } from '../noteBundleOwnership.js'
import { RESET_CONTROL_DIR } from '../instanceReset/paths.js'
import { INSTANCE_GENERATION_SETTING, readInstanceGeneration } from '../auth/instanceGeneration.js'
import { verifyStoragePairing, type PairingIdentity } from './pairing.js'
import { timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import Database from 'better-sqlite3'
import { resolveExistingMasterKey } from '../ai/settings.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { isAssetId } from '../../shared/assetProtocol.js'
import { managedNoteImage } from '../../shared/managedNoteImage.js'
import { DB_NAME, validateDatabase, type HiddenDirectoryBinding } from './database.js'
import { requireMigration } from './errors.js'
import { assertSameScan, copyOrHash, scan, type Entry, type Node } from './inventory.js'
import type { Manifest } from './package.js'

const masterKey = '.nuvyn-master-key'
export type RestoreKeyEnvironment = { NUVYN_MASTER_KEY?: string; NUVYN_MASTER_KEY_FILE?: string }
type Image = { path: string; vault_key: string; resource_id: string; mime_type: string; byte_size: number; sha256: string }
type Trash = Image & { id: string }

export type RestoreReport = {
  result: 'restore-staged'
  directory: string
  schemaVersion: number
  activeImages: number
  recycledImages: number
  hiddenDirectories: number
  unresolvedHiddenDirectories: number
}

export function checkTargetKey(data: string, env: RestoreKeyEnvironment) {
  let packaged: Buffer | undefined
  let effective: Buffer | undefined
  try {
    const fallback = path.join(data, masterKey)
    packaged = resolveExistingMasterKey({}, fallback)
    effective = resolveExistingMasterKey(env, fallback)
    requireMigration(packaged && effective ? timingSafeEqual(packaged, effective) : !packaged && !effective,
      'restore-target-master-key-mismatch')
  } catch {
    requireMigration(false, 'restore-target-master-key-mismatch')
  } finally {
    effective?.fill(0)
    packaged?.fill(0)
  }
}

/** Private extraction has already passed package authentication and full old-
 * identity validation. Only SQLite is mutated; never touch an active root. */
export async function rebindStagedSnapshot(root: string, manifest: Manifest, targetKeyEnv: RestoreKeyEnvironment,
  signal: AbortSignal): Promise<RestoreReport> {
  const vault = path.join(root, 'vault')
  const data = path.join(root, 'data')
  const result = await rebindRestoreRoots({ vault, data }, vault, manifest, targetKeyEnv, signal)
  return { result: 'restore-staged', directory: root, ...result.report }
}

export type RestoreRoots = { vault: string; data: string }
type Installation = { generationId: string; inPlace: boolean }
type RestoreCounts = Omit<RestoreReport, 'result' | 'directory'>

async function scanPackageRoots(
  roots: RestoreRoots, entries: Entry[], signal: AbortSignal, verifyContent: boolean, inPlace = false,
): Promise<Node[]> {
  const expected = new Map(entries.map(entry => [entry.name, entry]))
  const vaultNodes = await scan(roots.vault, name => inPlace && name === '.nuvyn/vault-writer.json' ? 'exclude' : 'keep', signal)
  const dataNodes = (await scan(roots.data, name => inPlace
    && (name === '.nuvyn/vault-writer.json' || name === RESET_CONTROL_DIR) ? 'exclude' : 'keep', signal))
    .filter(node => !inPlace || node.name !== '.nuvyn' || node.kind !== 'directory')
  requireMigration(vaultNodes.length + dataNodes.length + 2 === expected.size, 'restore-staged-layout-changed')
  for (const name of ['vault', 'data'] as const) {
    requireMigration(expected.get(name)?.kind === 'directory', 'restore-staged-layout-changed')
    for (const node of name === 'vault' ? vaultNodes : dataNodes) {
      const entry = expected.get(name + '/' + node.name)
      requireMigration(entry?.kind === node.kind, 'restore-staged-layout-changed')
      if (entry.kind === 'file') {
        requireMigration(node.stat.size === BigInt(entry.size), 'restore-staged-content-changed')
        if (verifyContent) requireMigration((await copyOrHash(roots[name], node, signal)).sha256 === entry.sha256,
          'restore-staged-content-changed')
      }
    }
  }
  return vaultNodes
}

/** Both staged and cutover candidates share validation and rebinding. A
 * cutover candidate uses its final logical path but the already local inode. */
export async function rebindRestoreRoots(
  roots: RestoreRoots, finalVault: string, manifest: Manifest, targetKeyEnv: RestoreKeyEnvironment, signal: AbortSignal,
  installation?: Installation,
): Promise<{ report: RestoreCounts; entries: Entry[]; bindings: HiddenDirectoryBinding[] }> {
  requireMigration((manifest.version === 1 || manifest.version === 3 || manifest.version === 5), 'partial-package-not-restorable')
  const { vault, data } = roots
  await verifyRestorePairing(roots, manifest.pairing)
  const key = attachmentVaultKey(finalVault)
  checkTargetKey(data, targetKeyEnv)
  const before = await scanPackageRoots(roots, manifest.entries, signal, finalVault !== vault || !!installation, installation?.inPlace)
  const nodes = new Map(before.map(node => [node.name, node]))
  const files = new Map(manifest.entries.map(entry => [entry.name, entry]))

  function generation(row: Image, relative: string, allowBundle = false) {
    const entry = files.get('vault/' + relative)
    const node = nodes.get(relative)
    const resource = managedNoteImage(row.path)
    requireMigration(row.vault_key === manifest.sourceVaultKey && (resource?.id === row.resource_id
      && resource.mimeType === row.mime_type || allowBundle && isBundleImageTrashIdentity(row)) && entry?.kind === 'file'
      && entry.size === row.byte_size && entry.sha256 === row.sha256 && node?.kind === 'file'
      && node.stat.size === BigInt(row.byte_size) && node.stat.ino > 0n, 'restore-attachment-identity-invalid')
    return [String(node.stat.dev), String(node.stat.ino), String(node.stat.mtimeNs)] as const
  }

  const directoryKey = ([dev, ino, birth]: readonly [string, string, string, ...unknown[]]) => [dev, ino, birth].join(':')
  const observedDirectories = new Map<string, string>()
  function directoryGeneration(node: Node) {
    return [String(node.stat.dev), String(node.stat.ino), String(node.stat.birthtimeNs)] as const
  }
  for (const node of before) {
    if (node.kind !== 'directory') continue
    const id = directoryKey(directoryGeneration(node))
    requireMigration(!observedDirectories.has(id), 'restore-directory-generation-ambiguous')
    observedDirectories.set(id, node.name)
  }
  const rebound: HiddenDirectoryBinding[] = []
  const generationKeys = new Set<string>()
  for (const binding of manifest.hiddenDirectoryBindings) {
    const relative = binding[3]
    let replacement = binding
    if (relative === null) {
      // A source tombstone must not accidentally hide a different directory
      // on the destination (for example two hosts sharing numeric dev/inode values).
      requireMigration(!observedDirectories.has(directoryKey(binding)), 'restore-unresolved-directory-collision')
    } else {
      const node = nodes.get(relative)
      requireMigration(node?.kind === 'directory' && node.stat.ino > 0n && node.stat.birthtimeNs > 0n,
        'restore-directory-generation-unavailable')
      replacement = [...directoryGeneration(node), relative]
    }
    const id = directoryKey(replacement)
    requireMigration(!generationKeys.has(id), 'restore-directory-generation-ambiguous')
    generationKeys.add(id)
    rebound.push(replacement)
  }

  signal.throwIfAborted()
  const db = new Database(path.join(data, DB_NAME), { fileMustExist: true })
  let activeImages = 0
  let recycledImages = 0
  try {
    db.pragma('trusted_schema = OFF')
    db.pragma('foreign_keys = ON')
    db.pragma('journal_mode = DELETE')
    db.pragma('synchronous = FULL')
    const trashed = new Map<string, ReturnType<typeof generation>>()
    db.transaction(() => {
      if (installation) db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(INSTANCE_GENERATION_SETTING, installation.generationId)
      const updateTrash = db.prepare("UPDATE attachment_trash SET vault_key=?,dev=?,ino=?,mtime=? WHERE id=? AND state='trashed'")
      for (const row of db.prepare("SELECT * FROM attachment_trash WHERE state = 'trashed'").all() as Trash[]) {
        requireMigration(isAssetId(row.id) && !nodes.has(row.path), 'restore-trash-identity-conflict')
        const stat = generation(row, '.nuvyn/attachment-trash/' + row.id + path.posix.extname(row.path), true)
        trashed.set(row.path, stat)
        requireMigration(updateTrash.run(key, ...stat, row.id).changes === 1, 'restore-attachment-identity-invalid')
        recycledImages++
      }
      // Restored rows are immutable history, never selected by operational
      // trash lookups; they may refer to a file that has since moved or changed.
      const updateImage = db.prepare('UPDATE note_image_identity SET vault_key=?,dev=?,ino=?,mtime=? WHERE vault_key=? AND path=?')
      for (const row of db.prepare('SELECT * FROM note_image_identity').all() as Image[]) {
        const stat = trashed.get(row.path) ?? generation(row, row.path)
        requireMigration(updateImage.run(key, ...stat, manifest.sourceVaultKey, row.path).changes === 1, 'restore-attachment-identity-invalid')
        if (!trashed.has(row.path)) activeImages++
      }
      if (manifest.schemaVersion >= PROJECT_ATTACHMENT_SCHEMA_VERSION) {
        const update = db.prepare('UPDATE vault_attachment_identities SET vault_key=?,dev=?,ino=?,mtime=? WHERE id=?')
        for (const row of db.prepare('SELECT * FROM vault_attachment_identities WHERE available=1').all() as VaultAttachmentIdentity[]) {
          const entry = files.get('vault/' + row.path)
          const node = nodes.get(row.path)
          requireMigration(row.vault_key === manifest.sourceVaultKey && entry?.kind === 'file'
            && entry.size === row.byte_size && entry.sha256 === row.sha256 && node?.kind === 'file'
            && node.stat.size === BigInt(row.byte_size) && node.stat.ino > 0n, 'restore-attachment-identity-invalid')
          const stat = generationOf(node.stat)
          update.run(key, stat.dev, stat.ino, stat.mtime, row.id)
        }
      }
      const remove = db.prepare('DELETE FROM hidden_note_directories WHERE device=? AND inode=? AND birthtime_ns=?')
      const insert = db.prepare('INSERT INTO hidden_note_directories VALUES (?, ?, ?)')
      for (const binding of manifest.hiddenDirectoryBindings) {
        if (binding[3] !== null) requireMigration(remove.run(...binding.slice(0, 3)).changes === 1, 'restore-directory-generation-unavailable')
      }
      for (const binding of rebound) if (binding[3] !== null) insert.run(...binding.slice(0, 3))
    })()
  } finally {
    db.close()
  }

  // Prove the changed SQLite is admissible with the staged physical identity;
  // every other byte was checked during extraction. Rescan for unexpected
  // files, SQLite sidecars and changed generations.
  const databaseNode = (await scan(data, () => 'keep', signal)).find(node => node.name === DB_NAME)
  requireMigration(databaseNode?.kind === 'file', 'restore-staged-layout-changed')
  const database = await copyOrHash(data, databaseNode, signal)
  const entries = manifest.entries.map(entry => entry.name === 'data/' + DB_NAME ? { ...database, name: entry.name } : entry)
  const post = await scanPackageRoots(roots, entries, signal, false, installation?.inPlace)
  assertSameScan(before, post)
  const verified = await validateDatabase(data, entries, key, { vaultKey: key, vaultNodes: post }, undefined, [], manifest.schemaVersion)
  await verifyRestorePairing(roots, manifest.pairing, installation)
  const byGeneration = new Map(rebound.map(binding => [directoryKey(binding), binding[3]]))
  requireMigration(verified.length === rebound.length && verified.every(binding => byGeneration.get(directoryKey(binding)) === binding[3]),
    'restore-directory-generation-mismatch')
  signal.throwIfAborted()
  const unresolvedHiddenDirectories = rebound.filter(binding => binding[3] === null).length
  return { entries, bindings: verified, report: { schemaVersion: manifest.schemaVersion,
    activeImages, recycledImages, hiddenDirectories: rebound.length - unresolvedHiddenDirectories, unresolvedHiddenDirectories } }
}

async function verifyRestorePairing(roots: RestoreRoots, expected?: PairingIdentity, installation?: Installation) {
  const db = new Database(path.join(roots.data, DB_NAME), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    await verifyStoragePairing(db, roots.vault, expected)
    if (installation) requireMigration(readInstanceGeneration(db) === installation.generationId, 'restore-instance-generation-mismatch')
  } finally { db.close() }
}

export async function verifyInstalledRestore(
  roots: RestoreRoots, entries: Entry[], bindings: HiddenDirectoryBinding[], targetKeyEnv: RestoreKeyEnvironment, signal: AbortSignal,
  expectedPairing: PairingIdentity | undefined, schemaVersion: number, installation: Installation,
): Promise<void> {
  await verifyRestorePairing(roots, expectedPairing, installation)
  const vaultKey = attachmentVaultKey(roots.vault)
  checkTargetKey(roots.data, targetKeyEnv)
  const vaultNodes = await scanPackageRoots(roots, entries, signal, true, installation.inPlace)
  const actual = await validateDatabase(roots.data, entries, vaultKey, { vaultKey, vaultNodes }, undefined, [], schemaVersion)
  requireMigration(JSON.stringify(actual) === JSON.stringify(bindings), 'restore-directory-generation-mismatch')
}
