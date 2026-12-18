import { reconcileLegacyBundleOwnership } from './instanceReset/legacyBundleOwnership.js'
import { prepareStoragePairingForStartup } from './migration/pairing.js'
import { migrationControlPath, resolveManagedStorage } from './storageLayout.js'
import { browserRestoreInProgress, startBrowserRestore, stopBrowserRestore } from './migration/browserRestoreRoutes.js'
import { MIGRATION_SETUP_PATH, MIGRATION_SETUP_RESTORE_PATH, MIGRATION_OWNER_RESTORE_PATH, RESET_SETUP_LOCAL_RECOVERY_META } from '../shared/instanceMigration.js'
import { bindInPlaceReset } from './instanceReset/browser.js'
import { refuseIncompleteInPlaceReset } from './instanceReset/runtime.js'
import { signalArmedDevelopmentReset } from './devSupervisorLifecycle.js'
import { rejectRetiredDevelopmentAdoption, rejectRetiredDevelopmentProfile } from './migration/retiredDevelopmentAdoption.js'
import { acquireRuntimeInstanceWriterOwnership } from './migration/cutoverRuntime.js'
import { instanceWriteBarrier, isBrowserResetControl, isOnlineExportControl } from './migration/barrier.js'
import { startOnlineExportServing, stopOnlineExportServing } from './migration/routes.js'
import { DEFAULT_MIGRATION_WORKSPACE, recoverOnlineWorkspace, selectMigrationWorkspace } from './migration/onlineWorkspace.js'
import { recoverNoteBatch } from './routes/noteBatch.js'
import { recoverNoteImport } from './noteImportTransaction.js'
import { Readable } from 'node:stream'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
// Load .env into process.env BEFORE the Hono app reads it. Vite's
// default .env handling only exposes VITE_* vars to the client
// build; server-side process.env stays empty without this.
import dotenv from 'dotenv'
dotenv.config({ override: true })
import type { HtmlTagDescriptor, Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { bindDevSupervisorShutdown, devSupervisorEnvironment } from './devSupervisorLifecycle.js'
import { waitForGitProcesses } from './history/git.js'
import { requireMigration } from './migration/errors.js'
import { realpath } from 'node:fs/promises'
import app from './index.ts'
import { CONTENT_DIR } from './paths.ts'
import { ensureInitialFolders } from './seed.ts'
import { closeDb, getDataDir, getDatabasePath, getDb } from './db.ts'
import { loadAuthConfig } from './auth/config.ts'
import { instanceGenerationMeta } from './auth/instanceGeneration.js'
import { getAuthRuntime, initializeAuthRuntime } from './auth/runtime.ts'
import { readCanonicalEnv } from './env.ts'
import { migrateVaultMetadata } from './metadataMigration.ts'
import { initializeTagIdentityAndHealth } from './tagIdentityMigration.ts'
import { initializeTagUndoFoundationHealth } from './tagUndoHealth.ts'
import { recoverInterruptedOperations } from './crashRecovery.ts'
import { reconcileHistoryMetadata } from './history/metadataRevisions.ts'
import { AttachmentTrash } from './attachments/trash.ts'
import { AssetService } from './assets/service.ts'
import { withVaultMutation } from './vaultMutation.ts'
import { startLedgerRecycleBinMaintenance } from './ledger/recycleBinMaintenance.ts'
import { startBoardRecycleBinMaintenance } from './board/recycleBinMaintenance.ts'
import {
  installVaultWriterShutdownHandlers,
} from './vaultWriterOwnership.ts'

export function serverPlugin(): Plugin {
  let stopLedgerMaintenance: (() => void) | undefined
  let stopBoardMaintenance: (() => Promise<void>) | undefined
  let localResetSetupRecovery = false
  return {
    name: 'nuvyn-server',
    transformIndexHtml() {
      const runtime = getAuthRuntime()
      const meta = instanceGenerationMeta(runtime?.instanceGeneration ?? '')
      const tags: HtmlTagDescriptor[] = meta ? [{ tag: 'meta', attrs: meta, injectTo: 'head-prepend' }] : []
      // An HTML hint only. It contains no token, identity, or path and
      // does not authorize Setup or change the status API contract.
      if (localResetSetupRecovery && runtime?.bootstrap.setupRequired) {
        tags.push({ tag: 'meta', attrs: { name: RESET_SETUP_LOCAL_RECOVERY_META, content: 'available' }, injectTo: 'head-prepend' })
      }
      return tags
    },
    config: () => ({ server: { watch: { ignored: [`**/${DEFAULT_MIGRATION_WORKSPACE}`, `**/${DEFAULT_MIGRATION_WORKSPACE}/**`] } } }),
    async configureServer(server) {
      await rejectRetiredDevelopmentAdoption(await realpath(process.cwd()))
      if (resolveManagedStorage(process.env)) throw new Error('managed-storage-requires-production-runtime')
      const inherited = devSupervisorEnvironment()
      requireMigration(!inherited?.NUVYN_DEV_RESET_ROOT?.trim() && !process.env.NUVYN_DEV_RESET_ROOT?.trim(),
        'retired-dev-reset-profile-active')
      await rejectRetiredDevelopmentProfile([CONTENT_DIR, getDataDir()])
      let unbindInPlaceReset: (() => void) | undefined
      const writerOwnership = await acquireRuntimeInstanceWriterOwnership(CONTENT_DIR, getDataDir())
      try {
        await rejectRetiredDevelopmentAdoption(await realpath(process.cwd()))
        await refuseIncompleteInPlaceReset(getDataDir())
        // Keep dev startup on the same root initialization contract as
        // production. Seed is idempotent and runs before auth, recovery,
        // and metadata scans can observe the vault.
        await prepareStoragePairingForStartup(CONTENT_DIR, getDataDir(), getDatabasePath(), getDb)
        await ensureInitialFolders(CONTENT_DIR)
        // Reconcile operations interrupted by a previous crash BEFORE any
        // /api request is served (see server/crashRecovery.ts). Never throws.
        const authOrigin = readCanonicalEnv(process.env, 'NUVYN_PUBLIC_ORIGIN') ?? 'http://localhost:5173'
        const authConfig = loadAuthConfig({ ...process.env, NUVYN_PUBLIC_ORIGIN: authOrigin })
        initializeAuthRuntime({ db: getDb(), config: authConfig,
          env: inherited?.NUVYN_DEV_ORIGINAL_RESET_ID
            ? { ...process.env, NUVYN_SETUP_TOKEN: inherited.NUVYN_SETUP_TOKEN } : process.env })
        if (inherited && path.basename(getDatabasePath()) === 'nuvyn.db') {
          const host = server.config.server.host
          const loopback = ['localhost', '127.0.0.1', '[::1]', '::1']
          if ((host === undefined || host === false || typeof host === 'string' && loopback.includes(host))
            && authConfig.allowedOrigins.every(origin => loopback.includes(new URL(origin).hostname))) {
            const target = { vault: CONTENT_DIR, data: getDataDir(), checkout: await realpath(process.cwd()), env: process.env }
            localResetSetupRecovery = Boolean(inherited.NUVYN_DEV_ORIGINAL_RESET_ID)
              && path.relative(path.join(target.checkout, 'data', 'nuvyn.db'), getDatabasePath()) === ''
            startBrowserRestore({ local: true, target, restart: signalArmedDevelopmentReset },
              inherited.NUVYN_DEV_RESTORED_ID ? { id: inherited.NUVYN_DEV_RESTORED_ID, outcome: 'restored' } : undefined)
            unbindInPlaceReset = bindInPlaceReset({
              ...target,
              result: inherited.NUVYN_DEV_ORIGINAL_RESET_ID,
              async availability() {
                requireMigration(!browserRestoreInProgress(), 'migration-job-busy')
                requireMigration(await realpath(CONTENT_DIR) === CONTENT_DIR && await realpath(getDataDir()) === getDataDir(),
                  'reset-storage-unsafe-path')
              },
              restart: signalArmedDevelopmentReset,
            })
          }
        }
        const recovery = await recoverInterruptedOperations(CONTENT_DIR, getDb())
        await recoverNoteImport(CONTENT_DIR, getDb())
        await recoverNoteBatch(CONTENT_DIR, getDb())
        await withVaultMutation(CONTENT_DIR, () => new AttachmentTrash(getDb(), CONTENT_DIR).reconcile())
        const assetCleanup = await new AssetService(getDb()).reconcilePendingAssetDeletions()
        const assetCleanupFailures = assetCleanup.filter(result => result.error !== undefined)
        if (assetCleanupFailures.length) {
          console.warn(`[nuvyn] Board asset cleanup: ${assetCleanupFailures.length} deletion(s) remain pending`)
        }
        if (recovery.actions.length > 0) {
          console.log(`[nuvyn] crash recovery: resolved ${recovery.actions.length} interrupted operation(s)`)
          for (const action of recovery.actions) {
            console.log(`[nuvyn] crash recovery: ${action.action} ${action.file}${action.detail ? ` (${action.detail})` : ''}`)
          }
        }

        // Keep development startup aligned with production: unresolved
        // generic History metadata journals fail closed before any request
        // can observe an unproven cross-store state.
        await reconcileHistoryMetadata(getDb(), CONTENT_DIR)
        await reconcileLegacyBundleOwnership(getDb(), CONTENT_DIR)
        const report = await migrateVaultMetadata(getDb(), CONTENT_DIR)
        console.log(`[nuvyn] metadata migration: ${JSON.stringify(report)}`)
        const tagIdentityHealth = await initializeTagIdentityAndHealth(getDb(), CONTENT_DIR, report)
        console.log(`[nuvyn] tag identity health: ${JSON.stringify(tagIdentityHealth)}`)
        const tagUndoFoundationHealth = initializeTagUndoFoundationHealth(getDb())
        console.log(`[nuvyn] tag Undo foundation health: ${JSON.stringify(tagUndoFoundationHealth)}`)
        const workspace = selectMigrationWorkspace(process.env, {
          projectRoot: server.config.root, control: migrationControlPath(process.env),
        })
        await recoverOnlineWorkspace(workspace, { vault: CONTENT_DIR, data: getDataDir() })
        startOnlineExportServing(workspace)
        stopLedgerMaintenance = startLedgerRecycleBinMaintenance(getDb())
        stopBoardMaintenance = startBoardRecycleBinMaintenance(getDb())
        const pendingApi = new Set<Promise<void>>()
        let stopping = false
        const handleApi = async (req: IncomingMessage, res: ServerResponse) => {
          const url = `http://localhost${req.url}`
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) {
            if (Array.isArray(v)) v.forEach((vv) => headers.append(k, vv))
            else if (v != null) headers.set(k, String(v))
          }
          const method = req.method ?? 'GET'
          const pathname = new URL(url).pathname
          const exportControl = isOnlineExportControl(method, pathname)
          const streamedRequest = exportControl || isBrowserResetControl(method, pathname) || (method === 'POST'
            && [MIGRATION_SETUP_PATH, MIGRATION_SETUP_RESTORE_PATH, MIGRATION_OWNER_RESTORE_PATH].includes(pathname))
          const disconnect = new AbortController()
          const abort = () => { if (!res.writableFinished) disconnect.abort() }
          if (streamedRequest) res.once('close', abort)
          let body: RequestInit['body']
          if (method !== 'GET' && method !== 'HEAD' && req.readable) {
            if (streamedRequest) {
              // Let the migration route enforce its limit before buffering;
              // the regular development API keeps its existing body adapter.
              if (headers.has('content-length') || headers.has('transfer-encoding')) {
                body = Readable.toWeb(req) as ReadableStream<Uint8Array<ArrayBuffer>>
              }
            } else {
              const chunks: Buffer[] = []
              for await (const chunk of req) chunks.push(chunk as Buffer)
              if (chunks.length > 0) body = Buffer.concat(chunks)
            }
          }
          const init: RequestInit & { duplex?: 'half' } = { method, headers, body, signal: disconnect.signal }
          if (body instanceof ReadableStream) init.duplex = 'half'
          const fetchRes = await app.fetch(new Request(url, init), { outgoing: res })
          res.statusCode = fetchRes.status
          fetchRes.headers.forEach((v, k) => { if (k !== 'set-cookie') res.setHeader(k, v) })
          const cookies = fetchRes.headers.getSetCookie()
          if (cookies.length) res.setHeader('Set-Cookie', cookies)
          if (fetchRes.body && (exportControl || fetchRes.headers.get('content-type')?.startsWith('application/x-ndjson'))) {
            // Preserve progress framing and cancel the Fetch stream when
            // Playwright or a local browser disconnects from Vite.
            try {
              await pipeline(Readable.fromWeb(fetchRes.body), res)
            } catch (error) {
              if (!res.destroyed) res.destroy(error instanceof Error ? error : undefined)
            }
          } else if (fetchRes.body) {
            const buf = Buffer.from(await fetchRes.arrayBuffer())
            res.end(buf)
          } else {
            res.end()
          }
        }
        server.middlewares.use((req, res, next) => {
          if (!req.url?.startsWith('/api/')) return next()
          if (stopping) {
            res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
            res.end(JSON.stringify({ code: 'instance-maintenance-busy', error: 'The development service is stopping.' }))
            return
          }
          const request = handleApi(req, res)
          pendingApi.add(request)
          void request.then(() => pendingApi.delete(request), error => {
            pendingApi.delete(request)
            next(error)
          })
        })

        // The small in-process middleware harness has no Vite server to
        // close; actual Vite always exposes its watcher/server close method.
        const closeVite = typeof server.close === 'function' ? server.close.bind(server) : async () => {}
        let closing: Promise<void> | undefined
        let removeShutdown = () => {}
        server.close = () => closing ??= (async () => {
          stopping = true
          unbindInPlaceReset?.()
          instanceWriteBarrier.closeAdmission()
          stopLedgerMaintenance?.()
          // Include API maintenance requests that bypass the writer barrier.
          // Do not release the SQLite handle or lease while they are running.
          await Promise.allSettled(pendingApi)
          await Promise.all([stopBrowserRestore(), stopOnlineExportServing(), stopBoardMaintenance?.()])
          await closeVite()
          await waitForGitProcesses()
          closeDb()
          if (!await writerOwnership.release()) throw new Error('Instance writer ownership could not be released')
        })().finally(() => removeShutdown())
        removeShutdown = bindDevSupervisorShutdown(() => server.close())
          ?? installVaultWriterShutdownHandlers(writerOwnership, () => server.close())
      } catch (error) {
        unbindInPlaceReset?.()
        stopLedgerMaintenance?.()
        await Promise.all([stopBrowserRestore(), stopOnlineExportServing(), stopBoardMaintenance?.()])
        await waitForGitProcesses()
        closeDb()
        await writerOwnership.release()
        throw error
      }
    },
    async closeBundle() {
      stopLedgerMaintenance?.()
      await stopBoardMaintenance?.()
    },
  }
}
