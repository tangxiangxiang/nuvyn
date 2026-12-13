import { createHash } from 'node:crypto'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import type { DataIntegrityReport, HistoricalCleanupPreview } from '../shared/dataIntegrity.js'
import { attachmentVaultKey } from './attachments/storageIdentity.js'
import { validateArchive, type Registration } from './dataCleanupArchive.js'
import { readCleanupNote, type ArchivedNote } from './dataCleanupNotes.js'
import { findNoteRepairHistory } from './dataRepairHistory.js'
import { assertPathNotOwnedByFolderMove } from './folderMoveJournalOwnership.js'
import { readExistingNuvynVaultId } from './history/git.js'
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
  if (pair.state !== 'paired' || !pair.identity || !report.complete || report.truncated
    || report.issues.some(issue => issue.severity === 'critical')) return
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
    if (item.protection !== 'review-required') continue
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
  for (const item of notes) {
    signal.throwIfAborted()
    const logical = item.resource.slice(0, -3)
    const doc = db.prepare('SELECT id FROM documents WHERE path=?').get(logical) as { id: string } | undefined
    if (!doc) continue
    if ((await findNoteRepairHistory(db, vault, item.resource, doc.id, signal)).length) {
      item.recoverable = true
      continue
    }
    if (ambiguous || physicalPaths.has(portableKey(item.resource))) continue
    const note = readCleanupNote(db, logical)
    if (!note) continue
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
    item.selection = digest(JSON.stringify([binding, target.identities, missing, note]))
    result.notes.set(item.selection, note)
  }
  return result
}
