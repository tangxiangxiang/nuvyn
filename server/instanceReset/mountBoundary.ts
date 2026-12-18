import { closeSync, constants, fstatSync, openSync, readFileSync, statfsSync, type BigIntStats } from 'node:fs'
import { requireMigration } from '../migration/errors.js'
import { sameStat } from '../migration/inventory.js'

const OVERLAYFS = 0x794c7630
// Linux O_PATH opens an identity handle without reading the object. In
// particular it cannot block if a checked path has been replaced by a FIFO.
const O_PATH = 0o10000000

function openMountId(fd: number, expected: BigIntStats, verifyOverlay = false): string {
  const observed = fstatSync(fd, { bigint: true })
  requireMigration(!observed.isSymbolicLink() && sameStat(expected, observed)
    && observed.birthtimeNs === expected.birthtimeNs, 'reset-storage-identity-changed')
  if (verifyOverlay) {
    requireMigration(statfsSync('/proc/self/fd/' + fd).type === OVERLAYFS, 'reset-storage-mount-unverified')
  }
  const id = /^mnt_id:\s*([1-9]\d*)$/m.exec(readFileSync('/proc/self/fdinfo/' + fd, 'utf8'))?.[1]
  requireMigration(id, 'reset-storage-mount-unverified')
  return id
}

function linuxMountId(target: string, expected: BigIntStats, verifyOverlay = false): string {
  const fd = openSync(target, O_PATH | constants.O_NOFOLLOW)
  try { return openMountId(fd, expected, verifyOverlay) }
  finally { closeSync(fd) }
}

/** OverlayFS can report a different st_dev for files from a lower layer.
 * Only accept that difference with matching kernel mount IDs, and keep the
 * actual per-entry device in its identity proof. No change on other filesystems. */
export function bindResetMount(root: string, stat: BigIntStats) {
  const id = process.platform === 'linux' && statfsSync(root).type === OVERLAYFS
    ? linuxMountId(root, stat, true) : undefined
  return {
    overlay: id !== undefined,
    acceptsDevice(device: string) {
      // This checks the shape of a replay plan, not an object's membership.
      return id !== undefined || device === String(stat.dev)
    },
    assertOpenOverlayMember(fd: number, observed: BigIntStats) {
      requireMigration(id !== undefined && openMountId(fd, observed) === id, 'reset-storage-nested-mount')
    },
    assertMember(target: string, observed: BigIntStats) {
      requireMigration(id === undefined ? observed.dev === stat.dev : linuxMountId(target, observed) === id,
        'reset-storage-nested-mount')
    },
  }
}
