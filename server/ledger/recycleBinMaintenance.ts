import { instanceWriteBarrier } from '../migration/barrier.js'
import type { Database as DatabaseT } from 'better-sqlite3'
import { createLedgerService } from './service.js'
import { LEDGER_RECYCLE_BIN_DAY_MS } from './transactionRecovery.js'

const running = new WeakMap<DatabaseT, () => void>()

export function startLedgerRecycleBinMaintenance(db: DatabaseT): () => void {
  const existing = running.get(db)
  if (existing !== undefined) return existing

  const sweep = () => {
    const lease = instanceWriteBarrier.enterRequest()
    if (!lease) return
    try {
      const { purgedCount, failures } = createLedgerService(db).purgeExpiredTransactions()
      if (purgedCount > 0) console.info(`[nuvyn] Ledger recycle bin: purged ${purgedCount} expired transaction(s)`)
      if (failures.length > 0) console.warn('[nuvyn] Ledger recycle bin: expired transactions retained after cleanup failures', failures)
    } catch (cause) {
      console.warn('[nuvyn] Ledger recycle bin: could not check expired transactions', cause)
    } finally { lease.release() }
  }

  // The SQLite sweep is synchronous. The timer never overlaps itself, and
  // every delete revalidates its snapshot under an IMMEDIATE write lock.
  const timer = setInterval(sweep, LEDGER_RECYCLE_BIN_DAY_MS)
  timer.unref()
  const stop = () => {
    clearInterval(timer)
    if (running.get(db) === stop) running.delete(db)
  }
  running.set(db, stop)
  sweep()
  return stop
}
