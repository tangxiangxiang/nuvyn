import type { Database } from 'better-sqlite3'
import { instanceWriteBarrier } from '../migration/barrier.js'
import { createBoardService } from './service.js'

const SWEEP_INTERVAL_MS = 24 * 60 * 60_000

export function startBoardRecycleBinMaintenance(db: Database, vault?: string): () => Promise<void> {
  let active: Promise<void> | undefined
  const sweep = () => {
    if (active) return
    const lease = instanceWriteBarrier.enterRequest()
    if (!lease) return
    active = Promise.resolve().then(async () => {
      const boards = createBoardService(db, { vault })
      const retries = await boards.assets.reconcilePendingAssetDeletions()
      const result = await boards.purgeExpiredBoards()
      if (result.cleanupPendingAssetIds.length || retries.some(retry => retry.error !== undefined)) {
        console.warn('[nuvyn] Board recycle bin: asset cleanup remains queued')
      }
    }).catch(error => {
      console.warn('[nuvyn] Board recycle bin: sweep failed', error)
    }).finally(() => {
      lease.release()
      active = undefined
    })
  }
  const first = setTimeout(sweep, 0)
  const timer = setInterval(sweep, SWEEP_INTERVAL_MS)
  first.unref()
  timer.unref()
  return async () => {
    clearTimeout(first)
    clearInterval(timer)
    await active
  }
}
