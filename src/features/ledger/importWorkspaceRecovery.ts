import { sha256 } from '@noble/hashes/sha2.js'
import type { LedgerExchangeChangeSet } from '../../../shared/ledgerExchange'
import type { LedgerImportApplyRequest, LedgerImportBackupProof } from '../../../shared/ledgerImport'
import { NUVYN_BROWSER_STORAGE_KEYS } from '../../technicalNamespace'

/** Tab-local recovery metadata only. The exact proposal must be supplied
 * again by the owner. Never store the proposal, plan, backup or passwords. */
export interface ImportRecovery {
  version: 1
  key: string
  fileHash: string
  baselineFingerprint: string
  sourceLedgerId: string
  confirmedChangeSetFingerprint: string
  confirmedPlanFingerprint: string
  asOf: string
  backup: LedgerImportBackupProof
}

const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
export function recoveryStorageKey(owner: number): string {
  return NUVYN_BROWSER_STORAGE_KEYS.ledgerImportPending + ':' + owner
}
export function readImportRecovery(owner: number): ImportRecovery | null {
  const raw = sessionStorage.getItem(recoveryStorageKey(owner))
  if (raw === null) return null
  const r = JSON.parse(raw) as ImportRecovery
  if (!r || r.version !== 1 || !uuid(r.key) || !hash(r.fileHash) || !hash(r.baselineFingerprint)
    || !hash(r.sourceLedgerId) || !hash(r.confirmedChangeSetFingerprint) || !hash(r.confirmedPlanFingerprint)
    || typeof r.asOf !== 'string' || !Number.isFinite(Date.parse(r.asOf)) || new Date(r.asOf).toISOString() !== r.asOf
    || !r.backup || !uuid(r.backup.backupId) || !hash(r.backup.proof)
    || !Number.isSafeInteger(r.backup.expiresAt) || r.backup.expiresAt <= 0)
    throw new Error('invalid import recovery')
  return r
}
export function saveImportRecovery(owner: number, recovery: ImportRecovery): void {
  const key = recoveryStorageKey(owner)
  // Refuse to replace an unresolved operation even within the same tab.
  const existing = readImportRecovery(owner)
  if (existing && existing.key !== recovery.key) throw new Error('unresolved import')
  sessionStorage.setItem(key, JSON.stringify(recovery))
  if (readImportRecovery(owner)?.key !== recovery.key) throw new Error('recovery unavailable')
}
export function clearImportRecovery(owner: number, key: string): void {
  if (readImportRecovery(owner)?.key === key) sessionStorage.removeItem(recoveryStorageKey(owner))
}
export function proposalDigest(bytes: Uint8Array): string {
  return Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}
export function newImportKey(): string {
  // getRandomValues is available on non-secure local HTTP origins as well.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 15) | 64
  bytes[8] = (bytes[8]! & 63) | 128
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
export function recoveryApplyRequest(recovery: ImportRecovery, proposal: LedgerExchangeChangeSet): LedgerImportApplyRequest {
  if (proposal.baseline.fingerprint !== recovery.baselineFingerprint || proposal.baseline.sourceLedgerId !== recovery.sourceLedgerId)
    throw new Error('proposal baseline mismatch')
  return { changeSet: proposal, confirmed: true, confirmedChangeSetFingerprint: recovery.confirmedChangeSetFingerprint,
    confirmedPlanFingerprint: recovery.confirmedPlanFingerprint, asOf: recovery.asOf, backup: recovery.backup }
}
