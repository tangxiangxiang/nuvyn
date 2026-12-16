import { STORAGE_ENROLLMENT_STATUS, STORAGE_ENROLLMENT_BACKUP, STORAGE_ENROLLMENT_APPLY, CLEANUP_PLAN, CLEANUP_BACKUP, CLEANUP_APPLY, DATA_CLEANUP_PREVIEW_PATH, DATA_INTEGRITY_PATH, DATA_REPAIR_ATTACHMENT_PLAN_PATH, DATA_REPAIR_ATTACHMENT_BACKUP_PATH, DATA_REPAIR_ATTACHMENT_APPLY_PATH, DATA_REPAIR_PLAN_PATH, DATA_REPAIR_BACKUP_PATH, DATA_REPAIR_CANDIDATES_PATH, DATA_REPAIR_APPLY_PATH } from '../../shared/dataIntegrity.js'
import { MIGRATION_EXPORT_PATH, MIGRATION_OWNER_RESET_PATH, MIGRATION_OWNER_RESTORE_PATH, MIGRATION_PREFLIGHT_PATH, MIGRATION_SETUP_RESTORE_PATH } from '../../shared/instanceMigration.js'
import { ATTACHMENT_TRASH_EMPTY_PATH, ATTACHMENT_TRASH_PURGE_PATH, BOARD_ATTACHMENT_QUARANTINE_PATH } from '../../shared/attachmentProtocol.js'
import { NOTE_DELETE_ATTACHMENTS_HEADER } from '../../shared/noteApiProtocol.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { MiddlewareHandler } from 'hono'
import { MigrationError } from './errors.js'

type Admission = { active: boolean }
type Lease = { scope: Admission; release: () => void }

/**
 * Lifetime writer ownership -> this barrier -> existing Vault/Git/SQLite
 * coordination. A closing barrier admits no new writers. An admitted
 * operation may retain a child lease before it returns, including the work
 * behind an HTTP stream; socket cancellation alone doesn't finish that work.
 */
export class InstanceWriteBarrier {
  private readonly scope = new AsyncLocalStorage<Admission>()
  private readonly active = new Set<Admission>()
  private exclusive = false
  private stopping = false
  private onDrained: (() => void) | undefined

  private acquire(): Lease {
    const scope = { active: true }
    this.active.add(scope)
    return {
      scope,
      release: () => {
        if (!scope.active) return
        scope.active = false
        this.active.delete(scope)
        if (!this.active.size) this.onDrained?.()
      },
    }
  }

  enterRequest(): Lease | null {
    return this.exclusive || this.stopping ? null : this.acquire()
  }

  enterChild(): Lease | null {
    return (this.exclusive || this.stopping) && !this.scope.getStore()?.active ? null : this.acquire()
  }

  run<T>(lease: Lease, operation: () => T): T {
    return this.scope.run(lease.scope, operation)
  }

  async track<T>(operation: () => T | Promise<T>): Promise<T | undefined> {
    const lease = this.enterChild()
    if (!lease) return
    try { return await this.run(lease, operation) } finally { lease.release() }
  }

  start(): void { this.stopping = false }

  closeAdmission(): void { this.stopping = true }

  // Maintenance endpoints intentionally bypass ordinary request leases.
  // An operation that has durably closed admission cannot be followed by
  // a competing maintenance commit before the process exits.
  requireOpenAdmission(): void {
    if (this.stopping) throw new MigrationError('instance-maintenance-busy')
  }

  async stop(signal: AbortSignal): Promise<void> {
    this.stopping = true
    await this.freeze(signal, async () => {})
  }

  async freeze<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    if (this.exclusive) throw new MigrationError('instance-maintenance-busy')
    if (this.scope.getStore()?.active) throw new MigrationError('instance-maintenance-reentry')
    signal.throwIfAborted()
    this.exclusive = true
    try {
      if (this.active.size) {
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            signal.removeEventListener('abort', abort)
            reject(signal.reason)
          }
          this.onDrained = () => {
            signal.removeEventListener('abort', abort)
            resolve()
          }
          signal.addEventListener('abort', abort, { once: true })
        })
      }
      signal.throwIfAborted()
      return await operation()
    } finally {
      this.onDrained = undefined
      this.exclusive = false
    }
  }
}

export const instanceWriteBarrier = new InstanceWriteBarrier()

export const ONLINE_EXPORT_PATH = MIGRATION_EXPORT_PATH
export function isOnlineExportControl(method: string, path: string): boolean {
  return path === ONLINE_EXPORT_PATH && (method === 'POST' || method === 'GET' || method === 'DELETE')
}

export function isBrowserRestoreConfirmation(method: string, path: string): boolean {
  return method === 'PUT' && (path === MIGRATION_SETUP_RESTORE_PATH || path === MIGRATION_OWNER_RESTORE_PATH)
}

export function isBrowserResetControl(method: string, path: string): boolean {
  return path === MIGRATION_OWNER_RESET_PATH && (method === 'POST' || method === 'PUT')
}

export function isDataRepairPreparation(method: string, path: string): boolean {
  return method === 'POST' && (path === STORAGE_ENROLLMENT_STATUS || path === STORAGE_ENROLLMENT_BACKUP
    || path === STORAGE_ENROLLMENT_APPLY || path === CLEANUP_PLAN || path === CLEANUP_BACKUP || path === CLEANUP_APPLY
    || path === DATA_REPAIR_PLAN_PATH || path === DATA_REPAIR_BACKUP_PATH
    || path === DATA_REPAIR_CANDIDATES_PATH || path === DATA_REPAIR_APPLY_PATH
    || path === DATA_REPAIR_ATTACHMENT_PLAN_PATH || path === DATA_REPAIR_ATTACHMENT_BACKUP_PATH || path === DATA_REPAIR_ATTACHMENT_APPLY_PATH)
}

export function isNoteAttachmentCleanup(method: string, path: string, header: string | undefined): boolean {
  return method === 'DELETE' && path.startsWith('/api/posts/') && header === '1'
}

export function isAttachmentMaintenance(method: string, path: string): boolean {
  return method === 'POST' && (path === BOARD_ATTACHMENT_QUARANTINE_PATH || path === ATTACHMENT_TRASH_PURGE_PATH || path === ATTACHMENT_TRASH_EMPTY_PATH)
}

export const instanceWriteBoundary: MiddlewareHandler = async (c, next) => {
  // Health is static. The exact maintenance control routes coordinate their
  // own freeze; taking a request lease here would make that freeze reentrant.
  if ((c.req.method === 'GET' && c.req.path === '/api/health')
    || c.req.method === 'POST' && (c.req.path === DATA_INTEGRITY_PATH || c.req.path === DATA_CLEANUP_PREVIEW_PATH
      || c.req.path === MIGRATION_PREFLIGHT_PATH)
    // Optional Note attachment cleanup takes its own exclusive write fence.
    || isAttachmentMaintenance(c.req.method, c.req.path)
    || isNoteAttachmentCleanup(c.req.method, c.req.path, c.req.header(NOTE_DELETE_ATTACHMENTS_HEADER))
    || isOnlineExportControl(c.req.method, c.req.path)
    || isBrowserRestoreConfirmation(c.req.method, c.req.path)
    || isBrowserResetControl(c.req.method, c.req.path)
    || isDataRepairPreparation(c.req.method, c.req.path)) {
    return next()
  }
  const lease = instanceWriteBarrier.enterRequest()
  if (!lease) {
    c.header('Cache-Control', 'no-store')
    c.header('Retry-After', '2')
    return c.json({ code: 'instance-maintenance-busy', error: 'Instance export is capturing a snapshot. Please retry shortly.' }, 503)
  }
  try {
    await instanceWriteBarrier.run(lease, next)
  } finally {
    // Async stream producers have separate child leases when their work can
    // outlive the route callback. Never couple capture to response bandwidth.
    lease.release()
  }
}
