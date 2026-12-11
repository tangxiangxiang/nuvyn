import { requireMigration } from './migration/errors.js'
import { enrollStoragePairing, inspectStoragePairing, isFreshStorage, recoverStoragePairing } from './migration/pairing.js'
import { migrationControlPath, resolveManagedStorage } from './storageLayout.js'
import { MIGRATION_SETUP_PATH } from '../shared/instanceMigration.js'
import { acquireRuntimeInstanceWriterOwnership } from './migration/cutoverRuntime.js'
import { isOnlineExportControl } from './migration/barrier.js'
import { startOnlineExportServing, stopOnlineExportServing } from './migration/routes.js'
import { DEFAULT_MIGRATION_WORKSPACE, recoverOnlineWorkspace, selectMigrationWorkspace } from './migration/onlineWorkspace.js'
import { recoverNoteBatch } from './routes/noteBatch.js'
import { recoverNoteImport } from './noteImportTransaction.js'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
// Load .env into process.env BEFORE the Hono app reads it. Vite's
// default .env handling only exposes VITE_* vars to the client
// build; server-side process.env stays empty without this.
import dotenv from 'dotenv'
dotenv.config({ override: true })
import type { Plugin } from 'vite'
import app from './index.ts'
import { CONTENT_DIR } from './paths.ts'
import { ensureInitialFolders } from './seed.ts'
import { getDataDir, getDb } from './db.ts'
import { loadAuthConfig } from './auth/config.ts'
import { initializeAuthRuntime } from './auth/runtime.ts'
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
import {
  installVaultWriterShutdownHandlers,
} from './vaultWriterOwnership.ts'

export function serverPlugin(): Plugin {
  let stopLedgerMaintenance: (() => void) | undefined
  return {
    name: 'nuvyn-server',
    config: () => ({ server: { watch: { ignored: [`**/${DEFAULT_MIGRATION_WORKSPACE}`, `**/${DEFAULT_MIGRATION_WORKSPACE}/**`] } } }),
    async configureServer(server) {
      if (resolveManagedStorage(process.env)) throw new Error('managed-storage-requires-production-runtime')
      const writerOwnership = await acquireRuntimeInstanceWriterOwnership(CONTENT_DIR, getDataDir())
      try {
        // Keep dev startup on the same root initialization contract as
        // production. Seed is idempotent and runs before auth, recovery,
        // and metadata scans can observe the vault.
        const freshStorage = await isFreshStorage(CONTENT_DIR, getDataDir())
        await recoverStoragePairing(getDb(), CONTENT_DIR, getDataDir())
        if (freshStorage) await enrollStoragePairing(getDb(), CONTENT_DIR, getDataDir(), 'new-instance')
        const { state: pairingState } = await inspectStoragePairing(getDb(), CONTENT_DIR)
        requireMigration(pairingState !== 'mismatched' && pairingState !== 'incomplete', 'storage-pairing-' + pairingState)
        await ensureInitialFolders(CONTENT_DIR)
        // Reconcile operations interrupted by a previous crash BEFORE any
        // /api request is served (see server/crashRecovery.ts). Never throws.
        const authOrigin = readCanonicalEnv(process.env, 'NUVYN_PUBLIC_ORIGIN') ?? 'http://localhost:5173'
        initializeAuthRuntime({
          db: getDb(),
          config: loadAuthConfig({ ...process.env, NUVYN_PUBLIC_ORIGIN: authOrigin }),
          env: process.env,
        })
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
        server.middlewares.use(async (req, res, next) => {
          if (!req.url?.startsWith('/api/')) return next()
          const url = `http://localhost${req.url}`
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) {
            if (Array.isArray(v)) v.forEach((vv) => headers.append(k, vv))
            else if (v != null) headers.set(k, String(v))
          }
          const method = req.method ?? 'GET'
          const pathname = new URL(url).pathname
          const exportControl = isOnlineExportControl(method, pathname)
          const streamedRequest = exportControl || (method === 'POST' && pathname === MIGRATION_SETUP_PATH)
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
          const fetchRes = await app.fetch(new Request(url, init))
          res.statusCode = fetchRes.status
          fetchRes.headers.forEach((v, k) => res.setHeader(k, v))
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
        })
        let draining: Promise<void> | undefined
        const drain = () => draining ??= stopOnlineExportServing()
        const closeVite = typeof server.close === 'function' ? server.close.bind(server) : async () => {}
        let closing: Promise<void> | undefined
        // Vite's own SIGTERM path exits as soon as server.close() resolves.
        // Make that promise include draining and lease release as well.
        server.close = () => closing ??= (async () => {
          stopLedgerMaintenance?.()
          await drain()
          await closeVite()
          if (!await writerOwnership.release()) throw new Error('Instance writer ownership could not be released')
        })()
        const removeSignalHandlers = installVaultWriterShutdownHandlers(writerOwnership, () => server.close())
        server.httpServer?.once('close', () => {
          stopLedgerMaintenance?.()
          removeSignalHandlers()
          void drain().then(() => writerOwnership.release()).catch(() => {
            console.error('[nuvyn] instance writers did not drain; retained writer ownership')
          })
        })
      } catch (error) {
        stopLedgerMaintenance?.()
        await stopOnlineExportServing()
        await writerOwnership.release()
        throw error
      }
    },
    closeBundle() {
      stopLedgerMaintenance?.()
    },
  }
}
