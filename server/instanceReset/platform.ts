import { execFile } from 'node:child_process'
import { lstat, realpath, readFile, statfs } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { requireMigration } from '../migration/errors.js'
import { parseDarwinMounts } from './darwinMounts.js'
import { runWindowsProbe } from './windowsProbe.js'

const run = promisify(execFile)

function within(root: string, subject: string) {
  const relative = path.relative(root, subject)
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

export const windowsStorageChecks = `
function PrepareRoot($target) { } # Business storage is always inspected read-only.
function PrincipalKind($value) {
  switch ($value) {
    'S-1-1-0' { return 'everyone' }
    'S-1-5-11' { return 'authenticated-users' }
    'S-1-5-32-545' { return 'builtin-users' }
    'S-1-3-0' { return 'creator-owner' }
    default { return 'other' }
  }
}
function AssertAccess($acl, $directory, $root) {
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -ne $sid.Value -and $owner -notin $trustedOwners) {
    $script:principalKind = PrincipalKind $owner
    Reject 'unexpected-owner'
  }
  # OWNER RIGHTS applies to the owner just checked.
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -ne 'Allow' -or
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0) { continue }
    $principal = $rule.IdentityReference.Value
    if ($principal -eq $sid.Value -or $principal -in $trustedOwners -or $principal -eq 'S-1-3-4') { continue }
    $writes = [int]$rule.FileSystemRights -band 0x500D0156
    if ($writes -ne 0) { OutsideWriter $rule $writes $root }
  }
}
`

const fixedNtfs = `${windowsStorageChecks}
function OutsideWriter($rule, $writes, $root) {
  # An inherited account grant is not evidence of an active writer.
  # Only allow ordinary Modify or less. Never allow DELETE_CHILD, ownership
  # or DACL changes. Offline deletion pins and verifies both inventories.
  $value = $rule.IdentityReference.Value
  if ($rule.IsInherited -and ($writes -band (-bnot 0x00010116)) -eq 0 -and
      ($value -eq 'S-1-5-11' -or $rule.IdentityReference.IsAccountSid())) { return }
  $script:principalKind = PrincipalKind $rule.IdentityReference.Value
  $script:origin = if ($rule.IsInherited) { 'inherited' } else { 'explicit' }
  $script:mask = $writes
  Reject 'outside-writer'
}
$store = 'vault'
AssertTree $env:NUVYN_RESET_VAULT_PROBE
$store = 'data'
AssertTree $env:NUVYN_RESET_DATA_PROBE
`

/** In-place reset keeps the mount roots, but never traverses nested mounts,
 * network volumes or reparse points. Control ACLs are checked separately. */
export async function assertLocalResetStorage(vault: string, data: string) {
  for (const root of [vault, data]) {
    requireMigration(path.resolve(root) === root && path.dirname(root) !== root
      && await realpath(root) === root, 'reset-storage-unsafe-path')
    const stat = await lstat(root)
    requireMigration(stat.isDirectory(), 'reset-storage-unsafe-path')
    if (process.platform !== 'win32') requireMigration(stat.uid === process.getuid?.() && (stat.mode & 0o022) === 0,
      'reset-storage-owner-unverified')
  }
  if (process.platform === 'win32') {
    requireMigration(/^[a-z]:\\/i.test(vault) && /^[a-z]:\\/i.test(data), 'reset-filesystem-unsupported')
    await runWindowsProbe(fixedNtfs, { NUVYN_RESET_VAULT_PROBE: vault, NUVYN_RESET_DATA_PROBE: data })
    return
  }
  if (process.platform === 'linux') {
    const mounts = (await readFile('/proc/self/mountinfo', 'utf8')).trimEnd().split('\n')
      .map(line => (line.split(' ')[4] ?? '').replace(/\\([0-7]{3})/g, (_, value: string) => String.fromCharCode(Number.parseInt(value, 8))))
    for (const root of [vault, data]) {
      const fs = await statfs(root)
      requireMigration([0xef53, 0x58465342, 0x9123683e, 0x794c7630].includes(fs.type >>> 0)
        && !mounts.some(target => within(root, target)), 'reset-filesystem-unsupported')
    }
    return
  }
  if (process.platform === 'darwin') {
    const { stdout } = await run('/sbin/mount', [], { env: { LC_ALL: 'C' }, timeout: 5000, maxBuffer: 1024 * 1024 })
    const mounts = parseDarwinMounts(stdout)
    const normalized = (value: string) => value.normalize('NFD').toLowerCase().replace(/^\/system\/volumes\/data(?=\/)/, '')
    const supported = await Promise.all(mounts.filter(mount => mount.options[0] === 'apfs'
      && /^\/dev\/disk\d+(?:s\d+)+$/.test(mount.device) && mount.options.includes('local')
      && !mount.options.includes('noowners') && !mount.options.includes('read-only'))
      .map(async mount => (await lstat(mount.target, { bigint: true })).dev))
    for (const root of [vault, data]) {
      requireMigration(supported.includes((await lstat(root, { bigint: true })).dev)
        && !mounts.some(mount => within(normalized(root), normalized(mount.target))), 'reset-filesystem-unsupported')
      const acl = await run('/bin/ls', ['-lde', root], { env: { LC_ALL: 'C' }, timeout: 5000 })
      requireMigration(acl.stdout.trimEnd().split('\n').length === 1, 'reset-storage-owner-unverified')
    }
    return
  }
  requireMigration(false, 'reset-filesystem-unsupported')
}
