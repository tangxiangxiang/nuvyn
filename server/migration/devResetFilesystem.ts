import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { requireMigration } from './errors.js'
import { separateRoots } from './inventory.js'

const run = promisify(execFile)

/** APFS acceptance is restricted to synthetic supervisor fixtures until the
 * native cutover, startup fence and browser handoff have actually passed. */
export function supportedDevelopmentReset(env: NodeJS.ProcessEnv, root: string) {
  return !!process.getuid?.() && (process.platform === 'linux' || (process.platform === 'darwin'
    && env.NUVYN_DEV_RESET_TEST_IPC === '1' && path.basename(root) === 'profile'
    && /^nuvyn-supervisor-smoke-[A-Za-z0-9]+$/.test(path.basename(path.dirname(root)))))
}

function pathKey(filename: string) {
  return filename.normalize('NFD').toLowerCase()
}

export function separateDevelopmentRoots(a: string, b: string) {
  if (process.platform === 'darwin') separateRoots(pathKey(a), pathKey(b))
  else separateRoots(a, b)
}

export async function privateDevelopmentDirectory(dir: string) {
  const st = await lstat(dir)
  requireMigration(st.isDirectory() && st.uid === process.getuid?.() && (st.mode & 0o077) === 0
    && await realpath(dir) === dir, 'dev-reset-profile-not-private')
  if (process.platform === 'darwin') {
    // POSIX mode alone does not rule out an extended ACL granting access.
    // The profile root is always checked, so it also gates traversal to all
    // credentials, storage and retained checkpoints below it.
    const { stdout } = await run('/bin/ls', ['-lde', dir], { env: { LC_ALL: 'C' }, timeout: 5_000 })
    requireMigration(/^d[rwxstST-]{9}[@ ]/.test(stdout) && stdout.trimEnd().split('\n').length === 1,
      'dev-reset-profile-acl-unverified')
  }
}

export function parseDarwinMounts(text: string) {
  const mounts = text.trimEnd().split('\n').map(line => {
    const entry = /^(.*?) on (\/.*) \(([^()]*)\)$/.exec(line)
    requireMigration(entry && !entry[1]!.includes(' on /') && !entry[2]!.includes(' on /'), 'cutover-filesystem-unsupported')
    return { device: entry[1]!, target: entry[2]!, options: entry[3]!.split(', ') }
  })
  requireMigration(mounts.length > 0, 'cutover-filesystem-unsupported')
  return mounts
}

/** The Mac runner mounts the Data volume behind the /Users and /private
 * firmlinks. Compare filesystem device identities, not just text prefixes. */
export async function assertLocalApfsProfile(vault: string, data: string, control: string, work: string) {
  requireMigration(process.platform === 'darwin' && path.dirname(vault) === path.dirname(data)
    && path.dirname(vault) === path.dirname(control) && path.dirname(vault) === path.dirname(work),
    'cutover-filesystem-unsupported')
  const parent = path.dirname(vault)
  await privateDevelopmentDirectory(parent)
  const { stdout } = await run('/sbin/mount', [], { env: { LC_ALL: 'C' }, timeout: 5_000, maxBuffer: 1024 * 1024 })
  const mounts = parseDarwinMounts(stdout)
  const roots = [vault, data, control, work]
  for (const mount of mounts) {
    // Account for the Data firmlink path in the native mount table.
    const name = pathKey(mount.target).replace(/^\/system\/volumes\/data(?=\/)/, '')
    requireMigration(!roots.some(root => name === pathKey(root) || name.startsWith(pathKey(root) + '/')),
      'cutover-target-not-renameable')
  }
  const device = (await lstat(parent, { bigint: true })).dev
  const localApfs = await Promise.all(mounts.filter(mount => mount.options[0] === 'apfs'
    && /^\/dev\/disk\d+(?:s\d+)+$/.test(mount.device)
    && mount.options.includes('local') && !mount.options.includes('noowners')
    && !mount.options.includes('read-only')).map(async mount => (await lstat(mount.target, { bigint: true })).dev))
  requireMigration(localApfs.includes(device), 'cutover-filesystem-unsupported')
  for (const dir of [parent, ...roots]) {
    await privateDevelopmentDirectory(dir)
    const fd = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    try {
      requireMigration((await fd.stat({ bigint: true })).dev === device, 'cutover-filesystem-unsupported')
      await fd.sync()
    } finally { await fd.close() }
  }
}
