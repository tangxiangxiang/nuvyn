import type { Stats } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readCanonicalEnv } from '../env.js'
import { acquireVaultWriterOwnership } from '../vaultWriterOwnership.js'
import { canonicalDir, separateRoots } from './inventory.js'
import { MigrationError, requireMigration } from './errors.js'

const PURPOSES = {
  transfer: ['nuvyn-online-export-v1', 'Nuvyn online migration workspace v1\n'],
  restore: ['nuvyn-browser-restore-v1', 'Nuvyn browser restore workspace v1\n'],
} as const
const MARKER = '.owner'
const JOB = 'active-job'

type Source = { vault: string; data: string }

function requirePrivate(stat: Stats) {
  requireMigration(process.platform === 'win32' || (stat.mode & 0o077) === 0
    && (process.getuid === undefined || stat.uid === process.getuid()), 'unsafe-online-workspace')
}

/** Work only in one private, purpose-marked child of the explicitly
 * configured staging mount. No arbitrary or wildcard restart deletion. */
export async function acquireOnlineWorkspace(config: string, source: Source, purpose: keyof typeof PURPOSES = 'transfer') {
  const [workspaceName, markerContent] = PURPOSES[purpose]
  const parent = await canonicalDir(config)
  separateRoots(await canonicalDir(source.vault), parent)
  separateRoots(await canonicalDir(source.data), parent)
  const parentStat = await lstat(parent)
  requireMigration(process.platform === 'win32' || (parentStat.mode & 0o022) === 0
    && (process.getuid === undefined || parentStat.uid === process.getuid()), 'unsafe-online-workspace')
  const root = path.join(parent, workspaceName)
  const marker = path.join(root, MARKER)
  try {
    await mkdir(root, { mode: 0o700 })
    await writeFile(marker, markerContent, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const stat = await lstat(root)
  requireMigration(stat.isDirectory() && await realpath(root) === root, 'unsafe-online-workspace')
  requirePrivate(stat)
  const stamp = await lstat(marker)
  requireMigration(stamp.isFile() && stamp.nlink === 1 && stamp.size === markerContent.length,
    'unsafe-online-workspace')
  requirePrivate(stamp)
  requireMigration(await readFile(marker, 'utf8') === markerContent, 'unsafe-online-workspace')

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
    root,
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
