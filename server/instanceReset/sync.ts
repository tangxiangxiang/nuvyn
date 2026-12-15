import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { captureDurableDirectoryIdentity, matchesDurableDirectoryIdentity } from '../durableDirectoryIdentity.js'
import { MigrationError, requireMigration } from '../migration/errors.js'

/** For Windows, the caller must verify fixed local NTFS. SQLite EXTRA and
 * flushed records cover interrupted processes, not disk power loss. */
export async function syncResetDirectory(directory: string) {
  requireMigration(await realpath(directory) === directory, 'reset-storage-identity-changed')
  const identity = await captureDurableDirectoryIdentity(directory)
  if (process.platform === 'win32') return
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    requireMigration(matchesDurableDirectoryIdentity(await handle.stat({ bigint: true }), identity),
      'reset-storage-identity-changed')
    await handle.sync()
    const observed = await captureDurableDirectoryIdentity(directory)
    if (observed.dev !== identity.dev || observed.ino !== identity.ino || observed.birthtimeNs !== identity.birthtimeNs) {
      throw new MigrationError('reset-storage-identity-changed')
    }
  } finally { await handle.close() }
}
