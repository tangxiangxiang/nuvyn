import { randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { instanceWriteBarrier } from './barrier.js'
import { publishResetConfirmation, reserveBrowserRestore } from './browserRestoreCandidate.js'
import { syncRestoreCandidate, syncRestoreDirectory } from './cutoverJournal.js'
import { MigrationError, requireMigration } from './errors.js'
import { exportCapturedPackage, isPartialManifest } from './package.js'
import { requireResetSetupToken, prepareResetCandidate } from './resetCandidate.js'
import { checkedResetConfirmation, matchesResetSetup, RESET_PLAN_TTL_MS, resetSetupProof, type ResetConfirmation } from './resetConfirmation.js'
import { captureResetSourceProof } from './resetSourceProof.js'
import { ciphertextProof, compareSavedBackup } from './savedBackupProof.js'
import { captureResetLiveSnapshot, type LiveSnapshotSource } from './snapshot.js'

type Scope = {
  source: LiveSnapshotSource & { db: Database.Database; control: string }
  owner: { user: number; session: number }
  sessionValid: () => boolean
  authorize: () => Promise<void>
  signal: AbortSignal
  env: NodeJS.ProcessEnv
}
type Reserved = Awaited<ReturnType<typeof reserveBrowserRestore>>
type Operation = {
  id: string
  owner: Scope['owner']
  target: string
  phase: 'preparing' | 'ready' | 'confirming' | 'committed'
  controller: AbortController
  done?: Promise<void>
  timer?: NodeJS.Timeout
  reserved?: Reserved
  record?: ResetConfirmation
}

function targetKey(scope: Scope) {
  return JSON.stringify([scope.source.vault, scope.source.data, scope.source.control])
}

function activeOwner(scope: Scope) {
  scope.signal.throwIfAborted()
  requireMigration(scope.sessionValid(), 'auth-session-required')
}

/** An isolated, exclusive reset preparation. In-memory plans cannot be
 * applied after a restart; only a fully confirmed durable record can. */
export class BrowserResetPreparation {
  private job?: Operation

  private async finish(job: Operation, remove: boolean) {
    clearTimeout(job.timer)
    try {
      if (remove) await job.reserved?.workspace.clean()
    } finally {
      try { await job.reserved?.workspace.release() }
      finally { if (this.job === job) this.job = undefined }
    }
  }

  async stop() {
    const job = this.job
    if (!job) return
    if (job.phase === 'committed') { await job.done; return }
    job.controller.abort()
    if (job.phase === 'ready') {
      job.phase = 'confirming'
      job.done = this.finish(job, true)
      await job.done
    } else await job.done
  }

  async cancel(owner: Scope['owner'], id: string) {
    const job = this.job
    requireMigration(job?.phase === 'ready' && job.id === id && job.owner.user === owner.user
      && job.owner.session === owner.session, 'reset-plan-stale')
    job.phase = 'confirming'
    job.done = this.finish(job, true)
    await job.done
  }

  async prepare<T>(scope: Scope & { workDir: string; password: Buffer; externalWritersPaused: boolean },
    deliver: (file: Awaited<ReturnType<typeof open>>, info: { id: string; bytes: number; expiresAt: number; signal: AbortSignal }) => Promise<T>,
  ) {
    requireMigration(!this.job, 'migration-job-busy')
    requireMigration(scope.externalWritersPaused === true, 'reset-confirmation-required')
    requireResetSetupToken(scope.env)
    activeOwner(scope)
    const job: Operation = { id: randomUUID(), owner: { ...scope.owner }, target: targetKey(scope),
      phase: 'preparing', controller: new AbortController() }
    this.job = job
    let done!: () => void
    job.done = new Promise(resolve => { done = resolve })
    const signal = AbortSignal.any([scope.signal, job.controller.signal])
    const check = () => { signal.throwIfAborted(); activeOwner(scope) }
    try {
      await scope.authorize()
      check()
      const { source, env } = scope
      const reserved = await reserveBrowserRestore(scope.workDir, source)
      job.reserved = reserved
      const { workspace } = reserved
      const filename = path.join(workspace.job, 'before-reset.nuvyn')
      const candidate = await prepareResetCandidate(workspace.job, source, env, signal, job.id)
      let sourceProof: string | undefined
      const manifest = await exportCapturedPackage({ workspace: workspace.job, output: filename,
        password: scope.password, signal }, source, dir =>
         captureResetLiveSnapshot(source, source.db, dir, signal, async keyFingerprint => {
           sourceProof = await captureResetSourceProof(source, source.db, signal, keyFingerprint)
        }))
      requireMigration(!isPartialManifest(manifest) && (manifest.version === 3 || manifest.version === 5) && sourceProof,
        'reset-complete-backup-required')
      const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const backup = await ciphertextProof(file, signal, 'reset-backup-changed')
        const expiresAt = Date.now() + RESET_PLAN_TTL_MS
        check()
        const result = await deliver(file, { id: job.id, bytes: backup.bytes, expiresAt, signal })
        const record = checkedResetConfirmation({ kind: 'reset', id: job.id, expiresAt, owner: job.owner.user,
          session: job.owner.session, backup, seal: candidate.seal, sourceProof, setupProof: resetSetupProof(env, job.id) })
        await fs.unlink(filename)
        // Do not publish a ready plan after an awaited filesystem handoff
        // if shutdown, session expiry or the request already ended.
        check()
        requireMigration(Date.now() < expiresAt, 'reset-plan-stale')
        job.record = record
        job.phase = 'ready'
        job.timer = setTimeout(() => {
          if (this.job !== job || job.phase !== 'ready') return
          job.phase = 'confirming'
          job.done = this.finish(job, true)
          void job.done.catch(() => {})
        }, Math.max(0, expiresAt - Date.now()))
        job.timer.unref()
        return result
      } finally { await file.close() }
    } catch (error) {
      await this.finish(job, true)
      throw error
    } finally { scope.password.fill(0); done() }
  }

  async confirm(scope: Scope & { id: string; saved: ReadableStream<Uint8Array>; text: string;
    backupSaved: boolean; confirmed: boolean; externalWritersPaused: boolean }) {
    requireMigration(scope.text === 'RESET' && scope.backupSaved === true && scope.confirmed === true
      && scope.externalWritersPaused === true, 'reset-confirmation-required')
    activeOwner(scope)
    const job = this.job
    requireMigration(job?.phase === 'ready' && job.id === scope.id && job.owner.user === scope.owner.user
      && job.owner.session === scope.owner.session && job.target === targetKey(scope) && job.record && job.reserved, 'reset-plan-stale')
    const record = job.record
    const { workspace } = job.reserved
    job.phase = 'confirming'
    let done!: () => void
    job.done = new Promise(resolve => { done = resolve })
    const signal = AbortSignal.any([scope.signal, job.controller.signal])
    const check = () => {
      signal.throwIfAborted()
      activeOwner(scope)
      requireMigration(Date.now() < record.expiresAt && matchesResetSetup(record, scope.env), 'reset-plan-stale')
    }
    let publicationStarted = false
    try {
      check()
      await scope.authorize()
      await compareSavedBackup(scope.saved, record.backup, signal, 'reset-backup-mismatch')
      const accepted = await instanceWriteBarrier.freeze(signal, async () => {
        check()
        requireMigration(await captureResetSourceProof(scope.source, scope.source.db, signal) === record.sourceProof,
          'reset-source-changed')
        await syncRestoreCandidate(path.join(workspace.job, 'reset-candidate'), signal)
        await syncRestoreDirectory(workspace.job)
        check()
        // Publication may have linked the complete record before reporting a
        // directory-sync error. Never remove a potentially durable intent.
        publicationStarted = true
        try { await publishResetConfirmation(workspace, scope.source, record, signal) }
        finally { instanceWriteBarrier.closeAdmission() }
        job.phase = 'committed'
        return { id: record.id }
      })
      await this.finish(job, false)
      return accepted
    } catch (error) {
      if (publicationStarted) {
        instanceWriteBarrier.closeAdmission()
        await this.finish(job, false).catch(() => {})
        // Caller must restart even for an ambiguous fsync outcome. Startup
        // either finds a complete authorized marker or leaves the old pair.
        throw new MigrationError('reset-restart-required', { cause: error })
      } else if (job.controller.signal.aborted || Date.now() >= record.expiresAt
        || (error as { code?: string }).code === 'reset-source-changed') {
        await this.finish(job, true)
      } else job.phase = 'ready'
      throw error
    } finally { done() }
  }
}
