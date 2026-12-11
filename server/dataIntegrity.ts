import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { assertStoredMasterKeyCompatibility, resolveExistingMasterKey } from './ai/settings.js'
import { managedNoteImage } from '../shared/managedNoteImage.js'
import type {
  DataIntegrityDomain,
  DataIntegrityIssue,
  DataIntegrityReport,
  DataIntegritySeverity,
  DataIntegrityStatus,
} from '../shared/dataIntegrity.js'
import { LATEST_SCHEMA_VERSION } from './db.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { isIntegrityNotePath, scanKnowledgeIntegrity } from './knowledgeIntegrity.js'
import { parseStoredBoardScene } from './board/validation.js'
import { resolveSafeRelativePath } from './paths.js'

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

function issueId(issue: IssueInput): string {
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
  masterKeyEnv?: Pick<NodeJS.ProcessEnv, 'NUVYN_MASTER_KEY' | 'NUVYN_MASTER_KEY_FILE'>
  verifyPhysicalIdentity?: boolean
  signal?: AbortSignal
  now?: () => number
}): Promise<DataIntegrityReport> {
  const { db, vault, data } = options
  const signal = options.signal ?? new AbortController().signal
  const now = options.now ?? Date.now
  const verifyPhysicalIdentity = options.verifyPhysicalIdentity ?? true
  const issuesByKey = new Map<string, DataIntegrityIssue>()
  let complete = true
  let truncated = false

  function add(input: IssueInput): void {
    signal.throwIfAborted()
    const id = issueId(input)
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

  async function physicalFile(root: string, relative: string, readContent = true): Promise<{
    filename: string | null
    stat: Awaited<ReturnType<typeof fs.lstat>> | null
    unavailable: boolean
    bytes?: Buffer
  }> {
    signal.throwIfAborted()
    try {
      const filename = await resolveSafeRelativePath(root, relative, { signal })
      const stat = await fs.lstat(filename, { bigint: true })
      if (stat.isSymbolicLink() || !stat.isFile()) return { filename, stat, unavailable: true }
      if (!readContent) return { filename, stat, unavailable: false }
      if (stat.size > BigInt(MAX_HASH_BYTES)) return { filename, stat, unavailable: true }
      const bytes = await fs.readFile(filename)
      signal.throwIfAborted()
      const after = await fs.lstat(filename, { bigint: true })
      if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.mtimeNs !== stat.mtimeNs) {
        return { filename, stat: after, unavailable: true }
      }
      return { filename, stat, unavailable: false, bytes }
    } catch (error) {
      signal.throwIfAborted()
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { filename: null, stat: null, unavailable: false }
      return { filename: null, stat: null, unavailable: true }
    }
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
    if (!file.stat) {
      add({ domain: 'note', code: file.unavailable ? 'document-file-unverifiable' : 'document-file-missing',
        status: file.unavailable ? 'unverified' : 'missing', severity: file.unavailable ? 'critical' : 'missing-data',
        resource: relativeResource(row.path + '.md'), occurrences: 1 })
    } else if (file.unavailable) {
      add({ domain: 'note', code: 'document-file-unverifiable', status: 'unverified', severity: 'critical', resource: relativeResource(row.path + '.md'), occurrences: 1 })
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
  const trashedPaths = new Set<string>()
  const trashRows = db.prepare("SELECT * FROM attachment_trash WHERE state = 'trashed' ORDER BY id").all() as Array<ImageIdentity & { id: string }>
  for (const row of trashRows) {
    signal.throwIfAborted()
    if (row.vault_key !== currentVaultKey) {
      foreignImageCount += 1
      foreignVaultKeys.add(row.vault_key)
      continue
    }
    trashedPaths.add(row.path)
    const image = managedNoteImage(row.path)
    if (!image || image.id !== row.resource_id || image.mimeType !== row.mime_type) {
      add({ domain: 'attachments', code: 'trash-registration-mismatch', status: 'mismatched', severity: 'critical', resource: `trash/${row.id}`, occurrences: 1 })
      continue
    }
    const filename = `.nuvyn/attachment-trash/${row.id}${path.posix.extname(row.path)}`
    const file = await physicalFile(vault, filename)
    if (!file.stat) {
      add({ domain: 'attachments', code: file.unavailable ? 'trashed-image-unverifiable' : 'trashed-image-missing',
        status: file.unavailable ? 'unverified' : 'missing', severity: file.unavailable ? 'critical' : 'missing-data',
        resource: `trash/${row.id}`, occurrences: 1 })
      continue
    }
    if (!file.bytes || file.bytes.byteLength !== row.byte_size || createHash('sha256').update(file.bytes).digest('hex') !== row.sha256) {
      add({ domain: 'attachments', code: 'trashed-image-content-mismatch', status: 'mismatched', severity: 'critical', resource: `trash/${row.id}`, occurrences: 1 })
      continue
    }
    const stat = file.stat as typeof file.stat & { dev: bigint; ino: bigint; mtimeNs: bigint }
    if (verifyPhysicalIdentity && (String(stat.dev) !== row.dev || String(stat.ino) !== row.ino || String(stat.mtimeNs) !== row.mtime)) {
      add({ domain: 'attachments', code: 'trashed-image-generation-changed', status: 'mismatched', severity: 'repairable', resource: `trash/${row.id}`, occurrences: 1 })
    }
  }

  const identities = db.prepare('SELECT * FROM note_image_identity ORDER BY vault_key,path').all() as ImageIdentity[]
  const registeredCurrentImagePaths = new Set<string>()
  for (const row of identities) {
    signal.throwIfAborted()
    if (trashedPaths.has(row.path)) continue
    if (row.vault_key !== currentVaultKey) {
      foreignImageCount += 1
      foreignVaultKeys.add(row.vault_key)
      continue
    }
    registeredCurrentImagePaths.add(row.path)
    const image = managedNoteImage(row.path)
    if (!image || image.id !== row.resource_id || image.mimeType !== row.mime_type) {
      add({ domain: 'attachments', code: 'image-registration-mismatch', status: 'mismatched', severity: 'critical', resource: relativeResource(row.path), occurrences: 1 })
      continue
    }
    const file = await physicalFile(vault, row.path)
    if (!file.stat) {
      add({ domain: 'attachments', code: file.unavailable ? 'registered-image-unverifiable' : 'registered-image-missing',
        status: file.unavailable ? 'unverified' : 'missing', severity: file.unavailable ? 'critical' : 'missing-data',
        resource: relativeResource(row.path), occurrences: 1 })
      continue
    }
    if (!file.bytes || file.bytes.byteLength !== row.byte_size || createHash('sha256').update(file.bytes).digest('hex') !== row.sha256) {
      add({ domain: 'attachments', code: 'registered-image-content-mismatch', status: 'mismatched', severity: 'critical', resource: relativeResource(row.path), occurrences: 1 })
      continue
    }
    const stat = file.stat as typeof file.stat & { dev: bigint; ino: bigint; mtimeNs: bigint }
    if (verifyPhysicalIdentity && (String(stat.dev) !== row.dev || String(stat.ino) !== row.ino || String(stat.mtimeNs) !== row.mtime)) {
      add({ domain: 'attachments', code: 'image-generation-changed', status: 'mismatched', severity: 'repairable', resource: relativeResource(row.path), occurrences: 1 })
    }
  }
  if (foreignImageCount) {
    add({ domain: 'attachments', code: 'foreign-vault-registration', status: 'unverified', severity: 'informational', resource: 'other-vaults', occurrences: foreignImageCount })
    add({ domain: 'attachments', code: 'foreign-vault-records-retained', status: 'historical', severity: 'informational', resource: 'other-vaults', occurrences: foreignVaultKeys.size })
  }

  const imageDirectory = path.join(vault, 'attachments', 'images')
  const imageDirectoryStat = await fs.lstat(imageDirectory).catch(() => null)
  if (imageDirectoryStat?.isSymbolicLink() || imageDirectoryStat && !imageDirectoryStat.isDirectory()) {
    add({ domain: 'attachments', code: 'image-directory-unverifiable', status: 'unverified', severity: 'critical', resource: 'attachments/images', occurrences: 1 })
  } else if (imageDirectoryStat?.isDirectory()) {
    const directory = await fs.opendir(imageDirectory).catch(() => null)
    if (!directory) {
      complete = false
      add({ domain: 'attachments', code: 'image-directory-unverifiable', status: 'unverified', severity: 'critical', resource: 'attachments/images', occurrences: 1 })
    } else {
      for await (const entry of directory) {
        signal.throwIfAborted()
        const resourcePath = `attachments/images/${entry.name}`
        if (!managedNoteImage(resourcePath)) continue
        if (!entry.isFile()) {
          add({ domain: 'attachments', code: 'image-file-unverifiable', status: 'unverified', severity: 'critical', resource: relativeResource(resourcePath), occurrences: 1 })
        } else if (!registeredCurrentImagePaths.has(resourcePath) && !trashedPaths.has(resourcePath)) {
          add({ domain: 'attachments', code: 'image-file-unregistered', status: 'unregistered', severity: 'informational', resource: relativeResource(resourcePath), occurrences: 1 })
        }
      }
    }
  }

  const diaryRows = db.prepare('SELECT id, status, length(encrypted_metadata) AS metadata_size FROM diary_day_attachments ORDER BY id').all() as Array<{
    id: string; status: 'staged' | 'attached' | 'deleting'; metadata_size: number
  }>
  for (const row of diaryRows) {
    signal.throwIfAborted()
    if (!/^[a-f0-9-]{36}$/i.test(row.id)) {
      add({ domain: 'diary', code: 'diary-attachment-id-invalid', status: 'mismatched', severity: 'critical', resource: 'attachment/[invalid id]', occurrences: 1 })
      continue
    }
    if (row.status !== 'attached') {
      add({ domain: 'diary', code: 'diary-attachment-transition-pending', status: 'unverified', severity: 'critical', resource: `attachment/${row.id}`, occurrences: 1 })
      continue
    }
    const file = await physicalFile(data, `diary-attachments/${row.id}`)
    if (!file.stat) {
      add({ domain: 'diary', code: file.unavailable ? 'diary-attachment-unverifiable' : 'diary-attachment-missing',
        status: file.unavailable ? 'unverified' : 'missing', severity: file.unavailable ? 'critical' : 'missing-data',
        resource: `attachment/${row.id}`, occurrences: 1 })
    } else if (!file.bytes || file.bytes.byteLength < 29 || file.bytes.byteLength > 20 * 1024 ** 2 + 29
      || row.metadata_size < 29 || row.metadata_size > 20 * 1024 ** 2 + 29 || file.bytes[0] !== 1) {
      add({ domain: 'diary', code: 'diary-attachment-envelope-invalid', status: 'mismatched', severity: 'critical', resource: `attachment/${row.id}`, occurrences: 1 })
    } else {
      add({ domain: 'diary', code: 'diary-attachment-encrypted-content-unverified', status: 'unverified', severity: 'informational', resource: `attachment/${row.id}`, occurrences: 1 })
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
    if (row.storage_key !== row.id || row.storage_key.includes('/')) {
      add({ domain: 'board', code: 'board-asset-storage-key-invalid', status: 'mismatched', severity: 'critical', resource: `asset/${row.id}`, occurrences: 1 })
      continue
    }
    knownAssetKeys.add(row.storage_key)
    const file = await physicalFile(data, `assets/${row.storage_key}`)
    if (!file.stat) {
      add({ domain: 'board', code: 'board-asset-missing', status: 'missing', severity: 'missing-data', resource: `asset/${row.id}`, occurrences: 1 })
    } else if (!file.bytes || file.bytes.byteLength !== row.byte_size || createHash('sha256').update(file.bytes).digest('hex') !== row.sha256) {
      add({ domain: 'board', code: 'board-asset-content-mismatch', status: 'mismatched', severity: 'critical', resource: `asset/${row.id}`, occurrences: 1 })
    }
  }
  const boardAssetDir = await physicalFile(data, 'assets').catch(() => null)
  if (boardAssetDir && boardAssetDir.stat?.isDirectory()) {
    // Individual directory entries are checked without following links.
    const dir = await fs.opendir(path.join(data, 'assets')).catch(() => null)
    if (dir) {
      for await (const entry of dir) {
        signal.throwIfAborted()
        if (entry.isFile() && !knownAssetKeys.has(entry.name)) {
          add({ domain: 'board', code: 'board-asset-unregistered', status: 'unregistered', severity: 'informational', resource: `asset/${relativeResource(entry.name)}`, occurrences: 1 })
        }
      }
    }
  }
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
    WHERE owner_type = 'board' AND owner_id = ?
      AND purpose IN ('board-scene', 'board-thumbnail')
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
        (boardReferences.all(board.id) as Array<{ asset_id: string }>).map(row => row.asset_id), board.scene_version)
    } catch {
      add({ domain: 'board', code: 'board-scene-invalid', status: 'mismatched', severity: 'critical', resource: `board/${board.id}`, occurrences: 1 })
    }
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
      status: missing ? 'missing' : issue.severity === 'warning' ? 'unverified' : 'mismatched',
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
  if (versions.length !== 1 || versions[0] !== LATEST_SCHEMA_VERSION) {
    add({ domain: 'system', code: 'schema-version-mismatch', status: 'mismatched', severity: 'critical', resource: 'sqlite/schema_version', occurrences: 1 })
  }
  let masterKey: Buffer | undefined
  try {
    masterKey = resolveExistingMasterKey(options.masterKeyEnv ?? {}, path.join(data, '.nuvyn-master-key'))
    assertStoredMasterKeyCompatibility(db, masterKey)
  } catch {
    add({ domain: 'system', code: 'master-key-unavailable-or-mismatched', status: 'unverified', severity: 'critical', resource: 'master-key', occurrences: 1 })
  } finally {
    masterKey?.fill(0)
  }
  const pendingQueries: Array<[string, string]> = [
    ['history_metadata_operations', "SELECT count(*) FROM history_metadata_operations WHERE state IN ('prepared','compensating','ambiguous')"],
    ['history_metadata_restore_journal', 'SELECT count(*) FROM history_metadata_restore_journal'],
    ['note_batch_journal', 'SELECT count(*) FROM note_batch_journal'],
    ['note_import_journal', 'SELECT count(*) FROM note_import_journal'],
    ['attachment_trash', "SELECT count(*) FROM attachment_trash WHERE state NOT IN ('trashed','restored')"],
    ['asset_cleanup_journal', 'SELECT count(*) FROM asset_cleanup_journal'],
  ]
  for (const [resource, sql] of pendingQueries) {
    const count = db.prepare(sql).pluck().get() as number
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
