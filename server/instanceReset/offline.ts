import type { ResetTree } from './ownedTree.js'
import { assertResetRoot, validateResetRemainder } from './ownedTree.js'
import { assertLocalResetStorage } from './platform.js'
import { retainResetPath } from './plan.js'
import { initResetOperation } from './operationState.js'
import { initializeOriginalResetPaths, verifyFreshResetPaths } from './initialize.js'
import { resumeForwardReset } from './forward.js'
import { openResetJournal } from './journal.js'
import { requireMigration } from '../migration/errors.js'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

type OfflineScope = {
  vault: string
  data: string
  control: string
  tokenFor: (id: string) => string
  sync: (directory: string) => Promise<void>
}

/** The server must be stopped and the caller must exclusively own the
 * original stores and the controller during this operation. */
export async function recoverInPlaceReset(scope: OfflineScope, signal: AbortSignal, interrupt?: (point: string) => Promise<void>) {
  const journal = await openResetJournal(scope.control)
  if (!journal) return
  try {
    const initial = journal.read()
    if (!initial) return
    const approved = initResetOperation(initial.payload, scope)
    if (initial.phase !== 'completed') await assertLocalResetStorage(scope.vault, scope.data)
    await Promise.all([approved.vault, approved.data].map(assertResetRoot))
    const cursor = async () => {
      const value = journal.read()
      requireMigration(value && value.id === initial.id && value.digest === initial.digest, 'reset-intent-invalid')
      return value
    }
    const job = { ...scope, id: initial.id, token: scope.tokenFor(initial.id), previous: approved }
    const validate = () => Promise.all((['vault', 'data'] as const).map(type =>
      validateResetRemainder(approved[type], (name, kind) => retainResetPath(type, name, kind), signal)))
    return await resumeForwardReset({
      cursor,
      async verifyAuthorized() {
        await validate()
      },
      async deleteOld() {
        const deletion = await validate()
        for (const [index, apply] of deletion.entries()) {
          const store: ResetTree = index === 0 ? approved.vault : approved.data
          await apply(async name => {
            const parent = path.dirname(path.join(store.root, name))
            requireMigration(await realpath(parent) === parent && (await lstat(parent)).isDirectory(), 'reset-storage-identity-changed')
            await scope.sync(parent)
            await interrupt?.('deleted:' + index)
          })
        }
      },
      async initializeOriginalPaths() {
        await Promise.all([approved.vault, approved.data].map(assertResetRoot))
        await initializeOriginalResetPaths(job)
      },
      async verifyFresh() {
        await verifyFreshResetPaths(job)
      },
      async advance(expected, next) {
        journal.advance(expected, next)
        await interrupt?.(next)
      },
    }, signal)
  } finally { journal.close() }
}
