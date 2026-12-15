import { recoverHistoricalImageCleanupCopy } from '../server/dataCleanupArchive.js'
import { recoverFromStdin } from './recoveryInput.js'

await recoverFromStdin(async (database, vault, encrypted, destination, password) => {
  try {
    const result = await recoverHistoricalImageCleanupCopy({
      database, vault, encrypted, destination, password, signal: new AbortController().signal,
    })
    return `Restored ${result.restored} records in the isolated copy.`
  } catch {
    throw new Error('Cleanup recovery failed. Check archive, password, storage identity and output directory.')
  }
})
