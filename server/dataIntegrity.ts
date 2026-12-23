import { hasInvalidActiveTransferGroups } from './ledger/transferGroup.js'
import { hasInvalidProjectReferences } from './projectIntegrity.js'
import { hasInvalidIncomeDeductions } from './ledger/domain.js'
import { LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION, PROJECT_SCHEMA_VERSION } from './databaseSchema.js'
import { createHash } from 'node:crypto'
import { constants, promises as fs, type BigIntStats, type Dirent } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { assertStoredMasterKeyCompatibility } from './ai/settings.js'
import { captureSourceMasterKey, type SourceMasterKey } from './migration/sourceMasterKey.js'
import { isAssetId } from '../shared/assetProtocol.js'
import { managedNoteImage } from '../shared/managedNoteImage.js'
import type {
  DataIntegrityDomain,
  DataIntegrityIssue,
  DataIntegrityReport,
} from '../shared/dataIntegrity.js'
import { pendingHistoryMetadataOperations } from './history/pendingMetadataOperations.js'
import { LATEST_SCHEMA_VERSION } from './db.js'
import { isDiaryAttachmentEnvelope, isDiaryAttachmentUuid } from './diaryAttachments/envelope.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { isBundleImageTrashIdentity, readBundleEntries } from './noteBundleOwnership.js'
import { isIntegrityNotePath, scanKnowledgeIntegrity } from './knowledgeIntegrity.js'
import { BOARD_REFERENCE_OWNER_TYPE, BOARD_SCENE_REFERENCE_PURPOSE } from './board/types.js'
import { parseStoredBoardScene } from './board/validation.js'
import { resolveSafeRelativePathDetailed, SafePathChangedError, UnsafeRelativePathError, verifySafePathResolution } from './paths.js'

const MAX_ISSUES = 5_000
const MAX_NOTE_FILES = 40_000
const MAX_DEPTH = 64
const MAX_HASH_BYTES = 32 * 1024 * 1024
const activeScans = new Set<string>()

export class DataIntegrityScanBusyError extends Error {
  readonly code = 'data-integrity-busy'
}

type IssueInput = Omit<DataIntegrityIssue, 'id'>
type ImageIdentity = {
  path: string
  mime_type: string
  dev: string
  ino: string
  mtime: string
  byte_size: number
  sha256: string
  vault_key: string
  resource_id: string
}

function relativeResource(value: string): string {
  if (!value || value.startsWith('/') || value.includes('\\') || value.includes('\0')
    || value.split('/').some(part => part === '..' || part === '.')) return '[invalid path]'
  return value
}

export function dataIntegrityIssueId(issue: Pick<IssueInput, 'domain' | 'code' | 'resource'>): string {
  return createHash('sha256')
    .update(`${issue.domain}\0${issue.code}\0${issue.resource}`)
    .digest('hex')
    .slice(0, 24)
}

export async function scanDataIntegrity(options: {
  db: Database
  vault: string
  data: string
  vaultKey?: string
  verifyPhysicalIdentity?: boolean
  expectedSchemaVersion?: number
  onUndecryptedDiaryAttachment?: (resource: string) => void
  signal?: AbortSignal
  now?: () => number
} & SourceMasterKey): Promise<DataIntegrityReport> {
  const { db, vault, data } = options
  const signal = options.signal ?? new AbortController().signal
  const now = options.now ?? Date.now
  const verifyPhysicalIdentity = options.verifyPhysicalIdentity ?? true
  const issuesByKey = new Map<string, DataIntegrityIssue>()
  let complete = true
  let truncated = false

  function add(input: IssueInput): void {
    signal.throwIfAborted()
    const id = dataIntegrityIssueId(input)
    const existing = issuesByKey.get(id)
    if (existing) {
      existing.occurrences += input.occurrences
      return
    }
    if (issuesByKey.size >= MAX_ISSUES) {
      truncated = true
      complete = false
      return
    }
    issuesByKey.set(id, { ...input, id })
  }

  type PhysicalFile =
    | { state: 'verified'; stat: BigIntStats; bytes: Buffer }
    | { state: 'missing' | 'unverified' | 'unsafe' | 'changed' }

  const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code
  const sameFile = (before: BigIntStats, after: BigIntStats) =>
    before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mode === after.mode && before.mtimeNs === after.mtimeNs
    && before.ctimeNs === after.ctimeNs && before.nlink === after.nlink

  async function physicalFile(root: string, relative: string, readContent = true): Promise<PhysicalFile> {
    signal.throwIfAborted()
    let inspected = false
    try {
      const rootStat = await fs.lstat(root, { bigint: true })
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return { state: 'unsafe' }
      let resolution
      try {
        resolution = await resolveSafeRelativePathDetailed(root, relative, { signal, allowMissingAncestor: true })
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof UnsafeRelativePathError) return { state: 'unsafe' }
        throw error
      }
      inspected = true
      const rootAtResolution = resolution.identities[0]
      if (!rootAtResolution || Number(rootStat.dev) !== rootAtResolution.dev || Number(rootStat.ino) !== rootAtResolution.ino) return { state: 'changed' }
      if (resolution.missingAt) {
        // Reprove the entire existing chain and the first absent entry,
        // rather than comparing only the Vault root for nested paths.
        await verifySafePathResolution(resolution)
        try { await fs.lstat(resolution.missingAt) }
        catch (error) {
          if (errorCode(error) !== 'ENOENT') throw error
          await verifySafePathResolution(resolution)
          return { state: 'missing' }
        }
        return { state: 'changed' }
      }
      const stat = await fs.lstat(resolution.absolute, { bigint: true })
      if (stat.isSymbolicLink() || !stat.isFile()) return { state: 'unsafe' }
      await verifySafePathResolution(resolution)
      if (!readContent) {
        const after = await fs.lstat(resolution.absolute, { bigint: true })
        await verifySafePathResolution(resolution)
        if (!sameFile(stat, after)) return { state: 'changed' }
        return { state: 'verified', stat, bytes: Buffer.alloc(0) }
      }
      if (stat.size > BigInt(MAX_HASH_BYTES)) return { state: 'unverified' }
      const handle = await fs.open(resolution.absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const opened = await handle.stat({ bigint: true })
        if (!sameFile(stat, opened)) return { state: 'changed' }
        const bytes = Buffer.alloc(Number(stat.size))
        let offset = 0
        while (offset < bytes.length) {
          signal.throwIfAborted()
          const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
          if (bytesRead === 0) return { state: 'changed' }
          offset += bytesRead
        }
        signal.throwIfAborted()
        const after = await handle.stat({ bigint: true })
        await verifySafePathResolution(resolution)
        const afterPath = await fs.lstat(resolution.absolute, { bigint: true })
        if (!sameFile(stat, after) || !sameFile(stat, afterPath)) return { state: 'changed' }
        return { state: 'verified', stat, bytes }
      } finally {
        await handle.close()
      }
    } catch (error) {
      signal.throwIfAborted()
      const changed = error instanceof SafePathChangedError && (!error.cause || errorCode(error.cause) === 'ENOENT')
      return { state: inspected && (errorCode(error) === 'ENOENT' || changed)
        ? 'changed' : 'unverified' }
    }
  }

  function addPhysicalIssue(
    domain: DataIntegrityDomain, prefix: string, resource: string, state: Exclude<PhysicalFile['state'], 'verified'>,
  ) {
    const missing = state === 'missing'
    const suffix = missing ? 'missing'
      : domain === 'board' && state === 'unsafe' ? 'unsafe'
      : domain === 'board' && state === 'changed' ? 'changed-during-inspection' : 'unverifiable'
    add({ domain, code: `${prefix}-${suffix}`, resource, occurrences: 1,
      status: missing ? 'missing' : 'unverified', severity: missing ? 'missing-data' : 'critical' })
  }

  const documents = db.prepare('SELECT id, path FROM documents ORDER BY path').all() as Array<{ id: string; path: string }>
  const knownNotePaths = new Set<string>()
  for (const row of documents) {
    signal.throwIfAborted()
    if (!isIntegrityNotePath(row.path)) {
      add({ domain: 'note', code: 'document-path-invalid', status: 'mismatched', severity: 'critical', resource: relativeResource(row.path), occurrences: 1 })
      continue
    }
    knownNotePaths.add(row.path)
    // This pass only checks existence and filesystem type. The existing
    // bounded dependency scan below reads Markdown during explicit inspection.
    const file = await physicalFile(vault, row.path + '.md', false)
    if (file.state !== 'verified') {
      addPhysicalIssue('note', 'document-file', relativeResource(row.path + '.md'), file.state)
    }
  }

  const beforeVault = await fs.lstat(vault).catch(() => null)
  if (!beforeVault?.isDirectory() || beforeVault.isSymbolicLink()) {
    add({ domain: 'note', code: 'vault-root-unavailable', status: 'unverified', severity: 'critical', resource: 'vault', occurrences: 1 })
    complete = false
  } else {
    let fileCount = 0
    async function walk(relative: string, depth: number): Promise<void> {
      signal.throwIfAborted()
      if (depth > MAX_DEPTH) {
        complete = false
        add({ domain: 'note', code: 'vault-scan-depth-limit', status: 'unverified', severity: 'informational', resource: 'vault', occurrences: 1 })
        return
      }
      const directoryPath = relative ? path.join(vault, ...relative.split('/')) : vault
      let directory
      try {
        const stat = await fs.lstat(directoryPath)
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('not-directory')
        directory = await fs.opendir(directoryPath)
      } catch {
        complete = false
        add({ domain: 'note', code: 'vault-scan-incomplete', status: 'unverified', severity: 'informational', resource: relativeResource(relative || 'vault'), occurrences: 1 })
        return
      }
      for await (const entry of directory) {
        signal.throwIfAborted()
        const child = relative ? `${relative}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (entry.name === '.git' || entry.name === '.nuvyn') continue
          await walk(child, depth + 1)
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          fileCount += 1
          if (fileCount > MAX_NOTE_FILES) {
            complete = false
            add({ domain: 'note', code: 'vault-file-limit', status: 'unverified', severity: 'informational', resource: 'vault', occurrences: 1 })
            return
          }
          const logicalPath = child.slice(0, -3)
          if (isIntegrityNotePath(logicalPath) && !knownNotePaths.has(logicalPath)) {
            add({ domain: 'note', code: 'document-registration-missing', status: 'unregistered', severity: 'informational', resource: relativeResource(child), occurrences: 1 })
          }
        }
      }
    }
    await walk('', 0)
    const afterVault = await fs.lstat(vault).catch(() => null)
    if (!afterVault || beforeVault.dev !== afterVault.dev || beforeVault.ino !== afterVault.ino
      || beforeVault.mtimeMs !== afterVault.mtimeMs) {
      complete = false
      add({ domain: 'note', code: 'vault-changed-during-inspection', status: 'unverified', severity: 'critical', resource: 'vault', occurrences: 1 })
    }
  }

  const currentVaultKey = options.vaultKey ?? attachmentVaultKey(vault)
  let foreignImageCount = 0
  const foreignVaultKeys = new Set<string>()
  const trashedPaths = new Map<string, ImageIdentity>()
  const trashRows = db.prepare("SELECT * FROM attachment_trash WHERE state = 'trashed' ORDER BY id").all() as Array<ImageIdentity & { id: string }>
  for (const row of trashRows) {
    signal.throwIfAborted()
    if (row.vault_key !== currentVaultKey) {
      foreignImageCount += 1
      foreignVaultKeys.add(row.vault_key)
      continue
    }
    trashedPaths.set(row.path, row)
    const image = managedNoteImage(row.path)
    if (!(image?.id === row.resource_id && image.mimeType === row.mime_type) && !isBundleImageTrashIdentity(row)) {
      add({ domain: 'attachments', code: 'trash-registration-mismatch', status: 'mismatched', severity: 'critical', resource: `trash/${row.id}`, occurrences: 1 })
      continue
    }
    const activeFile = await physicalFile(vault, row.path, false)
    if (activeFile.state !== 'missing') {
      add({ domain: 'attachments', code: 'trashed-image-active-path-conflict', status: 'mismatched', severity: 'critical', resource: relativeResource(row.path), occurrences: 1 })
    }
    const filename = `.nuvyn/attachment-trash/${row.id}${path.posix.extname(row.path)}`
    const file = await physicalFile(vault, filename)
    if (file.state !== 'verified') {
      addPhysicalIssue('attachments', 'trashed-image', `trash/${row.id}`, file.state)
      continue
    }
    if (file.bytes.byteLength !== row.byte_size || createHash('sha256').update(file.bytes).digest('hex') !== row.sha256) {
      add({ domain: 'attachments', code: 'trashed-image-content-mismatch', status: 'mismatched', severity: 'critical', resource: `trash/${row.id}`, occurrences: 1 })
      continue
    }
    const { stat } = file
    if (verifyPhysicalIdentity && (String(stat.dev) !== row.dev || String(stat.ino) !== row.ino || String(stat.mtimeNs) !== row.mtime)) {
      add({ domain: 'attachments', code: 'trashed-image-generation-changed', status: 'mismatched', severity: 'repairable', resource: `trash/${row.id}`, occurrences: 1 })
    }
  }

  const identities = db.prepare('SELECT * FROM note_image_identity ORDER BY vault_key,path').all() as ImageIdentity[]
  const registeredCurrentImagePaths = new Set<string>()
  for (const row of identities) {
    signal.throwIfAborted()
    if (row.vault_key !== currentVaultKey) {
      foreignImageCount += 1
      foreignVaultKeys.add(row.vault_key)
      continue
    }
    // A current trash row only accounts for the current Vault registration.
    const trash = trashedPaths.get(row.path)
    if (trash) {
      if (trash.resource_id !== row.resource_id || trash.mime_type !== row.mime_type || trash.sha256 !== row.sha256
        || trash.byte_size !== row.byte_size || trash.dev !== row.dev || trash.ino !== row.ino || trash.mtime !== row.mtime) {
        add({ domain: 'attachments', code: 'trashed-image-registration-mismatch', status: 'mismatched', severity: 'critical', resource: relativeResource(row.path), occurrences: 1 })
      }
      continue
    }
    registeredCurrentImagePaths.add(row.path)
    const image = managedNoteImage(row.path)
    if (!image || image.id !== row.resource_id || image.mimeType !== row.mime_type) {
      add({ domain: 'attachments', code: 'image-registration-mismatch', status: 'mismatched', severity: 'critical', resource: relativeResource(row.path), occurrences: 1 })
      continue
    }
    const file = await physicalFile(vault, row.path)
    if (file.state !== 'verified') {
      addPhysicalIssue('attachments', 'registered-image', relativeResource(row.path), file.state)
      continue
    }
    if (file.bytes.byteLength !== row.byte_size || createHash('sha256').update(file.bytes).digest('hex') !== row.sha256) {
      add({ domain: 'attachments', code: 'registered-image-content-mismatch', status: 'mismatched', severity: 'critical', resource: relativeResource(row.path), occurrences: 1 })
      continue
    }
    const { stat } = file
    if (verifyPhysicalIdentity && (String(stat.dev) !== row.dev || String(stat.ino) !== row.ino || String(stat.mtimeNs) !== row.mtime)) {
      add({ domain: 'attachments', code: 'image-generation-changed', status: 'mismatched', severity: 'repairable', resource: relativeResource(row.path), occurrences: 1 })
    }
  }
  if (foreignImageCount) {
    add({ domain: 'attachments', code: 'foreign-vault-registration', status: 'unverified', severity: 'informational', resource: 'other-vaults', occurrences: foreignImageCount })
    add({ domain: 'attachments', code: 'foreign-vault-records-retained', status: 'historical', severity: 'informational', resource: 'other-vaults', occurrences: foreignVaultKeys.size })
  }

  async function scanAssetDirectory(
    root: string, relative: string, visit: (entry: Dirent) => void,
    domain: DataIntegrityDomain, code: string,
  ) {
    let resolved = false
    try {
      const resolution = await resolveSafeRelativePathDetailed(root, relative, { signal })
      resolved = true
      const stat = await fs.lstat(resolution.absolute)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new UnsafeRelativePathError('asset directory is unsafe')
      for await (const entry of await fs.opendir(resolution.absolute)) {
        signal.throwIfAborted()
        visit(entry)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (!resolved && errorCode(error) === 'ENOENT' && await fs.lstat(root).then(stat => stat.isDirectory(), () => false)) return
      complete = false
      add({ domain, code, status: 'unverified', severity: 'critical', resource: relative, occurrences: 1 })
    }
  }

  await scanAssetDirectory(vault, 'attachments/images', (entry) => {
    const resourcePath = `attachments/images/${entry.name}`
    if (!managedNoteImage(resourcePath)) return
    if (!entry.isFile()) {
      add({ domain: 'attachments', code: 'image-file-unverifiable', status: 'unverified', severity: 'critical', resource: relativeResource(resourcePath), occurrences: 1 })
    } else if (!registeredCurrentImagePaths.has(resourcePath) && !trashedPaths.has(resourcePath)) {
      add({ domain: 'attachments', code: 'image-file-unregistered', status: 'unregistered', severity: 'informational', resource: relativeResource(resourcePath), occurrences: 1 })
    }
  }, 'attachments', 'image-directory-unverifiable')

  // Check physical presence and envelope shape without decrypting private
  // content. That scope limit is not a data issue for a valid envelope.
  const diaryRows = db.prepare(`
    SELECT id, status, length(encrypted_metadata) AS metadata_size, substr(encrypted_metadata, 1, 1) AS metadata_prefix
    FROM diary_day_attachments ORDER BY id
  `).all() as Array<{ id: string; status: string; metadata_size: number; metadata_prefix: Buffer }>
  const hasDiaryConfig = Boolean(db.prepare('SELECT 1 FROM diary_access_config WHERE id = 1').get())
  for (const row of diaryRows) {
    signal.throwIfAborted()
    if (!isDiaryAttachmentUuid(row.id)) {
      add({ domain: 'diary', code: 'diary-attachment-id-invalid', status: 'mismatched', severity: 'critical', resource: 'attachment/[invalid id]', occurrences: 1 })
      continue
    }
    if (row.status !== 'attached') {
      add({ domain: 'diary', code: 'diary-attachment-transition-pending', status: 'unverified', severity: 'critical', resource: `attachment/${row.id}`, occurrences: 1 })
      continue
    }
    const resource = `attachment/${row.id}`
    const file = await physicalFile(data, `diary-attachments/${row.id}`)
    if (file.state !== 'verified') addPhysicalIssue('diary', 'diary-attachment', resource, file.state)
    if (!hasDiaryConfig || !isDiaryAttachmentEnvelope(row.metadata_size, row.metadata_prefix?.[0])
      || (file.state === 'verified' && !isDiaryAttachmentEnvelope(file.bytes.byteLength, file.bytes[0]))) {
      add({ domain: 'diary', code: 'diary-attachment-envelope-invalid', status: 'mismatched', severity: 'critical', resource, occurrences: 1 })
    } else if (file.state === 'verified') {
      options.onUndecryptedDiaryAttachment?.(resource)
    }
  }

  const pendingAssets = db.prepare('SELECT asset_id FROM asset_cleanup_journal ORDER BY asset_id').all() as Array<{ asset_id: string }>
  for (const pending of pendingAssets) {
    add({ domain: 'board', code: 'board-asset-cleanup-pending', status: 'unverified', severity: 'critical', resource: `asset/${pending.asset_id}`, occurrences: 1 })
  }
  const assets = db.prepare(`
    SELECT assets.id, assets.storage_key, assets.byte_size, assets.sha256
    FROM assets
    WHERE NOT EXISTS (SELECT 1 FROM asset_cleanup_journal WHERE asset_id = assets.id)
    ORDER BY assets.id
  `).all() as Array<{ id: string; storage_key: string; byte_size: number; sha256: string }>
  const knownAssetKeys = new Set<string>()
  for (const row of assets) {
    signal.throwIfAborted()
    if (!isAssetId(row.id) || row.storage_key !== row.id) {
      add({ domain: 'board', code: 'board-asset-storage-key-invalid', status: 'mismatched', severity: 'critical', resource: `asset/${row.id}`, occurrences: 1 })
      continue
    }
    knownAssetKeys.add(row.storage_key)
    const file = await physicalFile(data, `assets/${row.storage_key}`)
    if (file.state !== 'verified') {
      addPhysicalIssue('board', 'board-asset', `asset/${row.id}`, file.state)
    } else if (file.bytes.byteLength !== row.byte_size || createHash('sha256').update(file.bytes).digest('hex') !== row.sha256) {
      add({ domain: 'board', code: 'board-asset-content-mismatch', status: 'mismatched', severity: 'critical', resource: `asset/${row.id}`, occurrences: 1 })
    }
  }
  await scanAssetDirectory(data, 'assets', (entry) => {
    if (entry.isFile() && !knownAssetKeys.has(entry.name)) {
      add({ domain: 'board', code: 'board-asset-unregistered', status: 'unregistered', severity: 'informational', resource: `asset/${relativeResource(entry.name)}`, occurrences: 1 })
    }
  }, 'board', 'board-asset-directory-unverifiable')
  const orphanBoardReferences = db.prepare(`
    SELECT owner_id, purpose FROM asset_references
    WHERE owner_type = 'board'
      AND NOT EXISTS (SELECT 1 FROM boards WHERE boards.id = asset_references.owner_id)
    ORDER BY owner_id, purpose
  `).all() as Array<{ owner_id: string; purpose: string }>
  for (const row of orphanBoardReferences) {
    add({ domain: 'board', code: 'board-asset-reference-owner-missing', status: 'orphaned', severity: 'critical', resource: `board/${row.owner_id}/${row.purpose}`, occurrences: 1 })
  }

  const boards = db.prepare(`
    SELECT boards.id, board_scenes.engine, board_scenes.scene_version,
      board_scenes.engine_data_json, board_scenes.persistent_app_state_json
    FROM boards LEFT JOIN board_scenes ON board_scenes.board_id = boards.id
    ORDER BY boards.id
  `).all() as Array<{
    id: string; engine: string | null; scene_version: number | null;
    engine_data_json: string | null; persistent_app_state_json: string | null
  }>
  const boardReferences = db.prepare(`
    SELECT asset_id FROM asset_references
    WHERE owner_type = ? AND owner_id = ? AND purpose = ?
    ORDER BY asset_id
  `)
  for (const board of boards) {
    signal.throwIfAborted()
    if (!board.engine || board.scene_version === null || board.engine_data_json === null || board.persistent_app_state_json === null) {
      add({ domain: 'board', code: 'board-scene-missing', status: 'missing', severity: 'critical', resource: `board/${board.id}`, occurrences: 1 })
      continue
    }
    try {
      parseStoredBoardScene(board.engine_data_json, board.persistent_app_state_json,
        (boardReferences.all(BOARD_REFERENCE_OWNER_TYPE, board.id, BOARD_SCENE_REFERENCE_PURPOSE) as Array<{ asset_id: string }>)
          .map(row => row.asset_id), board.scene_version)
    } catch {
      add({ domain: 'board', code: 'board-scene-invalid', status: 'mismatched', severity: 'critical', resource: `board/${board.id}`, occurrences: 1 })
    }
  }

  try {
    for (const entry of readBundleEntries(db, options.expectedSchemaVersion ?? LATEST_SCHEMA_VERSION)) {
      signal.throwIfAborted()
      let state: 'verified' | 'missing' | 'mismatched' | 'unverified'
      if (entry.kind === 'directory') {
        try {
          const dir = await resolveSafeRelativePathDetailed(vault, entry.name, { signal, allowMissingAncestor: true })
          await verifySafePathResolution({ ...dir, identities: dir.identities.map(step => ({ ...step, isFinal: false })) })
          state = dir.missingAt ? 'missing' : (await fs.lstat(dir.absolute)).isDirectory() ? 'verified' : 'mismatched'
        } catch { state = 'unverified' }
      } else {
        const file = await physicalFile(vault, entry.name)
        state = file.state === 'verified'
          ? file.bytes.length === entry.size && createHash('sha256').update(file.bytes).digest('hex') === entry.sha256 ? 'verified' : 'mismatched'
          : file.state === 'missing' ? 'missing' : 'unverified'
      }
      if (state !== 'verified') add({ domain: 'note', code: 'note-bundle-entry-' + state, status: state,
        severity: 'critical', resource: relativeResource(entry.name), occurrences: 1 })
    }
  } catch {
    signal.throwIfAborted()
    add({ domain: 'note', code: 'note-bundle-registration-invalid', status: 'unverified',
      severity: 'critical', resource: 'notes', occurrences: 1 })
  }

  const knowledge = await scanKnowledgeIntegrity({ root: vault, dataDirectory: data, db, signal, now })
  if (knowledge.state !== 'completed') {
    complete = false
    add({ domain: 'note', code: `note-reference-scan-${knowledge.state}`, status: 'unverified', severity: 'critical', resource: 'notes', occurrences: Math.max(1, knowledge.incomplete) })
  }
  for (const issue of knowledge.issues) {
    const domain: DataIntegrityDomain = issue.category === 'asset' ? 'attachments'
      : issue.category === 'board' ? 'board' : 'note'
    const missing = issue.reason.startsWith('missing-')
    add({
      domain,
      code: `markdown-reference-${issue.reason}`,
      status: issue.reason === 'board-in-trash' ? 'historical' : missing ? 'missing' : issue.severity === 'warning' ? 'unverified' : 'mismatched',
      severity: 'informational',
      resource: relativeResource(`${issue.source.path}.md:${issue.source.line}`),
      occurrences: 1,
    })
  }

  const foreignKeys = db.pragma('foreign_key_check') as Array<{ table: string; rowid: number | null; parent: string; fkid: number }>
  for (const row of foreignKeys) {
    const domain: DataIntegrityDomain = row.table.startsWith('ledger_') ? 'ledger' : 'system'
    add({ domain, code: 'foreign-key-violation', status: 'mismatched', severity: 'critical', resource: `${row.table}/${row.rowid ?? 'without-rowid'}`, occurrences: 1 })
  }
  const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
    add({ domain: 'system', code: 'sqlite-integrity-failed', status: 'unrecoverable', severity: 'critical', resource: 'sqlite', occurrences: integrity.length || 1 })
  }
  const versions = db.prepare('SELECT version FROM schema_version').pluck().all() as number[]
  if (versions.length !== 1 || versions[0] !== (options.expectedSchemaVersion ?? LATEST_SCHEMA_VERSION)) {
    add({ domain: 'system', code: 'schema-version-mismatch', status: 'mismatched', severity: 'critical', resource: 'sqlite/schema_version', occurrences: 1 })
  }
  if (versions.length === 1 && versions[0]! >= 28 && hasInvalidActiveTransferGroups(db)) {
    add({ domain: 'ledger', code: 'transfer-group-invalid', status: 'mismatched',
      severity: 'critical', resource: 'ledger_transactions', occurrences: 1 })
  }
  if (versions.length === 1 && versions[0]! >= LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION && hasInvalidIncomeDeductions(db)) {
    add({ domain: 'ledger', code: 'income-deductions-invalid', status: 'mismatched',
      severity: 'critical', resource: 'ledger_transactions', occurrences: 1 })
  }
  if (versions.length === 1 && versions[0]! >= PROJECT_SCHEMA_VERSION && hasInvalidProjectReferences(db)) {
    // Do not include resource IDs, kinds or counts of inaccessible Diary links.
    add({ domain: 'system', code: 'project-reference-inconsistent', status: 'mismatched',
      severity: 'critical', resource: 'projects', occurrences: 1 })
  }
  let masterKey: Buffer | undefined
  try {
    const keySource = captureSourceMasterKey(options, data)
    masterKey = keySource.key
    assertStoredMasterKeyCompatibility(db, masterKey)
    keySource.assertUnchanged()
  } catch {
    add({ domain: 'system', code: 'master-key-unavailable-or-mismatched', status: 'unverified', severity: 'critical', resource: 'master-key', occurrences: 1 })
  } finally {
    masterKey?.fill(0)
  }
  const pendingQueries: Array<[string, string]> = [
    ['note_batch_journal', 'SELECT count(*) FROM note_batch_journal'],
    ['note_import_journal', 'SELECT count(*) FROM note_import_journal'],
    ['attachment_trash', "SELECT count(*) FROM attachment_trash WHERE state NOT IN ('trashed','restored')"],
    ['asset_cleanup_journal', 'SELECT count(*) FROM asset_cleanup_journal'],
  ]
  const { captures, restores } = pendingHistoryMetadataOperations(db)
  const pending: Array<[string, number]> = [
    ['history_metadata_operations', captures],
    ['history_metadata_restore_journal', restores],
    ...pendingQueries.map(([resource, sql]): [string, number] => [resource, db.prepare(sql).pluck().get() as number]),
  ]
  for (const [resource, count] of pending) {
    if (count) add({ domain: 'system', code: 'cross-store-operation-pending', status: 'unverified', severity: 'critical', resource, occurrences: count })
  }

  const domains = (['note', 'attachments', 'diary', 'board', 'ledger', 'system'] as const).map(domain => {
    const domainIssues = [...issuesByKey.values()].filter(issue => issue.domain === domain)
    return {
      domain,
      issueCount: domainIssues.reduce((sum, issue) => sum + issue.occurrences, 0),
      status: domainIssues.some(issue => issue.status === 'unverified')
        ? 'not-verified' as const
        : domainIssues.length ? 'issues' as const : 'clean' as const,
    }
  })
  return {
    checkedAt: now(),
    complete,
    truncated,
    domains,
    issues: [...issuesByKey.values()],
  }
}

export async function scanDataIntegrityExclusive(options: Parameters<typeof scanDataIntegrity>[0]): Promise<DataIntegrityReport> {
  const key = `${path.resolve(options.vault)}\0${path.resolve(options.data)}`
  if (activeScans.has(key)) throw new DataIntegrityScanBusyError()
  activeScans.add(key)
  try {
    return await scanDataIntegrity(options)
  } finally {
    activeScans.delete(key)
  }
}
