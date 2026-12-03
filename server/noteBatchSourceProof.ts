import { AsyncLocalStorage } from 'node:async_hooks'
import type { Database } from 'better-sqlite3'

const pendingProof = new AsyncLocalStorage<{ source: string; verify: () => Promise<void> }>()

export function withNoteBatchSourceProof<T>(source: string, verify: () => Promise<void>, run: () => Promise<T>): Promise<T> {
  return pendingProof.run({ source, verify }, run)
}

/** Run under the legacy route's own document locks, just before mutation. */
export async function verifyNoteBatchSource(source: string): Promise<void> {
  const proof = pendingProof.getStore()
  if (!proof) return
  if (proof.source !== source) throw new Error('Note batch source does not match route')
  await proof.verify()
}

const ownedReferenceWrite = new AsyncLocalStorage<string>()

/** The roll-forward writer may touch only the particular reference it checked. */
export function withNoteBatchReferenceWrite<T>(path: string, run: () => Promise<T>): Promise<T> {
  return ownedReferenceWrite.run(path, run)
}

export function readPendingNoteBatch(db: Database): { operation_id: string; manifest: string } | undefined {
  return db.prepare('SELECT operation_id, manifest FROM note_batch_journal WHERE id = 1').get() as ReturnType<typeof readPendingNoteBatch>
}

/** A pending batch protects old and destination paths, never unrelated notes.
 *  Folder endpoints protect descendants, not a same-named sibling Note. */
export function isPendingNoteBatchPath(db: Database, path: string): boolean {
  if (ownedReferenceWrite.getStore() === path) return false
  const pending = readPendingNoteBatch(db)
  if (!pending) return false
  try {
    const { version, plan, references } = JSON.parse(pending.manifest) as {
      version?: unknown
      plan?: { items?: Array<{ path: unknown; target: unknown; kind: unknown }> }
      references?: Array<{ source: unknown; path: unknown }>
    }
    if (version !== 1 || !Array.isArray(plan?.items) || !Array.isArray(references)) return true
    return plan.items.some(({ path: source, target, kind }) => {
      if (typeof source !== 'string' || (target !== null && typeof target !== 'string')
        || (kind !== 'folder' && kind !== 'file')) throw new Error('Malformed Note batch path')
      const matches = (endpoint: string) => kind === 'folder' ? path.startsWith(endpoint + '/') : path === endpoint
      return matches(source) || (target !== null && matches(target))
    }) || references.some(({ source, path: target }) => {
      if (typeof source !== 'string' || typeof target !== 'string') throw new Error('Malformed Note batch reference')
      return path === source || path === target
    })
  } catch {
    // Recovery validates and retains unknown checkpoints. Do not guess which
    // paths are safe to write while a damaged manifest is present.
    return true
  }
}
