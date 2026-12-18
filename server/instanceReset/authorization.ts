import { lstat } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { captureResetSourceProof } from '../migration/resetSourceProof.js'
import { DB_NAME } from '../migration/database.js'
import { requireMigration } from '../migration/errors.js'
import { servingMasterKeySource } from '../storageLayout.js'
import { readInstanceGeneration } from '../auth/instanceGeneration.js'
import { prepareResetControl } from './control.js'
import { openResetJournal } from './journal.js'
import { planInPlaceReset } from './plan.js'
import { stabilizeOverlayResetDirectories } from './ownedTree.js'
import { resetControlPath } from './paths.js'

type Scope = { vault: string; data: string; checkout: string; env: NodeJS.ProcessEnv }
export type RestoreGrant = { mode: 'setup' | 'owner'; digest: string }
type Grant = { restore?: RestoreGrant; type: 'authorization'; scope: string[]; owner: number; instance: string; proof: string; at: number }

const roots = ({ vault, data }: Scope) => [vault, data]
const ownerOf = (db: Database.Database) => db.prepare('SELECT owner_user_id FROM auth_instance WHERE id=1').pluck().get()

function readGrant(body: string, scope: Scope): Grant | undefined {
  let value: unknown
  try { value = JSON.parse(body) }
  catch { requireMigration(false, 'reset-intent-invalid') }
  if (!value || typeof value !== 'object' || !('type' in value)) return
  const grant = value as Partial<Grant>
  requireMigration(grant.type === 'authorization' && JSON.stringify(grant.scope) === JSON.stringify(roots(scope))
    && Number.isSafeInteger(grant.owner) && typeof grant.instance === 'string'
    && typeof grant.proof === 'string' && /^[a-f0-9]{64}$/.test(grant.proof)
    && Number.isSafeInteger(grant.at), 'reset-intent-invalid')
  if (grant.restore !== undefined) requireMigration(grant.restore && ['setup', 'owner'].includes(grant.restore.mode)
    && /^[a-f0-9]{64}$/.test(grant.restore.digest), 'restore-confirmation-invalid')
  return grant as Grant
}

/** Invoke only inside the serving Owner request's write barrier, after the
 * browser has proved it received its recovery capability. No raw tokens. */
export async function persistResetAuthorization(scope: Scope, db: Database.Database, input: { id: string; owner: number; restore?: RestoreGrant },
  checkLiveAuthorization: () => void, signal: AbortSignal) {
  checkLiveAuthorization()
  requireMigration(ownerOf(db) === (input.restore?.mode === 'setup' ? undefined : input.owner), 'auth-session-required')
  const instance = readInstanceGeneration(db)
  const control = await prepareResetControl(scope.data)
  const key = servingMasterKeySource(scope, scope.env, scope.checkout)
  // Identify blockers before committing an irreversible intent. The offline
  // launcher independently repeats both checks after the process has exited.
  const source = { ...scope, externalKey: scope.env.NUVYN_MASTER_KEY_FILE, historicalInternalKey: key.historicalMasterKeyFile }
  const plan = await planInPlaceReset(source, signal, input.restore?.mode)
  checkLiveAuthorization()
  const vault = await stabilizeOverlayResetDirectories(plan.vault, signal)
  const data = await stabilizeOverlayResetDirectories(plan.data, signal)
  if (vault !== plan.vault || data !== plan.data) {
    const prepared = await planInPlaceReset(source, signal, input.restore?.mode)
    requireMigration(JSON.stringify(prepared) === JSON.stringify({ ...plan, vault, data }), 'reset-source-changed')
  }
  const proof = await captureResetSourceProof({ ...scope, ...key }, db, signal)
  const journal = (await openResetJournal(control, true))!
  try {
    checkLiveAuthorization()
    signal.throwIfAborted()
    journal.begin(input.id, JSON.stringify({
      type: 'authorization', restore: input.restore, scope: roots(scope), owner: input.owner, instance, proof, at: Date.now(),
    } satisfies Grant))
  } finally { journal.close() }
}

/** The launcher calls this with the original app fully stopped and source
 * writer leases held. Reprove the grant, then bind the actual delete list. */
export async function materializeResetAuthorization(scope: Scope, signal: AbortSignal) {
  const control = resetControlPath(scope.data)
  const exists = await lstat(control).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!exists) return
  const journal = await openResetJournal(control)
  if (!journal) return
  try {
    const row = journal.read()
    if (!row || row.phase !== 'authorized') return row
    const grant = readGrant(row.payload, scope)
    if (!grant) return row
    const key = servingMasterKeySource(scope, scope.env, scope.checkout)
    const file = path.join(scope.data, DB_NAME)
    const verify = async () => {
      const db = new Database(file, { readonly: true, fileMustExist: true })
      try {
        db.pragma('trusted_schema = OFF')
        requireMigration(ownerOf(db) === (grant.restore?.mode === 'setup' ? undefined : grant.owner) && readInstanceGeneration(db) === grant.instance,
          'reset-source-identity-invalid')
        requireMigration(await captureResetSourceProof({ ...scope, ...key }, db, signal) === grant.proof,
          'reset-source-changed')
      } finally { db.close() }
    }
    await verify()
    const plan = await planInPlaceReset({ ...scope, externalKey: scope.env.NUVYN_MASTER_KEY_FILE,
      historicalInternalKey: key.historicalMasterKeyFile }, signal, grant.restore?.mode)
    requireMigration(plan.owner === grant.owner && plan.instance === grant.instance, 'reset-source-identity-invalid')
    await verify()
    signal.throwIfAborted()
    journal.sealPlan(row, JSON.stringify({ ...plan, restore: grant.restore, authorizedAt: grant.at }))
    return journal.read()
  } finally { journal.close() }
}
