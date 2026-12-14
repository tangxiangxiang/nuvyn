import { execFile } from 'node:child_process'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import Database from 'better-sqlite3'
import { MigrationError, requireMigration } from './errors.js'
import { assertSameScan, sameStat, scan } from './inventory.js'
import { captureSourceMasterKey, type SourceMasterKey } from './sourceMasterKey.js'

const run = promisify(execFile)
const stateName = 'development-reset.sqlite'
const applicationId = 0x4e565752 // NVWR
const stateSchema = [
  ['reset_records', 'CREATE TABLE reset_records(name TEXT PRIMARY KEY, content TEXT NOT NULL) STRICT'],
  ['selection', 'CREATE TABLE selection (slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT, vault TEXT NOT NULL, data TEXT NOT NULL, database TEXT) STRICT'],
] as const
const guid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

export async function verifyWindowsResetDirectory(dir: string, provision = false, tree = false, protectedRoot = false) {
  requireMigration(process.platform === 'win32' && /^[a-z]:\\/i.test(dir) && (await lstat(dir)).isDirectory()
    && await realpath(dir) === dir, 'dev-reset-windows-path-unverified')
  // Only a fresh empty opt-in root can be provisioned. Existing profiles
  // are checked, never silently made private by rewriting their ACL.
  const script = `$ErrorActionPreference = 'Stop'
$target = $env:NUVYN_RESET_ACL_PATH
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($target))
if ($drive.DriveFormat -ne 'NTFS' -or $drive.DriveType -ne 'Fixed') { throw 'Not fixed NTFS' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
function AssertPlain($file) {
  if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point' }
}
for ($p = [IO.DirectoryInfo]::new($target); $null -ne $p; $p = $p.Parent) { AssertPlain $p.FullName }
if ($env:NUVYN_RESET_ACL_CREATE -eq '1') {
  if ([IO.Directory]::GetFileSystemEntries($target).Length -ne 0) { throw 'Not empty' }
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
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

/** Disallow a direct Vite startup pointed at an opted-in generation.
 * Include the original fixed pair and the private work/checkpoint trees.
 * The supervisor's verified profile startup path does not use this probe. */
export async function assertWindowsResetPathNotStandalone(dir: string) {
  if (process.platform !== 'win32') return
  let current = await realpath(dir).catch(error => {
    if (error.code === 'ENOENT') return path.resolve(dir)
    throw error
  })
  while (path.dirname(current) !== current) {
    const record = await lstat(path.join(current, 'control', stateName)).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    requireMigration(!record, 'dev-reset-supervisor-required')
    current = path.dirname(current)
  }
}

export function windowsResetRoots(root: string, id?: string) {
  requireMigration(!id || guid.test(id), 'dev-reset-intent-invalid')
  const area = id ? path.join(root, 'work', id, 'reset-candidate') : root
  return { vault: path.join(area, 'vault'), data: path.join(area, 'data') }
}

async function storageIdentity(filename: string, file = false) {
  const st = await lstat(filename, { bigint: true })
  requireMigration((file ? st.isFile() && st.nlink === 1n : st.isDirectory())
    && st.ino !== 0n && st.birthtimeNs !== 0n && await realpath(filename) === filename,
    'dev-reset-active-storage-invalid')
  return [st.dev, st.ino, st.birthtimeNs].join(':')
}

export async function initializeWindowsResetState(root: string, control: string) {
  const filename = path.join(control, stateName)
  const created = await open(filename, 'wx', 0o600)
  await created.close()
  const db = new Database(filename, { fileMustExist: true })
  try {
    db.pragma('synchronous = EXTRA')
    requireMigration(db.pragma('journal_mode = DELETE', { simple: true }) === 'delete', 'dev-reset-windows-state-invalid')
    const roots = windowsResetRoots(root)
    const [vault, data] = await Promise.all([storageIdentity(roots.vault), storageIdentity(roots.data)])
    db.transaction(() => {
      db.pragma('application_id = ' + applicationId)
      db.exec(stateSchema.map(([, ddl]) => ddl).join(';'))
      db.prepare('INSERT INTO selection VALUES (1, NULL, ?, ?, NULL)').run(vault, data)
    })()
  } finally { db.close() }
}

async function withState<T>(control: string, use: (db: Database.Database) => T) {
  const filename = path.join(control, stateName)
  const before = await lstat(filename, { bigint: true })
  requireMigration(before.isFile() && before.nlink === 1n && before.ino !== 0n && await realpath(filename) === filename,
    'dev-reset-windows-state-invalid')
  // A hot rollback journal can legitimately change contents on open. Never
  // create a replacement selector or infer one from existing directories.
  const db = new Database(filename, { fileMustExist: true })
  try {
    const after = await lstat(filename, { bigint: true })
    requireMigration(after.isFile() && after.nlink === 1n && after.dev === before.dev && after.ino === before.ino
      && after.birthtimeNs === before.birthtimeNs, 'dev-reset-windows-state-invalid')
    db.pragma('trusted_schema = OFF')
    db.pragma('synchronous = EXTRA')
    const schema = db.prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").raw().all()
    requireMigration(db.pragma('journal_mode', { simple: true }) === 'delete'
      && db.pragma('application_id', { simple: true }) === applicationId && JSON.stringify(schema) === JSON.stringify(stateSchema),
      'dev-reset-windows-state-invalid')
    return use(db)
  } finally { db.close() }
}

export function readWindowsResetRecord(control: string, name: string, limit: number) {
  return withState(control, db => {
    const row = db.prepare('SELECT content FROM reset_records WHERE name=?').pluck().get(name)
    if (row === undefined) return null
    requireMigration(typeof row === 'string' && row.length > 0 && Buffer.byteLength(row) <= limit,
      'dev-reset-windows-state-invalid')
    return row
  })
}

export function publishWindowsResetRecord(control: string, name: string, content: string) {
  return withState(control, db => { db.prepare('INSERT INTO reset_records VALUES (?, ?)').run(name, content) })
}

export function deleteWindowsResetRecord(control: string, name: string, content: string) {
  return withState(control, db => {
    requireMigration(db.prepare('DELETE FROM reset_records WHERE name=? AND content=?').run(name, content).changes === 1,
      'reset-plan-stale')
  })
}

export async function readWindowsResetSelection(root: string, control: string) {
  const row = await withState(control, db => {
    requireMigration(db.pragma('quick_check', { simple: true }) === 'ok', 'dev-reset-windows-state-invalid')
    return db.prepare('SELECT id, vault, data, database FROM selection WHERE slot=1').get() as
      | { id: string | null; vault: string; data: string; database: string | null } | undefined
  })
  requireMigration(row && (row.id === null || typeof row.id === 'string' && guid.test(row.id)),
    'dev-reset-windows-state-invalid')
  const roots = windowsResetRoots(root, row.id ?? undefined)
  const [vault, data] = await Promise.all([storageIdentity(roots.vault), storageIdentity(roots.data)])
  const database = row.id ? await storageIdentity(path.join(roots.data, 'nuvyn.db'), true) : null
  requireMigration(vault === row.vault && data === row.data && database === row.database, 'dev-reset-active-storage-identity-mismatch')
  return { id: row.id, roots }
}

export async function selectWindowsResetGeneration(root: string, control: string, id: string) {
  const selected = await readWindowsResetSelection(root, control)
  requireMigration(!selected.id, 'cutover-control-already-used')
  const candidate = windowsResetRoots(root, id)
  const [vault, data, database] = await Promise.all([
    storageIdentity(candidate.vault), storageIdentity(candidate.data), storageIdentity(path.join(candidate.data, 'nuvyn.db'), true),
  ])
  await withState(control, db => {
    requireMigration(db.prepare('UPDATE selection SET id=?, vault=?, data=?, database=? WHERE slot=1 AND id IS NULL')
      .run(id, vault, data, database).changes === 1, 'cutover-control-already-used')
  })
}

export async function syncWindowsResetFiles(root: string, signal: AbortSignal) {
  await verifyWindowsResetDirectory(root, false, true)
  const entries = await scan(root, () => 'keep', signal)
  for (const entry of entries) {
    signal.throwIfAborted()
    if (entry.kind !== 'file') continue
    const filename = path.join(root, entry.name)
    requireMigration(await realpath(filename) === filename, 'dev-reset-windows-path-unverified')
    const fd = await open(filename, 'r+')
    try {
      requireMigration(sameStat(entry.stat, await fd.stat({ bigint: true })), 'source-changed')
      await fd.sync()
      requireMigration(sameStat(entry.stat, await fd.stat({ bigint: true })), 'source-changed')
    } finally { await fd.close() }
  }
  assertSameScan(entries, await scan(root, () => 'keep', signal))
}

/** The new owner's instance may legitimately change its database after the
 * first boot. It must never regenerate a lost DEK-wrapping key on restart. */
export function windowsResetMasterKeyFingerprint(source: SourceMasterKey, data: string, expected?: string) {
  const captured = captureSourceMasterKey(source, data)
  try {
    requireMigration(captured.key && (!expected || captured.fingerprint === expected), 'dev-reset-active-master-key-mismatch')
    captured.assertUnchanged()
    return captured.fingerprint
  } finally { captured.key?.fill(0) }
}
