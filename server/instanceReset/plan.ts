import { PROJECT_ATTACHMENT_SCHEMA_VERSION } from '../databaseSchema.js'
import { publicVaultAttachmentMime, type VaultAttachmentIdentity } from '../attachments/vaultAttachmentIdentity.js'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { PROTECTED_ROOTS } from '../../shared/archiveProtocol.js'
import { managedNoteImage } from '../../shared/managedNoteImage.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { readInstanceGeneration } from '../auth/instanceGeneration.js'
import { isValidPathSyntax } from '../paths.js'
import { DB_NAME, checkDatabase } from '../migration/database.js'
import { requireMigration } from '../migration/errors.js'
import { safeName, separateRoots } from '../migration/inventory.js'
import { inspectStoragePairing, PAIRING_VAULT_PATH } from '../migration/pairing.js'
import { validateHistoryAtVault } from '../migration/snapshot.js'
import { NUVYN_MASTER_KEY_FILE_NAME } from '../technicalNamespace.js'
import { isBundleImageTrashIdentity, readBundleEntries } from '../noteBundleOwnership.js'
import { collectLegacyBundleReferences } from './legacyBundleOwnership.js'
import { resetStorageBlockers, ResetStorageBlockers } from './blockers.js'
import { captureOwnedResetTree } from './ownedTree.js'

import { assertLocalResetStorage } from './platform.js'
import { RESET_CONTROL_DIR } from './paths.js'
export { RESET_CONTROL_DIR } from './paths.js'
const writer = '.nuvyn/vault-writer.json'
const vaultProtected = new Set([writer, '.gitignore', '.gitattributes'])
const dataProtected = new Set([writer, RESET_CONTROL_DIR])

export function retainResetPath(store: 'vault' | 'data', name: string, kind: 'file' | 'directory') {
  const expected = store === 'vault' ? vaultProtected : dataProtected
  if (!expected.has(name)) return false
  requireMigration(kind === (name === RESET_CONTROL_DIR ? 'directory' : 'file'), 'reset-storage-unrecognized-entry')
  return true
}

export type ResetSource = { vault: string; data: string; checkout: string; externalKey?: string; historicalInternalKey?: string }

const leaf = (name: string) => {
  safeName(name)
  requireMigration(!name.includes('/'), 'reset-storage-unrecognized-entry')
  return name
}

/** NoteTtsCache.usage creates even empty user directories. Only accept
 * registered users, exact hash buckets and the cache writer's filenames. */
function ownedSpeechCache(name: string, kind: 'directory' | 'file', users: Set<string>) {
  const parts = name.split('/')
  if (parts[0] !== 'cache' || parts[1] !== 'tts' || !parts[2] || !users.has(parts[2])) return false
  if (parts.length === 3) return kind === 'directory'
  const bucket = parts[3] ?? ''
  if (!/^[a-f0-9]{2}$/.test(bucket)) return false
  if (kind === 'directory') return parts.length === 4
  const file = parts[4]
  return parts.length === 5 && !!file && file.startsWith(bucket)
    && /^[a-f0-9]{64}\.(?:mp3|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp)$/.test(file)
}

/** Called under the exclusive source writer leases after shutdown. Resource
 * ownership is explicit; a portable export is not permission to delete. */
export async function planInPlaceReset(source: ResetSource, signal: AbortSignal, restore?: 'setup' | 'owner') {
  const { vault, data } = source
  requireMigration(vault === await realpath(vault) && data === await realpath(data)
    && await realpath(path.join(data, DB_NAME)) === path.join(data, DB_NAME), 'reset-storage-unsafe-path')
  separateRoots(vault, data)
  await assertLocalResetStorage(vault, data)
  for (const root of [vault, data]) {
    const relative = path.relative(source.checkout, root)
    requireMigration(relative && !source.checkout.startsWith(root + path.sep)
      && relative.split(path.sep)[0] !== '.git', 'reset-storage-unsafe-path')
    requireMigration(!await lstat(path.join(root, '.git')).then(stat => root === data || !stat.isDirectory(), error => {
      if (error.code === 'ENOENT') return false
      throw error
    }), 'reset-storage-unsafe-path')
  }
  if (source.externalKey) {
    const key = await realpath(source.externalKey)
    for (const root of [vault, data]) separateRoots(root, key)
  }
  // A historical Managed fallback lives outside the active Data root. Don't
  // leave its original internal key behind or widen the deletion boundary.
  if (source.historicalInternalKey) {
    const historical = await lstat(source.historicalInternalKey).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    requireMigration(!historical, 'reset-historical-internal-key-outside-data')
  }
  const declarations = await (async () => {
    const db = new Database(path.join(data, DB_NAME), { readonly: true, fileMustExist: true })
    try {
      db.pragma('trusted_schema = OFF')
      const schemaVersion = checkDatabase(db)
      const pairing = await inspectStoragePairing(db, vault)
      const owner = db.prepare('SELECT owner_user_id FROM auth_instance WHERE id=1').pluck().get()
      const instance = readInstanceGeneration(db)
      requireMigration(pairing.state === 'paired' && pairing.identity && typeof instance === 'string' && (restore === 'setup' ? owner === undefined : typeof owner === 'number'),
        'reset-source-identity-invalid')

      if (restore === 'setup') {
        for (const table of ['users', 'documents', 'diary_days', 'boards', 'ledger_accounts', 'assets']) {
          requireMigration(!db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get(), 'restore-target-not-empty')
        }
      }
      type Resource = { size: number; sha256: string; physical?: [string, string, string] }
      const ownedVault = new Map<string, Resource | null>()
      const ownedData = new Map<string, Resource | null>()
      const vaultKey = attachmentVaultKey(vault)
      for (const value of db.prepare('SELECT path FROM documents').pluck().iterate() as Iterable<string>) {
        if (isValidPathSyntax(value)) ownedVault.set(value + '.md', null)
      }
      for (const row of db.prepare('SELECT storage_key, byte_size, sha256 FROM assets').iterate() as Iterable<{
        storage_key: string; byte_size: number; sha256: string
      }>) ownedData.set('assets/' + leaf(row.storage_key), { size: row.byte_size, sha256: row.sha256 })
      for (const id of db.prepare("SELECT id FROM diary_day_attachments WHERE status='attached'").pluck().iterate() as Iterable<string>) {
        ownedData.set('diary-attachments/' + leaf(id), null)
      }
      const addImage = (name: string, row: Image, allowBundle = false) => {
        const image = managedNoteImage(row.path)
        requireMigration(image?.id === row.resource_id && image.mimeType === row.mime_type || allowBundle && isBundleImageTrashIdentity(row), 'reset-storage-unrecognized-entry')
        ownedVault.set(name, { size: row.byte_size, sha256: row.sha256, physical: [row.dev, row.ino, row.mtime] })
      }
      type Image = { path: string; resource_id: string; mime_type: string; byte_size: number; sha256: string; dev: string; ino: string; mtime: string }
      for (const row of db.prepare('SELECT * FROM note_image_identity WHERE vault_key=?').iterate(vaultKey) as Iterable<Image>) addImage(row.path, row)
      for (const row of db.prepare("SELECT * FROM attachment_trash WHERE state='trashed' AND vault_key=?").iterate(vaultKey) as Iterable<Image & { id: string }>) {
        addImage('.nuvyn/attachment-trash/' + leaf(row.id) + path.posix.extname(row.path), row, true)
      }

      const cacheUsers = new Set((db.prepare('SELECT id FROM users WHERE id > 0').pluck().all() as number[])
        .map(id => 'user-' + id))
      const dataDirs = new Set(['assets', 'diary-attachments', 'cache', 'cache/tts'])
      for (const name of [DB_NAME, DB_NAME + '-wal', DB_NAME + '-shm', NUVYN_MASTER_KEY_FILE_NAME]) ownedData.set(name, null)
      ownedVault.set('.nuvyn/vault-id', null)
      ownedVault.set(PAIRING_VAULT_PATH, null)
      const vaultDirs = new Set([...PROTECTED_ROOTS, 'attachments', 'attachments/images', '.nuvyn/attachment-trash'])
      const bundleEntries = readBundleEntries(db, schemaVersion)
      const bundleFiles = new Set<string>()
      const bundleDirs = new Set<string>()
      for (const entry of bundleEntries) {
        if (entry.kind === 'directory') {
          vaultDirs.add(entry.name)
          bundleDirs.add(entry.name)
        } else {
          requireMigration(!ownedVault.has(entry.name), 'invalid-note-bundle-registration')
          bundleFiles.add(entry.name)
          ownedVault.set(entry.name, entry)
        }
      }
      if (schemaVersion >= PROJECT_ATTACHMENT_SCHEMA_VERSION) {
        for (const row of db.prepare('SELECT * FROM vault_attachment_identities WHERE available=1 AND vault_key=?').iterate(vaultKey) as Iterable<VaultAttachmentIdentity>) {
          requireMigration(publicVaultAttachmentMime(row.path) === row.mime_type, 'reset-storage-unrecognized-entry')
          if (!ownedVault.has(row.path)) ownedVault.set(row.path, {size:row.byte_size,sha256:row.sha256,physical:[row.dev,row.ino,row.mtime]})
        }
      }
      const legacy = await collectLegacyBundleReferences(db, vault, bundleEntries, signal)
      for (const [name, evidence] of legacy.witnesses) {
        bundleFiles.add(name)
        ownedVault.set(name, evidence)
      }
      for (const [name, entry] of legacy.resources) {
        if (ownedVault.has(name)) continue
        bundleFiles.add(name)
        ownedVault.set(name, entry)
      }
      for (const file of [...ownedVault.keys(), ...bundleDirs]) {
        for (let parent = path.posix.dirname(file); parent !== '.' && parent !== '.nuvyn'; parent = path.posix.dirname(parent)) vaultDirs.add(parent)
      }
      return { pairing: pairing.identity.id, owner: (owner ?? 0) as number, instance, ownedVault, ownedData, vaultDirs, dataDirs, cacheUsers, bundleFiles, bundleDirs }
    } finally { db.close() }
  })()
  const { pairing, owner, instance, ownedVault, ownedData, vaultDirs, dataDirs, cacheUsers, bundleFiles, bundleDirs } = declarations
  const results = await Promise.allSettled((['vault', 'data'] as const).map(store => captureOwnedResetTree(source[store], (name, kind) => {
    if (restore && store === 'vault' && (name === '.gitignore' || name === '.gitattributes')) {
      requireMigration(kind === 'file', 'reset-storage-unrecognized-entry')
      return 'owned'
    }
    if (retainResetPath(store, name, kind)) return 'retain'
    if (name === '.nuvyn' && kind === 'directory') return 'container'
    if (store === 'vault') {
      if (name === '.git' || name.startsWith('.git/')) {
        requireMigration(!name.endsWith('.lock') && !name.startsWith('.git/worktrees') && !name.startsWith('.git/modules')
          && !name.endsWith('.promisor') && !/^\.git\/(?:shallow|info\/grafts|commondir|gitdir|objects\/info\/(?:http-)?alternates)$/.test(name),
          'external-or-dirty-git-layout')
        return 'owned'
      }
      if (kind === 'file' && ownedVault.has(name)) return 'owned'
      if (kind === 'directory' && (vaultDirs.has(name) || isValidPathSyntax(name) && PROTECTED_ROOTS.has(name.split('/')[0]!))) return 'owned'
    } else {
      if (kind === 'file' && (ownedData.has(name) || /^cache\/tts\/[a-f0-9]{64}\.mp3$/.test(name))) return 'owned'
      if (ownedSpeechCache(name, kind, cacheUsers)) return 'owned'
      if (kind === 'directory' && dataDirs.has(name)) return 'owned'
    }
    requireMigration(false, 'reset-storage-unrecognized-entry')
  }, signal, store)))
  const blockers = results.flatMap(result => {
    if (result.status === 'fulfilled') return []
    if (!(result.reason instanceof ResetStorageBlockers)) throw result.reason
    return [result.reason]
  })
  if (blockers.length) throw new ResetStorageBlockers('reset-storage-unrecognized-entry',
    blockers.reduce((count, error) => count + error.count, 0), blockers.flatMap(error => error.paths).slice(0, 30))
  const trees = results.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
  const sealed = new Set(trees[0]!.entries.map(entry => entry.kind + ':' + entry.name))
  const absent = [
    ...[...bundleFiles].filter(name => !sealed.has('file:' + name)),
    ...[...bundleDirs].filter(name => !sealed.has('directory:' + name)),
  ]
  if (absent.length) throw resetStorageBlockers('reset-note-bundle-entry-missing', 'vault', absent)
  for (const [i, tree] of trees.entries()) {
    const resources = i === 0 ? ownedVault : ownedData
    for (const entry of tree.entries) {
      const declaration = resources.get(entry.name)
      if (declaration && entry.kind === 'file') {
        if (entry.size !== declaration.size || entry.sha256 !== declaration.sha256) {
          throw resetStorageBlockers('reset-storage-content-changed', i === 0 ? 'vault' : 'data', [entry.name])
        }
        if (declaration.physical) {
          const stat = await lstat(path.join(tree.root, entry.name), { bigint: true })
          requireMigration([stat.dev, stat.ino, stat.mtimeNs].every((value, j) => String(value) === declaration.physical![j]),
            'reset-storage-identity-changed')
        }
      }
    }
  }
  const history = await validateHistoryAtVault(vault, trees[0]!.entries.map(entry => ({ ...entry, name: 'vault/' + entry.name })), signal)
  requireMigration(history || restore && !trees[0]!.entries.some(entry => entry.name === '.git'), 'reset-source-identity-invalid')
  return { pairing, owner, instance, history, vault: trees[0]!, data: trees[1]! }
}
