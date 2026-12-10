import type { Stats } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readCanonicalEnv } from '../env.js'
import { acquireVaultWriterOwnership } from '../vaultWriterOwnership.js'
import { canonicalDir, separateRoots } from './inventory.js'
import { MigrationError, requireMigration } from './errors.js'

const WORKSPACE_NAME = 'nuvyn-online-export-v1'
const MARKER = '.owner'
const JOB = 'active-job'
const MARKER_CONTENT = 'Nuvyn online migration workspace v1\n'

type Source = { vault: string; data: string }

function requirePrivate(stat: Stats) {
  requireMigration(process.platform === 'win32' || (stat.mode & 0o077) === 0
    && (process.getuid === undefined || stat.uid === process.getuid()), 'unsafe-online-workspace')
}

/** Work only in one private, purpose-marked child of the explicitly
 * configured staging mount. No arbitrary or wildcard restart deletion. */
export async function acquireOnlineWorkspace(config: string, source: Source) {
  const parent = await canonicalDir(config)
  separateRoots(await canonicalDir(source.vault), parent)
  separateRoots(await canonicalDir(source.data), parent)
  const parentStat = await lstat(parent)
  requireMigration(process.platform === 'win32' || (parentStat.mode & 0o022) === 0
    && (process.getuid === undefined || parentStat.uid === process.getuid()), 'unsafe-online-workspace')
  const root = path.join(parent, WORKSPACE_NAME)
  const marker = path.join(root, MARKER)
  try {
    await mkdir(root, { mode: 0o700 })
    await writeFile(marker, MARKER_CONTENT, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const stat = await lstat(root)
  requireMigration(stat.isDirectory() && await realpath(root) === root, 'unsafe-online-workspace')
  requirePrivate(stat)
  const stamp = await lstat(marker)
  requireMigration(stamp.isFile() && stamp.nlink === 1 && stamp.size === MARKER_CONTENT.length,
    'unsafe-online-workspace')
  requirePrivate(stamp)
  requireMigration(await readFile(marker, 'utf8') === MARKER_CONTENT, 'unsafe-online-workspace')

  const lease = await acquireVaultWriterOwnership(root)
  const job = path.join(root, JOB)
  const clean = async () => {
    requireMigration(await realpath(root) === root, 'unsafe-online-workspace')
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
    job,
    clean,
    async release() {
      if (!await lease.release()) throw new MigrationError('online-workspace-release-failed')
    },
  }
}

export async function recoverOnlineWorkspace(source: Source): Promise<void> {
  const dir = readCanonicalEnv(process.env, 'NUVYN_MIGRATION_WORK_DIR')
  if (!dir) return
  try {
    const workspace = await acquireOnlineWorkspace(dir, source)
    try { await workspace.clean() } finally { await workspace.release() }
  } catch {
    // A bad optional staging mount must not alter or prevent the application
    // opening its normal source stores. The export endpoint will fail closed.
    console.warn('[nuvyn] migration: online workspace recovery unavailable')
  }
}
