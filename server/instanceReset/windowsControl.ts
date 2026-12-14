import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { MigrationError, requireMigration } from '../migration/errors.js'

const run = promisify(execFile)

const script = `$ErrorActionPreference = 'Stop'
$stage = 'volume'
$reason = 'api-error'
function Reject($code) {
  $script:reason = $code
  throw 'Reset control verification failed'
}
function AssertPlain($file) {
  if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Reject 'reparse-point' }
}
function AssertPrivate($acl, $directory, $root) {
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -ne $sid.Value -and ($root -or $owner -notin $trustedOwners)) { Reject 'unexpected-owner' }
  if ($root -and -not $acl.AreAccessRulesProtected) { Reject 'unprotected-root' }
  $effective = 0
  $files = 0
  $directories = 0
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    $principal = $rule.IdentityReference.Value
    if ($principal -notin @($sid.Value, $system.Value)) { Reject 'outside-principal' }
    if ($rule.AccessControlType -ne 'Allow') { Reject 'unexpected-deny' }
    if ($principal -ne $sid.Value) { continue }
    $rights = [int]$rule.FileSystemRights
    if (($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0) {
      $effective = $effective -bor $rights
    }
    if (($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::NoPropagateInherit) -ne 0) { continue }
    if (($rule.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -ne 0) {
      $files = $files -bor $rights
    }
    if (($rule.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ContainerInherit) -ne 0) {
      $directories = $directories -bor $rights
    }
  }
  if (($effective -band $full) -ne $full) { Reject 'owner-access-incomplete' }
  if ($directory -and ((($files -band $full) -ne $full) -or (($directories -band $full) -ne $full))) {
    Reject 'owner-inheritance-incomplete'
  }
}
try {
  $target = $env:NUVYN_RESET_ACL_PATH
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($target))
  if ($drive.DriveFormat -ne 'NTFS' -or $drive.DriveType -ne 'Fixed') { Reject 'not-fixed-ntfs' }
  $stage = 'identity'
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $sid = $identity.User
  $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
  $trustedOwners = @($system.Value, 'S-1-5-32-544')
  $full = [int][Security.AccessControl.FileSystemRights]::FullControl
  $stage = 'path'
  for ($p = [IO.DirectoryInfo]::new($target); $null -ne $p; $p = $p.Parent) { AssertPlain $p.FullName }
  if ($env:NUVYN_RESET_ACL_CREATE -eq '1') {
    $stage = 'provision-read'
    $acl = [IO.Directory]::GetAccessControl($target)
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -ne $sid.Value -and ($owner -ne 'S-1-5-32-544' -or $identity.Owner.Value -ne $owner)) {
      Reject 'unexpected-provisioning-owner'
    }
    if ([IO.Directory]::GetFileSystemEntries($target).Length -ne 0) { Reject 'not-empty' }
    # Do not request WRITE_OWNER when the caller already owns the directory.
    $stage = 'provision-owner'
    if ($owner -ne $sid.Value) { $acl.SetOwner($sid) }
    $stage = 'provision-dacl'
    # Replace only the DACL. The protected descriptor grants inheritable
    # full control to the caller and SYSTEM using locale-independent SIDs.
    $dacl = 'D:P(A;OICI;FA;;;' + $sid.Value + ')(A;OICI;FA;;;SY)'
    $acl.SetSecurityDescriptorSddlForm($dacl, [Security.AccessControl.AccessControlSections]::Access)
    $stage = 'provision-write'
    [IO.Directory]::SetAccessControl($target, $acl)
  }
  $stage = 'verify-root'
  AssertPrivate ([IO.Directory]::GetAccessControl($target)) $true $true
  $stage = 'verify-descendants'
  $stack = [Collections.Generic.Stack[string]]::new()
  $stack.Push($target)
  $seen = 0
  while ($stack.Count -gt 0) {
    foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($stack.Pop())) {
      if ((++$seen) -gt 100000) { Reject 'too-many-entries' }
      AssertPlain $entry
      if ([IO.Directory]::Exists($entry)) {
        AssertPrivate ([IO.Directory]::GetAccessControl($entry)) $true $false
        $stack.Push($entry)
      } else {
        AssertPrivate ([IO.File]::GetAccessControl($entry)) $false $false
      }
    }
  }
} catch {
  $exception = $_.Exception.GetBaseException()
  # No paths, identities, exception messages or application data.
  [Console]::Error.WriteLine(('NUVYN_RESET_ACL {0} {1} {2} 0x{3:X8}' -f $stage, $reason, $exception.GetType().Name, $exception.HResult))
  exit 1
}
`

export async function verifyWindowsResetDirectory(dir: string, provision = false) {
  requireMigration(process.platform === 'win32' && /^[a-z]:\\/i.test(dir) && (await lstat(dir)).isDirectory()
    && await realpath(dir) === dir, 'dev-reset-windows-path-unverified')
  try {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024,
      env: { ...process.env, NUVYN_RESET_ACL_PATH: dir, NUVYN_RESET_ACL_CREATE: provision ? '1' : '' },
    })
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean }
    const diagnostic = failure.stderr?.match(/^NUVYN_RESET_ACL ([a-z-]+ [a-z-]+ [A-Za-z0-9.]+ 0x[0-9a-f]{8})\r?$/im)?.[1]
    const detail = diagnostic ?? (failure.killed ? 'powershell-timeout'
      : typeof failure.code === 'string' && /^[A-Z_]+$/.test(failure.code) ? failure.code : 'powershell-exit-before-diagnostic')
    console.error('[nuvyn] instance-reset Windows ACL ' + detail)
    throw new MigrationError('dev-reset-windows-acl-unverified')
  }
}
