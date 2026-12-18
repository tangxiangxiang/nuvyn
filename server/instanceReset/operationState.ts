import path from 'node:path'
import { RESET_CONTROL_DIR } from './paths.js'
import { requireMigration } from '../migration/errors.js'
import { safeName, separateRoots, MAX_ENTRIES } from '../migration/inventory.js'
import type { ResetTree } from './ownedTree.js'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const digest = /^[a-f0-9]{64}$/
const id = (value: unknown): value is [string, string, string] => Array.isArray(value)
  && value.length === 3 && value.every(field => typeof field === 'string' && /^\d+$/.test(field))

type Stored = { restore?: import('./authorization.js').RestoreGrant; pairing: string; history: string | null; instance: string; owner: number; vault: ResetTree; data: ResetTree }

export function initResetOperation(payload: string, configured: { vault: string; data: string; control: string }): Stored {
  let result: Partial<Stored> | undefined
  try { result = JSON.parse(payload) }
  catch { requireMigration(false, 'reset-intent-invalid') }
  requireMigration(result && typeof result.pairing === 'string' && uuid.test(result.pairing)
    && (result.restore === undefined || result.restore && ['setup', 'owner'].includes(result.restore.mode)
      && digest.test(result.restore.digest))
    && (result.restore && result.history === null || typeof result.history === 'string' && uuid.test(result.history))
    && typeof result.instance === 'string' && result.instance.length > 0 && result.instance.length <= 128
    && Number.isSafeInteger(result.owner), 'reset-intent-invalid')
  separateRoots(configured.vault, configured.data)
  separateRoots(configured.vault, configured.control)
  if (configured.control !== path.join(configured.data, RESET_CONTROL_DIR)) separateRoots(configured.data, configured.control)
  for (const key of ['vault', 'data'] as const) {
    const tree = result[key]
    requireMigration(tree && tree.root === configured[key] && id(tree.generation)
      && Array.isArray(tree.entries) && tree.entries.length <= MAX_ENTRIES, 'reset-intent-invalid')
    const names = new Set<string>()
    // Linux OverlayFS can legitimately seal different device IDs. Live replay
    // validates the mount boundary before deleting; IDs still bind each file.
    for (const entry of tree.entries) {
      requireMigration(entry && typeof entry.name === 'string' && !names.has(entry.name)
        && id(entry.id) && (process.platform === 'linux' || entry.id[0] === tree.generation[0]), 'reset-intent-invalid')
      safeName(entry.name)
      names.add(entry.name)
      requireMigration(entry.kind === 'directory' ? (entry.retain === true || entry.retain === undefined)
        : entry.kind === 'file' && Number.isSafeInteger(entry.size) && entry.size >= 0 && digest.test(entry.sha256),
      'reset-intent-invalid')
    }
  }
  return result as Stored
}
