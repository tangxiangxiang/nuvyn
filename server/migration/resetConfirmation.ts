import { timingSafeEqual } from 'node:crypto'
import { resetBootstrapDigest } from '../auth/bootstrap.js'
import { requireMigration } from './errors.js'
import { requireResetSetupToken } from './resetCandidate.js'
import type { BackupProof } from './savedBackupProof.js'

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const DIGEST = /^[a-f0-9]{64}$/
export const RESET_PLAN_TTL_MS = 15 * 60_000

export type ResetConfirmation = {
  kind: 'reset'
  id: string
  expiresAt: number
  owner: number
  session: number
  backup: BackupProof
  seal: string
  sourceProof: string
  setupProof: string
}

export function resetSetupProof(env: NodeJS.ProcessEnv, id: string) {
  return resetBootstrapDigest(id, requireResetSetupToken(env))
}

export function matchesResetSetup(record: ResetConfirmation, env: NodeJS.ProcessEnv) {
  return timingSafeEqual(Buffer.from(record.setupProof, 'hex'), Buffer.from(resetSetupProof(env, record.id), 'hex'))
}

/** Private workspace record, never parsed from a client request. */
export function checkedResetConfirmation(value: unknown): ResetConfirmation {
  const r = value as Partial<ResetConfirmation> | null
  requireMigration(r && r.kind === 'reset' && Object.keys(r).length === 9
    && typeof r.id === 'string' && UUID.test(r.id)
    && typeof r.expiresAt === 'number' && Number.isSafeInteger(r.expiresAt) && r.expiresAt > 0
    && typeof r.owner === 'number' && Number.isSafeInteger(r.owner) && r.owner > 0
    && typeof r.session === 'number' && Number.isSafeInteger(r.session) && r.session > 0
    && r.backup && Object.keys(r.backup).length === 2
    && Number.isSafeInteger(r.backup.bytes) && r.backup.bytes > 0 && typeof r.backup.sha256 === 'string' && DIGEST.test(r.backup.sha256)
    && typeof r.seal === 'string' && DIGEST.test(r.seal)
    && typeof r.sourceProof === 'string' && DIGEST.test(r.sourceProof)
    && typeof r.setupProof === 'string' && DIGEST.test(r.setupProof), 'reset-confirmation-invalid')
  return r as ResetConfirmation
}
