import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { MigrationError } from '../migration/errors.js'

const run = promisify(execFile)

// Only internal scripts are interpolated. Paths travel through the child environment.
export async function runWindowsProbe(policy: string, env: NodeJS.ProcessEnv, control = false) {
  const source = `$ErrorActionPreference = 'Stop'
$stage = 'volume'
$reason = 'api-error'
function Reject($code) {
  $script:reason = $code
  throw 'Reset verification failed'
}
function PlainAttributes($file) {
  $attributes = [IO.File]::GetAttributes($file)
  if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Reject 'reparse-point' }
  return $attributes
}

$store = 'control'
$kind = 'root'
$principalKind = 'none'
$origin = 'none'
$mask = 0
function AssertTree($target) {
  $script:kind = 'root'
  $script:stage = 'volume'
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($target))
  if ($drive.DriveType -ne 'Fixed') { Reject 'not-fixed' }
  if ($drive.DriveFormat -ne 'NTFS') { Reject 'not-ntfs' }
  $script:stage = 'path'
  for ($p = [IO.DirectoryInfo]::new($target); $null -ne $p; $p = $p.Parent) { $null = PlainAttributes $p.FullName }
  PrepareRoot $target
  $script:stage = 'root-acl'
  AssertAccess ([IO.Directory]::GetAccessControl($target)) $true $true
  $stack = [Collections.Generic.Stack[string]]::new()
  $stack.Push($target)
  $seen = 0
  [Console]::Error.WriteLine('NUVYN_RESET_SCAN ' + $store)
  while ($stack.Count -gt 0) {
    $script:stage = 'enumerate'
    foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($stack.Pop())) {
      if ((++$seen) -gt 100000) { Reject 'too-many-entries' }
      $script:stage = 'attributes'
      $script:kind = 'entry'
      $attributes = PlainAttributes $entry
      $script:stage = 'descendant-acl'
      if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) {
        $script:kind = 'directory'
        AssertAccess ([IO.Directory]::GetAccessControl($entry)) $true $false
        $stack.Push($entry)
      } else {
        $script:kind = 'file'
        AssertAccess ([IO.File]::GetAccessControl($entry)) $false $false
      }
      $script:stage = 'enumerate'
    }
  }
}
try {
  $stage = 'identity'
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $sid = $identity.User
  $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
  $trustedOwners = @($system.Value, 'S-1-5-32-544')
  ${policy}
} catch {
  $exception = $_.Exception.GetBaseException()
  # Never include paths, SIDs, credentials or exception messages.
  [Console]::Error.WriteLine(('NUVYN_RESET_ACL {0} {1} {2} {3} {4} {5} 0x{6:X8} {7} 0x{8:X8}' -f $store, $stage, $kind, $reason, $principalKind, $origin, $mask, $exception.GetType().Name, $exception.HResult))
  exit 1
}
`
  try {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(source, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: control ? 30_000 : 120_000, maxBuffer: 64 * 1024,
      env: { ...process.env, ...env },
    })
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean }
    const diagnostic = failure.stderr?.match(/^NUVYN_RESET_ACL ([a-z-]+ [a-z-]+ [a-z-]+ [a-z-]+ [a-z-]+ [a-z-]+ 0x[0-9a-f]{8} [A-Za-z0-9.]+ 0x[0-9a-f]{8})\r?$/im)?.[1]
    const scan = failure.stderr?.match(/^NUVYN_RESET_SCAN (?:vault|data|control)\r?$/gm)?.at(-1)?.trim()
    const detail = diagnostic ?? (failure.killed ? 'powershell-timeout ' + (scan ?? 'before-scan')
      : typeof failure.code === 'string' && /^[A-Z_]+$/.test(failure.code) ? failure.code : 'powershell-exit-before-diagnostic')
    console.error('[nuvyn] instance-reset Windows ' + (control ? 'ACL ' : 'storage ') + detail)
    if (diagnostic && / (not-fixed|not-ntfs) /.test(diagnostic)) throw new MigrationError('reset-filesystem-unsupported')
    throw new MigrationError(control ? 'dev-reset-windows-acl-unverified' : 'reset-windows-filesystem-unverified')
  }
}
