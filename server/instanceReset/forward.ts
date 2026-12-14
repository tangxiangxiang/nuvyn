import { requireMigration } from '../migration/errors.js'

export const resetPhases = ['authorized', 'deleting', 'initializing', 'verified', 'completed'] as const
export type ResetPhase = typeof resetPhases[number]

type Cursor = { id: string; phase: ResetPhase }

/** Local reset only. The launcher holds the instance and control leases.
 * advance must publish the successor durably before resolving. */
export type ForwardReset = {
  cursor(): Promise<Cursor>
  advance(expected: Cursor, next: ResetPhase): Promise<void>
  verifyAuthorized(id: string): Promise<void>
  deleteOld(id: string): Promise<void>
  initializeOriginalPaths(id: string): Promise<void>
  verifyFresh(id: string): Promise<void>
}

export async function resumeForwardReset(transaction: ForwardReset, signal: AbortSignal) {
  const initial = await transaction.cursor()
  requireMigration(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(initial.id),
    'reset-intent-invalid')
  const id = initial.id
  let phase = initial.phase
  for (;;) {
    signal.throwIfAborted()
    let next: ResetPhase
    switch (phase) {
      case 'completed': return { id, phase } as const
      case 'authorized':
        await transaction.verifyAuthorized(id)
        next = 'deleting'
        break
      case 'deleting':
        await transaction.deleteOld(id)
        next = 'initializing'
        break
      case 'initializing':
        await transaction.initializeOriginalPaths(id)
        await transaction.verifyFresh(id)
        next = 'verified'
        break
      case 'verified':
        await transaction.verifyFresh(id)
        next = 'completed'
        break
      default:
        requireMigration(false, 'reset-intent-invalid')
    }
    signal.throwIfAborted()
    await transaction.advance({ id, phase }, next)
    const observed = await transaction.cursor()
    requireMigration(observed.id === id && observed.phase === next, 'reset-intent-invalid')
    phase = observed.phase
  }
}
