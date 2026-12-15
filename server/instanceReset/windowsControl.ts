import { lstat, realpath } from 'node:fs/promises'
import { requireMigration } from '../migration/errors.js'
import { runWindowsProbe } from './windowsProbe.js'

const script = `function AssertAccess($acl, $directory, $root) {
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
function PrepareRoot($target) {
  if ($env:NUVYN_RESET_ACL_CREATE -eq '1') {
    $script:stage = 'provision-read'
    $acl = [IO.Directory]::GetAccessControl($target)
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -ne $sid.Value -and ($owner -ne 'S-1-5-32-544' -or $identity.Owner.Value -ne $owner)) {
      Reject 'unexpected-provisioning-owner'
    }
    if ([IO.Directory]::GetFileSystemEntries($target).Length -ne 0) { Reject 'not-empty' }
    # Do not request WRITE_OWNER when the caller already owns the directory.
    $script:stage = 'provision-owner'
    if ($owner -ne $sid.Value) { $acl.SetOwner($sid) }
    $script:stage = 'provision-dacl'
    # Replace only the DACL. The protected descriptor grants inheritable
    # full control to the caller and SYSTEM using locale-independent SIDs.
    $dacl = 'D:P(A;OICI;FA;;;' + $sid.Value + ')(A;OICI;FA;;;SY)'
    $acl.SetSecurityDescriptorSddlForm($dacl, [Security.AccessControl.AccessControlSections]::Access)
    $script:stage = 'provision-write'
    [IO.Directory]::SetAccessControl($target, $acl)
  }
}
$full = [int][Security.AccessControl.FileSystemRights]::FullControl
AssertTree $env:NUVYN_RESET_ACL_PATH
`

export async function verifyWindowsResetDirectory(dir: string, provision = false) {
  requireMigration(process.platform === 'win32' && /^[a-z]:\\/i.test(dir) && (await lstat(dir)).isDirectory()
    && await realpath(dir) === dir, 'dev-reset-windows-path-unverified')
  await runWindowsProbe(script, { NUVYN_RESET_ACL_PATH: dir, NUVYN_RESET_ACL_CREATE: provision ? '1' : '' }, true)
}
