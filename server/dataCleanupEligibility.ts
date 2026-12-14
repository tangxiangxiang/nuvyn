import { createHash } from 'node:crypto'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { isLegacyDiaryRegistrationIssue, type DataIntegrityReport, type HistoricalCleanupPreview } from '../shared/dataIntegrity.js'
import { DIARY_ROOT, diaryDateFromPath } from '../shared/diaryProtocol.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { validateArchive, type Registration } from './dataCleanupArchive.js'
import { readCleanupNote, type ArchivedNote } from './dataCleanupNotes.js'
import { findNoteRepairHistory } from './dataRepairHistory.js'
import { assertPathNotOwnedByFolderMove } from './folderMoveJournalOwnership.js'
import { readExistingNuvynVaultId, run as git } from './history/git.js'
import { assertNoPendingCutover } from './migration/cutoverGate.js'
import { checkDatabase, DB_NAME } from './migration/database.js'
import { requireMigration } from './migration/errors.js'
import { inspectStoragePairing, type PairingIdentity } from './migration/pairing.js'
import { resolveSafeRelativePathDetailed, verifySafePathResolution } from './paths.js'
import { checkOnlineWorkspace, getServingMigrationWorkspace } from './migration/onlineWorkspace.js'
import { scanSourceVault } from './migration/snapshot.js'
import { portableKey, type Node } from './migration/inventory.js'
import { recoveryMarkerPrefix } from './technicalNamespace.js'

export type CleanupCandidates = {
  pairing: PairingIdentity; history: string; inventory: Node[]
  images: Map<string, Registration>; notes: Map<string, ArchivedNote>
}
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

async function generation(filename: string, file = false) {
  const stat = await lstat(filename, { bigint: true })
  requireMigration(stat.ino > 0n && (file ? stat.isFile() && stat.nlink === 1n : stat.isDirectory()), 'data-repair-storage-unverified')
  return [filename, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]
}

export async function cleanupCandidates(db: Database, vault: string, report: DataIntegrityReport,
  notes: HistoricalCleanupPreview['missingNotes']['items'], images: HistoricalCleanupPreview['foreignImages']['items'],
  rows: Registration[], signal: AbortSignal) {
  const data = path.dirname(db.name)
  const pair = await inspectStoragePairing(db, vault)
  const critical = report.issues.filter(issue => issue.severity === 'critical')
  if (pair.state !== 'paired' || !pair.identity || !report.complete || report.truncated
    || critical.some(issue => !isLegacyDiaryRegistrationIssue(issue))) return
  // A canonical legacy Diary registration can have its own archive reviewed.
  // Never give a Note or image a selection while a critical finding remains.
  const legacyOnly = critical.length > 0
  const history = await readExistingNuvynVaultId(vault)
  if (!history || db.name !== path.join(await realpath(data), DB_NAME) || vault !== await realpath(vault)) return
  await Promise.all([vault, data].map(assertNoPendingCutover))
  const workspace = getServingMigrationWorkspace()
  if (!workspace) return
  await checkOnlineWorkspace(workspace, { vault, data }, 'repair')
  checkDatabase(db)
  const pairing = pair.identity
  const binding = [pairing, history, await generation(vault), await generation(data), await generation(db.name, true)]

  const key = attachmentVaultKey(vault)
  const inventory = await scanSourceVault(vault, signal)
  const result: CleanupCandidates = { pairing, history, inventory, images: new Map(), notes: new Map() }
  const physicalIds = new Set<string>()
  const physicalPaths = new Set<string>()
  for (const node of inventory) {
    physicalPaths.add(portableKey(node.name))
    if (node.name.toLowerCase() === 'attachments/images') binding.push(await generation(path.join(vault, node.name)))
    if (node.name.toLowerCase().startsWith('attachments/images/')) {
      physicalIds.add(path.posix.basename(node.name).split('.')[0]!.toLowerCase())
    }
  }
  const paths = new Map<string, number>()
  const identities = new Map<string, number>()
  for (const row of db.prepare('SELECT resource_id, path FROM note_image_identity').iterate() as Iterable<{ resource_id: string; path: string }>) {
    const id = String(row.resource_id).toLowerCase()
    const name = portableKey(String(row.path))
    paths.set(name, (paths.get(name) ?? 0) + 1)
    identities.set(id, (identities.get(id) ?? 0) + 1)
  }
  const asset = db.prepare('SELECT 1 FROM assets WHERE id=? COLLATE NOCASE')
  for (const [i, item] of images.entries()) {
    signal.throwIfAborted()
    if (legacyOnly || item.protection !== 'review-required') continue
    const row = rows[i]!
    if (physicalIds.has(row.resource_id.toLowerCase())) { item.protection = 'physical'; continue }
    if (paths.get(portableKey(row.path)) !== 1 || identities.get(row.resource_id.toLowerCase()) !== 1 || asset.get(row.resource_id)) {
      item.protection = 'conflict'
      continue
    }
    try {
      validateArchive({ format: 'nuvyn-historical-image-cleanup', version: 1, history, pairing, registrations: [row] }, key)
    } catch { item.protection = 'invalid-registration'; continue }
    item.selection = digest(JSON.stringify([binding, row]))
    result.images.set(item.selection, row)
  }
  const ambiguous = report.issues.some(issue => issue.code === 'document-registration-missing')
  // The public integrity projection strips target paths. If it finds a
  // protected or unresolved document target, we cannot rule out this Diary.
  const uncertainDiaryReferences = report.issues.some(issue => [
    'markdown-reference-protected-target', 'markdown-reference-missing-document',
    'markdown-reference-ambiguous-document', 'markdown-reference-uncreated-wiki',
  ].includes(issue.code))
  for (const item of notes) {
    signal.throwIfAborted()
    if (legacyOnly !== (item.legacyDiary === true)) continue
    const logical = item.resource.slice(0, -3)
    const doc = db.prepare('SELECT id FROM documents WHERE path=?').get(logical) as { id: string } | undefined
    if (!doc) continue
    if (!item.legacyDiary && (await findNoteRepairHistory(db, vault, item.resource, doc.id, signal)).length) {
      item.recoverable = true
      continue
    }
    if (physicalPaths.has(portableKey(item.resource))) {
      if (item.legacyDiary) item.legacyDiaryProtection = 'body-present'
      continue
    }
    if (ambiguous) continue
    const note = readCleanupNote(db, logical, item.legacyDiary)
    if (!note) continue
    let currentDay: unknown
    if (item.legacyDiary) {
      const date = diaryDateFromPath(logical)
      if (!date) continue
      if (uncertainDiaryReferences) {
        item.legacyDiaryProtection = 'references-unverified'
        continue
      }
      // Corroborate a current Owner Diary date without reading plaintext.
      // This record is not proof that a historical body was imported.
      currentDay = db.prepare(`SELECT d.owner_user_id, d.version, d.updated_at, c.vault_id
        FROM diary_days d JOIN auth_instance a ON a.id=1 AND a.owner_user_id=d.owner_user_id
        JOIN diary_access_config c ON c.id=1
        WHERE d.date=? AND typeof(d.encrypted_fields)='blob'
          AND hex(substr(d.encrypted_fields, 1, 1))='01' AND length(d.encrypted_fields) BETWEEN 30 AND 65536`).get(date)
      if (!currentDay) {
        item.legacyDiaryProtection = 'day-unverified'
        continue
      }
      const diaryParent = inventory.find(node => portableKey(node.name) === portableKey(DIARY_ROOT))
      if (diaryParent && (diaryParent.name !== DIARY_ROOT || diaryParent.kind !== 'directory')) continue
      if (!inventory.some(node => node.name === '.git' && node.kind === 'directory')) continue
      const history = await git(vault, ['--git-dir=' + path.join(vault, '.git'),
        'log', '--all', '--full-history', '-1', '--format=%H', '--', ':(icase,literal)' + item.resource], {
        signal, env: { GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
          GIT_LITERAL_PATHSPECS: '0', GIT_OPTIONAL_LOCKS: '0' },
      })
      if (history.status !== 0) continue
      if (history.stdout.trim()) {
        item.legacyDiaryProtection = 'history-present'
        continue
      }
    }
    const target = await resolveSafeRelativePathDetailed(vault, item.resource, { allowMissingAncestor: true, signal })
    if (!target.missingAt) continue
    const missing = path.relative(vault, target.missingAt).split(path.sep).join('/')
    if (physicalPaths.has(portableKey(missing))) continue
    await assertPathNotOwnedByFolderMove(vault, item.resource)
    if (target.missingAt === target.absolute) {
      const prefixes = (['journal', 'staged', 'save', 'rename', 'remove', 'delete', 'quarantine-reuse'] as const)
        .map(kind => recoveryMarkerPrefix(kind, path.basename(item.resource)))
      if ((await readdir(path.dirname(target.absolute))).some(name => prefixes.some(prefix => name.startsWith(prefix)))) continue
    }
    await verifySafePathResolution(target)
    try {
      await lstat(target.missingAt)
      continue
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    item.selection = digest(JSON.stringify([binding, target.identities, missing, note,
      ...(item.legacyDiary ? [currentDay] : [])]))
    result.notes.set(item.selection, note)
  }
  return result
}
