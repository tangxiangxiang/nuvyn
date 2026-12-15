import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertLocalResetStorage, windowsStorageChecks } from '../server/instanceReset/platform.js'
import { runWindowsProbe } from '../server/instanceReset/windowsProbe.js'
import { scan, separateRoots } from '../server/migration/inventory.js'
import { requireMigration, MigrationError } from '../server/migration/errors.js'
import { acquireInstanceWriterOwnership } from '../server/vaultWriterOwnership.js'

// Offline only. Never accept a repair request or a target path from the web app.
const repair = `${windowsStorageChecks}
$plans = @{}
$verifying = $false
function OutsideWriter($rule, $writes, $root) {
  if ($verifying -or !$rule.IsInherited) { Reject 'outside-writer' }
  if ($root) { $script:affected = $true }
  if (!$affected) { Reject 'child-only-writer' }
}
function InspectRoot($target) {
  $script:affected = $false
  AssertTree $target
  if (!$affected) { return }
  $script:stage = 'repair-plan'
  $acl = [IO.Directory]::GetAccessControl($target)
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -ne $sid.Value -and ($owner -ne 'S-1-5-32-544' -or $identity.Owner.Value -ne $owner)) {
    Reject 'not-current-owner'
  }
  if ($acl.AreAccessRulesProtected) { Reject 'protected-root' }
  $before = $acl.GetSecurityDescriptorBinaryForm()
  # Preserve generic inherit-only masks and unmapped SIDs without name lookup.
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($before, 0)
  $dacl = $descriptor.DiscretionaryAcl
  for ($i = $dacl.Count - 1; $i -ge 0; $i--) {
    $ace = $dacl[$i]
    if (!$ace.IsInherited -or $ace.AceType -ne 'AccessAllowed') { Reject 'custom-root-acl' }
    $ace.AceFlags = [int]$ace.AceFlags -band (-bnot [int][Security.AccessControl.AceFlags]::Inherited)
    $principal = $ace.SecurityIdentifier.Value
    if ($principal -eq $sid.Value -or $principal -in $trustedOwners -or $principal -eq 'S-1-3-4') { continue }
    if (($ace.AccessMask -band 0x500D0156) -ne 0) { $dacl.RemoveAce($i) }
  }
  $bytes = [byte[]]::new($descriptor.BinaryLength)
  $descriptor.GetBinaryForm($bytes, 0)
  $acl.SetSecurityDescriptorBinaryForm($bytes, [Security.AccessControl.AccessControlSections]::Access)
  $acl.SetAccessRuleProtection($true, $true)
  # The current owner may have relied on Authenticated Users for Modify.
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'Modify', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
  $plans[$store] = @{ path = $target; before = $before; acl = $acl }
}
$store = 'vault'
InspectRoot $env:NUVYN_RESET_VAULT_PROBE
$store = 'data'
InspectRoot $env:NUVYN_RESET_DATA_PROBE
$changed = @()
try {
  foreach ($store in @('vault','data')) {
    if (!$plans.ContainsKey($store)) { continue }
    $plan = $plans[$store]
    $stage = 'repair-write'
    $null = PlainAttributes $plan.path
    $current = [IO.Directory]::GetAccessControl($plan.path)
    if ([Convert]::ToBase64String($current.GetSecurityDescriptorBinaryForm()) -cne [Convert]::ToBase64String($plan.before)) {
      Reject 'acl-changed'
    }
    [IO.Directory]::SetAccessControl($plan.path, $plan.acl)
    $changed += $plan
  }
  $verifying = $true
  $store = 'vault'
  AssertTree $env:NUVYN_RESET_VAULT_PROBE
  $store = 'data'
  AssertTree $env:NUVYN_RESET_DATA_PROBE
} catch {
  foreach ($plan in $changed) {
    $null = PlainAttributes $plan.path
    $restore = [IO.Directory]::GetAccessControl($plan.path)
    $restore.SetSecurityDescriptorBinaryForm($plan.before, [Security.AccessControl.AccessControlSections]::Access)
    [IO.Directory]::SetAccessControl($plan.path, $restore)
  }
  throw
}
`

export async function repairInheritedStorageAccess(vault: string, data: string) {
  requireMigration(process.platform === 'win32', 'windows-required')
  separateRoots(vault, data)
  for (const root of [vault, data]) {
    requireMigration(/^[a-z]:\\/i.test(root) && path.dirname(root) !== root && await realpath(root) === root
      && (await lstat(root)).isDirectory(), 'reset-storage-unsafe-path')
    // Reject hard links and path substitutions before Windows propagates inheritance.
    await scan(root, () => 'keep', AbortSignal.timeout(120_000))
  }
  requireMigration((await lstat(path.join(vault, '.nuvyn/storage-identity.json'))).isFile()
    && (await lstat(path.join(data, 'nuvyn.db'))).isFile(), 'reset-storage-unrecognized-entry')
  const lease = await acquireInstanceWriterOwnership(vault, data, { refuseExisting: true })
  try {
    await runWindowsProbe(repair, { NUVYN_RESET_VAULT_PROBE: vault, NUVYN_RESET_DATA_PROBE: data })
    await assertLocalResetStorage(vault, data)
  } finally { await lease.release() }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const project = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  if (process.platform !== 'win32' || process.argv.length !== 3 || process.argv[2] !== '--apply') {
    console.error('Windows only. Stop Nuvyn first. Use --apply to restrict inherited writers on src/content and data.')
    process.exitCode = 1
  } else {
    try {
      await repairInheritedStorageAccess(path.join(project, 'src/content'), path.join(project, 'data'))
      console.log('Vault and Data filesystem checks passed. No reset was requested.')
    } catch (error) {
      console.error(error instanceof MigrationError ? error.code : 'Check the default storage paths and stop all writers before repair.')
      process.exitCode = 1
    }
  }
}
