import { promises as fs } from 'node:fs'
import { matchesDurableDirectoryIdentity, type DurableDirectoryIdentity } from './durableDirectoryIdentity.js'

/** Sync a directory already validated by the caller. The descriptor's own
 * identity must match; path and ownership policy stay with the transaction. */
export async function syncVerifiedDirectory(
  target: string,
  identity: DurableDirectoryIdentity,
  options: { identityMismatchError: () => Error; afterSync?: () => Promise<unknown> },
): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>>
  try {
    handle = await fs.open(target, 'r')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (process.platform === 'win32' && (code === 'EISDIR' || code === 'EPERM' || code === 'EACCES')) return
    throw error
  }

  try {
    if (!matchesDurableDirectoryIdentity(await handle.stat({ bigint: true }), identity)) {
      throw options.identityMismatchError()
    }
    try {
      await handle.sync()
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP'
        && !(process.platform === 'win32' && (code === 'EPERM' || code === 'EBADF'))) throw error
    }
    // Import revalidates while this descriptor is still held, including after
    // a recognized unsupported fsync. An open failure never reaches this point.
    if (options.afterSync) await options.afterSync()
  } finally {
    await handle.close()
  }
}
