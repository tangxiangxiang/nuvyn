import { constants, type Stats } from 'node:fs'
import { access, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { writeCreateOnlyDurableFile } from '../durableCreateOnlyFile.js'
import { readCanonicalEnv } from '../env.js'
import { acquireVaultWriterOwnership } from '../vaultWriterOwnership.js'
import { canonicalDir, separateRoots } from './inventory.js'
import { MigrationError, requireMigration } from './errors.js'

const PURPOSES = {
  transfer: ['nuvyn-online-export-v1', 'Nuvyn online migration workspace v1\n'],
  restore: ['nuvyn-browser-restore-v1', 'Nuvyn browser restore workspace v1\n'],
  repair: ['nuvyn-data-repair-v1', 'Nuvyn data repair workspace v1\n'],
} as const
const MARKER = '.owner'
const JOB = 'active-job'

export const DEFAULT_MIGRATION_WORKSPACE = '.nuvyn-migration'
const DEFAULT_MARKER = 'Nuvyn development migration workspace v1\n'

type Source = { vault: string; data: string; control?: string; vaultMount?: string; dataMount?: string }
export type SelectedWorkspace = { directory: string; automatic: boolean; control?: string; storeMounts?: string[] }
export type MigrationWorkspace = string | SelectedWorkspace

export function selectMigrationWorkspace(
  env: NodeJS.ProcessEnv, options: { projectRoot?: string; control?: string; storeMounts?: string[] } = {},
): SelectedWorkspace | undefined {
  const override = readCanonicalEnv(env, 'NUVYN_MIGRATION_WORK_DIR')
  const directory = override ?? (options.projectRoot && path.join(options.projectRoot, DEFAULT_MIGRATION_WORKSPACE))
  return directory ? { directory: path.resolve(directory), automatic: !override, control: options.control, storeMounts: options.storeMounts } : undefined
}

let servingWorkspace: SelectedWorkspace | undefined
export function getServingMigrationWorkspace() { return servingWorkspace }
export function setServingMigrationWorkspace(workspace: SelectedWorkspace | undefined) { servingWorkspace = workspace }

function requirePrivate(stat: Stats) {
  requireMigration(process.platform === 'win32' || (stat.mode & 0o077) === 0
    && (process.getuid === undefined || stat.uid === process.getuid()), 'unsafe-online-workspace')
}

function requireOwnedDirectory(stat: Stats) {
  requireMigration(stat.isDirectory() && (process.platform === 'win32' || (stat.mode & 0o722) === 0o700
    && (process.getuid === undefined || stat.uid === process.getuid())), 'unsafe-online-workspace')
}

async function requireMarker(file: string, expected: string) {
  const stamp = await lstat(file)
  requireMigration(stamp.isFile() && stamp.nlink === 1 && stamp.size === expected.length, 'unsafe-online-workspace')
  requirePrivate(stamp)
  requireMigration(await readFile(file, 'utf8') === expected, 'unsafe-online-workspace')
}

async function resolveWorkspaceParent(config: MigrationWorkspace, source: Source, initialize = false) {
  const selection = typeof config === 'string' ? { directory: config, automatic: false } : config
  const project = await canonicalDir(path.dirname(selection.directory))
  const candidate = path.join(project, path.basename(selection.directory))
  const extra = 'storeMounts' in selection ? selection.storeMounts ?? [] : []
  const stores = [source.vault, source.data, ...extra, source.vaultMount, source.dataMount]
  for (const root of new Set(stores)) {
    if (root) separateRoots(await canonicalDir(root), candidate)
  }
  const control = source.control ?? ('control' in selection ? selection.control : undefined)
  if (control) separateRoots(await canonicalDir(control), candidate)
  if (selection.automatic) requireOwnedDirectory(await lstat(project))
  if (selection.automatic && initialize) {
    // Only the process that created this root may mark it as ours.
    const created = await mkdir(candidate, { mode: 0o700 }).then(() => true, error => {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    })
    if (created) {
      const owned = await lstat(candidate)
      requireOwnedDirectory(owned)
      requirePrivate(owned)
      requireMigration(await canonicalDir(candidate) === candidate, 'unsafe-online-workspace')
      await writeCreateOnlyDurableFile(path.join(candidate, MARKER), DEFAULT_MARKER, { mode: 0o600 })
    }
  }
  const stat = await lstat(candidate)
  requireOwnedDirectory(stat)
  const canonical = await canonicalDir(candidate)
  requireMigration(path.relative(candidate, canonical) === '', 'unsafe-online-workspace')
  if (selection.automatic) {
    requirePrivate(stat)
    await requireMarker(path.join(candidate, MARKER), DEFAULT_MARKER)
  }
  await access(candidate, constants.R_OK | constants.W_OK | constants.X_OK)
  return canonical
}

async function verifyPurpose(root: string, contents: string) {
  const stat = await lstat(root)
  requireOwnedDirectory(stat)
  requireMigration(await realpath(root) === root, 'unsafe-online-workspace')
  requirePrivate(stat)
  await requireMarker(path.join(root, MARKER), contents)
  await access(root, constants.R_OK | constants.W_OK | constants.X_OK)
  return stat
}

/** Read-only capability probe; startup or a real job owns provisioning. */
export async function checkOnlineWorkspace(config: MigrationWorkspace, source: Source, purpose: keyof typeof PURPOSES = 'transfer') {
  const parent = await resolveWorkspaceParent(config, source)
  const [name, contents] = PURPOSES[purpose]
  const root = path.join(parent, name)
  const exists = await lstat(root).then(() => true, error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  })
  if (exists) await verifyPurpose(root, contents)
  return parent
}

/** Work only in one private, purpose-marked child of the staging mount.
 * No arbitrary or wildcard restart deletion. */
export async function acquireOnlineWorkspace(config: MigrationWorkspace, source: Source, purpose: keyof typeof PURPOSES = 'transfer') {
  const [workspaceName, markerContent] = PURPOSES[purpose]
  const parent = await resolveWorkspaceParent(config, source)
  const root = path.join(parent, workspaceName)
  const marker = path.join(root, MARKER)
  try {
    await mkdir(root, { mode: 0o700 })
    await writeFile(marker, markerContent, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const stat = await verifyPurpose(root, markerContent)

  const lease = await acquireVaultWriterOwnership(root)
  const job = path.join(root, JOB)
  const clean = async () => {
    const current = await verifyPurpose(root, markerContent)
    requireMigration(current.dev === stat.dev && current.ino === stat.ino && current.birthtimeMs === stat.birthtimeMs, 'unsafe-online-workspace')
    let generation: Stats
    try { generation = await lstat(job) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    requireMigration(generation.isDirectory() && generation.dev === stat.dev && await realpath(job) === job,
      'unsafe-online-workspace')
    requirePrivate(generation)
    await rm(job, { recursive: true })
  }
  return {
    root,
    job,
    clean,
    async release() {
      if (!await lease.release()) throw new MigrationError('online-workspace-release-failed')
    },
  }
}

export async function recoverOnlineWorkspace(config: SelectedWorkspace | undefined, source: Source): Promise<void> {
  if (!config) return
  let parent: string
  try {
    parent = await resolveWorkspaceParent(config, source, config.automatic)
  } catch (error) {
    reportWorkspaceUnavailable(error)
    return
  }
  for (const purpose of ['transfer', 'repair'] as const) {
    try {
      // Do not create a repair workspace for installations that have never
      // used it; restart only cleans an already provisioned repair job.
      if (purpose === 'repair') {
        const found = await lstat(path.join(parent, PURPOSES.repair[0])).then(() => true, error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
          throw error
        })
        if (!found) continue
      }
      const workspace = await acquireOnlineWorkspace(config, source, purpose)
      try { await workspace.clean() } finally { await workspace.release() }
    } catch (error) {
      // Never log paths, configuration values, or arbitrary exceptions.
      reportWorkspaceUnavailable(error)
    }
  }
}

export function reportWorkspaceUnavailable(error: unknown): void {
  const value = error as NodeJS.ErrnoException | undefined
  const code = error instanceof MigrationError ? error.code : /^(ENOENT|ENOTDIR|EACCES|EPERM|ELOOP|EROFS|ENOSPC|EBUSY)$/.test(value?.code ?? '') ? value!.code : 'unknown'
  console.warn('[nuvyn] migration: workspace unavailable', code)
}
