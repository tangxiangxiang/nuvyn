import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { MigrationError, requireMigration } from '../migration/errors.js'

const run = promisify(execFile)

export async function verifyWindowsResetDirectory(dir: string, provision = false, tree = false, protectedRoot = false) {
  requireMigration(process.platform === 'win32' && /^[a-z]:\\/i.test(dir) && (await lstat(dir)).isDirectory()
    && await realpath(dir) === dir, 'dev-reset-windows-path-unverified')
  // Only an empty directory owned by the calling Windows account can be
  // provisioned. Never rewrite ACLs around an existing journal or key.
  const script = `$ErrorActionPreference = 'Stop'
$target = $env:NUVYN_RESET_ACL_PATH
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($target))
if ($drive.DriveFormat -ne 'NTFS' -or $drive.DriveType -ne 'Fixed') { throw 'Not fixed NTFS' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
function AssertPlain($file) {
  if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point' }
}
for ($p = [IO.DirectoryInfo]::new($target); $null -ne $p; $p = $p.Parent) { AssertPlain $p.FullName }
if ($env:NUVYN_RESET_ACL_CREATE -eq '1') {
  $acl = [IO.Directory]::GetAccessControl($target)
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -ne $sid.Value -and ($owner -ne 'S-1-5-32-544' -or $identity.Owner.Value -ne $owner)) {
    throw 'Unexpected provisioning owner'
  }
  if ([IO.Directory]::GetFileSystemEntries($target).Length -ne 0) { throw 'Not empty' }
  # Skip WRITE_OWNER when an ordinary account already owns the directory.
  if ($owner -ne $sid.Value) { $acl.SetOwner($sid) }
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])) {
    $acl.RemoveAccessRuleSpecific($rule)
  }
  foreach ($principal in @($sid, $system)) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
      $principal, [Security.AccessControl.FileSystemRights]::FullControl, $inherit,
      [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow))
  }
  [IO.Directory]::SetAccessControl($target, $acl)
}
$acl = [IO.Directory]::GetAccessControl($target)
$owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
if ($owner -ne $sid.Value -and $acl.AreAccessRulesProtected) { throw 'Unexpected owner' }
$rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
if ($rules.Count -ne 2) { throw 'Unexpected ACL size' }
foreach ($rule in $rules) {
  if ($rule.IdentityReference.Value -notin @($sid.Value, $system.Value)) { throw 'Unexpected ACL principal' }
  if ($rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl') { throw 'Unexpected ACL permissions' }
  if ($rule.InheritanceFlags -ne $inherit -or $rule.PropagationFlags -ne 'None') { throw 'Unexpected inheritance' }
}
if ($env:NUVYN_RESET_ACL_ROOT -eq '1' -and -not $acl.AreAccessRulesProtected) { throw 'ACL must be protected' }
if ($env:NUVYN_RESET_ACL_TREE -eq '1') {
  $stack = [Collections.Generic.Stack[string]]::new()
  $stack.Push($target)
  while ($stack.Count -gt 0) {
    foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($stack.Pop())) {
      AssertPlain $entry
      $isDir = [IO.Directory]::Exists($entry)
      if ($isDir) {
        $stack.Push($entry)
        $descendantAcl = [IO.Directory]::GetAccessControl($entry)
      } else { $descendantAcl = [IO.File]::GetAccessControl($entry) }
      $descendantRules = $descendantAcl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if ($descendantRules.Count -ne 2 -or $descendantAcl.AreAccessRulesProtected) { throw 'Unexpected descendant ACL' }
      foreach ($rule in $descendantRules) {
        if ($rule.IdentityReference.Value -notin @($sid.Value, $system.Value)) { throw 'Unexpected descendant principal' }
        if (-not $rule.IsInherited -or $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl') {
          throw 'Unexpected descendant permissions'
        }
      }
    }
  }
}`
  try {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024,
      env: { ...process.env, NUVYN_RESET_ACL_PATH: dir, NUVYN_RESET_ACL_CREATE: provision ? '1' : '',
        NUVYN_RESET_ACL_ROOT: provision || protectedRoot ? '1' : '', NUVYN_RESET_ACL_TREE: tree ? '1' : '' },
    })
  } catch (cause) { throw new MigrationError('dev-reset-windows-acl-unverified', { cause }) }
}
