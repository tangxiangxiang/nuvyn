import { execFile } from 'node:child_process'
import { lstat, realpath, readFile, statfs } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { MigrationError, requireMigration } from '../migration/errors.js'
import { parseDarwinMounts } from '../migration/devResetFilesystem.js'

const run = promisify(execFile)

function within(root: string, subject: string) {
  const relative = path.relative(root, subject)
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

const fixedNtfs = `$ErrorActionPreference='Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trust = @($sid, 'S-1-5-18', 'S-1-5-32-544')
function Plain($name) {
  if (([IO.File]::GetAttributes($name) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point' }
}
function Owned($name, $directory) {
  if ($directory) { $acl = [IO.Directory]::GetAccessControl($name) }
  else { $acl = [IO.File]::GetAccessControl($name) }
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trust) { throw 'Unexpected owner' }
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trust -and
      ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and
      ([int64] $rule.FileSystemRights -band 0x000D0156) -ne 0) { throw 'Outside writer' }
  }
}
foreach ($name in @($env:NUVYN_RESET_VAULT_PROBE, $env:NUVYN_RESET_DATA_PROBE)) {
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($name))
  if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { throw 'Not fixed NTFS' }
  for ($p = [IO.DirectoryInfo]::new($name); $p; $p = $p.Parent) { Plain $p.FullName }
  Owned $name $true
  $dirs = [Collections.Generic.Stack[string]]::new()
  $dirs.Push($name)
  $seen = 0
  while ($dirs.Count -ne 0) {
    foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($dirs.Pop())) {
      Plain $entry
      if ((++$seen) -gt 100000) { throw 'Too many entries' }
      $isDir = [IO.Directory]::Exists($entry)
      Owned $entry $isDir
      if ($isDir) { $dirs.Push($entry) }
    }
  }
}`

/** In-place reset keeps the mount roots, but never traverses nested mounts,
 * network volumes, reparse points or storage writable by another principal. */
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
    try {
      const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      await run(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(fixedNtfs, 'utf16le').toString('base64')], {
        timeout: 120_000, maxBuffer: 128 * 1024, windowsHide: true,
        env: { ...process.env, NUVYN_RESET_VAULT_PROBE: vault, NUVYN_RESET_DATA_PROBE: data },
      })
    } catch (cause) { throw new MigrationError('reset-windows-filesystem-unverified', { cause }) }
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
