import { AsyncLocalStorage } from 'node:async_hooks'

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
