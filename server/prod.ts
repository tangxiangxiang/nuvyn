import { reconcileLegacyBundleOwnership } from './instanceReset/legacyBundleOwnership.js'
import 'dotenv/config'
import { prepareStoragePairingForStartup } from './migration/pairing.js'
import { migrationControlPath, resolveManagedStorage } from './storageLayout.js'
import { assertNotManagedStorage, prepareManagedStorage } from './migration/managedStorage.js'
import { bindInPlaceReset } from './instanceReset/browser.js'
import { recoverResetForLauncher, refuseIncompleteInPlaceReset } from './instanceReset/runtime.js'
import { requireMigration } from './migration/errors.js'
import { browserRestoreInProgress, startBrowserRestore, stopBrowserRestore } from './migration/browserRestoreRoutes.js'
import { finalizeBrowserRestoreRecovery, runConfirmedBrowserRestore } from './migration/browserRestoreCandidate.js'
import { BROWSER_RESTORE_RESTART_EXIT } from './migration/restartProtocol.js'
import { cutoverJournalExists } from './migration/cutoverJournal.js'
import { acquireRuntimeInstanceWriterOwnership } from './migration/cutoverRuntime.js'
import { startOnlineExportServing, stopOnlineExportServing } from './migration/routes.js'
import { checkOnlineWorkspace, recoverOnlineWorkspace, reportWorkspaceUnavailable, selectMigrationWorkspace } from './migration/onlineWorkspace.js'
import { recoverNoteBatch } from './routes/noteBatch.js'
import { recoverNoteImport } from './noteImportTransaction.js'
// Production entry point. The dev server (server/vite-plugin.ts)
// mounts the Hono app on Vite's middleware; in production we run a
// real Node HTTP server via @hono/node-server, serve the Vite build
// output as static assets, and fall back to index.html for SPA routes
// (the router has a catch-all splat for /vault/:pathMatch(.*)*).
//
// Run with `tsx server/prod.ts` (or compile to JS first).
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import app from './index.ts'
import { CONTENT_DIR } from './paths.ts'
import { ensureInitialFolders } from './seed.ts'
import { closeDb, getDataDir, getDatabasePath, getDb } from './db.ts'
import { migrateVaultMetadata } from './metadataMigration.ts'
import { initializeTagIdentityAndHealth } from './tagIdentityMigration.ts'
import { initializeTagUndoFoundationHealth } from './tagUndoHealth.ts'
import { recoverInterruptedOperations } from './crashRecovery.ts'
import { reconcileHistoryMetadata } from './history/metadataRevisions.ts'
import {
  installVaultWriterShutdownHandlers,
} from './vaultWriterOwnership.ts'
import { resolveAuthOrigin, resolveServerHost } from './prodConfig.ts'
import { loadAuthConfig } from './auth/config.ts'
import { instanceGenerationMeta } from './auth/instanceGeneration.js'
import { getAuthRuntime, initializeAuthRuntime } from './auth/runtime.ts'
import { AttachmentTrash } from './attachments/trash.ts'
import { AssetService } from './assets/service.ts'
import { withVaultMutation } from './vaultMutation.ts'
import { startLedgerRecycleBinMaintenance } from './ledger/recycleBinMaintenance.ts'
import { startBoardRecycleBinMaintenance } from './board/recycleBinMaintenance.ts'

const PORT = Number(process.env.PORT ?? 3000)
const HOST = resolveServerHost()
const AUTH_ORIGIN = resolveAuthOrigin(process.env, PORT, HOST)
const DIST_DIR = path.resolve(process.cwd(), 'dist')

// Cached index.html so the SPA fallback is cheap on every navigation.
let indexHtmlCache: string | null = null
async function getIndexHtml(): Promise<string> {
  if (indexHtmlCache) return indexHtmlCache
  const html = await readFile(path.join(DIST_DIR, 'index.html'), 'utf8')
  const meta = instanceGenerationMeta(getAuthRuntime()?.instanceGeneration ?? '')
  indexHtmlCache = meta ? html.replace('<head>', `<head><meta name="${meta.name}" content="${meta.content}">`) : html
  return indexHtmlCache
}

// /assets/* and other static files come straight off disk. Everything
// else that isn't /api/* falls through to index.html so vue-router's
// HTML5 history mode (createWebHistory) keeps working after a refresh.
// PWA metadata and worker scripts must be revalidated; do not pin them in
// browser or proxy caches. Likewise never persist the SPA entry HTML.
app.use('/*', async (c, next) => {
  const pathname = c.req.path
  if (pathname === '/' || pathname === '/index.html') {
    c.header('Cache-Control', 'no-store')
  } else if (pathname === '/sw.js' || pathname === '/manifest.webmanifest') {
    c.header('Cache-Control', 'no-cache')
  }
  await next()
})

app.get('/', async c => c.html(await getIndexHtml()))
app.get('/index.html', async c => c.html(await getIndexHtml()))

app.use(
  '/*',
  serveStatic({
    root: path.relative(process.cwd(), DIST_DIR) || '.',
  }),
)
app.get('*', async (c) => {
  // Already handled by serveStatic above if a real file matched; this
  // catches SPA paths like /vault/inbox/foo that have no on-disk file.
  if (c.req.path.startsWith('/api/')) return c.notFound()
  const html = await getIndexHtml()
  c.header('Cache-Control', 'no-store')
  return c.html(html)
})

// Lifetime ownership is acquired before any startup mutation or listener.
const managedStorage = resolveManagedStorage(process.env)
if (managedStorage) await prepareManagedStorage(managedStorage)
else await assertNotManagedStorage([CONTENT_DIR, getDataDir()])
const workspace = selectMigrationWorkspace(process.env, {
  control: migrationControlPath(process.env),
  ...(managedStorage ? { storeMounts: [managedStorage.vaultMount, managedStorage.dataMount] } : {}),
})
const managedRestore = managedStorage && workspace && process.send ? await (async () => {
  // A durable cutover is not optional. Keep the established recovery
  // behavior instead of downgrading a pending cutover to a capability error.
  if (await cutoverJournalExists(managedStorage.control)) return { target: managedStorage, workDir: workspace.directory }
  try {
    const workDir = await checkOnlineWorkspace(workspace, managedStorage, 'restore')
    return { target: managedStorage, workDir }
  } catch (error) {
    reportWorkspaceUnavailable(error)
    return undefined
  }
})() : undefined
const targetKeyEnv = {
  NUVYN_MASTER_KEY: process.env.NUVYN_MASTER_KEY,
  NUVYN_MASTER_KEY_FILE: process.env.NUVYN_MASTER_KEY_FILE,
}
const restore = managedRestore
  ? await runConfirmedBrowserRestore(managedRestore.workDir, managedRestore.target, targetKeyEnv) : undefined
const resetScope = { vault: CONTENT_DIR, data: getDataDir(), checkout: await realpath(process.cwd()), env: process.env }
const inPlaceReset = process.send ? await recoverResetForLauncher(resetScope, AbortSignal.timeout(15 * 60_000)) : undefined
const writerOwnership = await acquireRuntimeInstanceWriterOwnership(CONTENT_DIR, getDataDir())
let stopLedgerMaintenance: (() => void) | undefined
let stopBoardMaintenance: (() => Promise<void>) | undefined
let unbindInPlaceReset: (() => void) | undefined
try {
  if (!process.send) await refuseIncompleteInPlaceReset(getDataDir())
  const restoreResult = managedRestore && restore === 'recover-journal'
    ? await finalizeBrowserRestoreRecovery(managedRestore.workDir, managedRestore.target)
    : restore === 'recover-journal' ? undefined : restore
  if (restoreResult) console.log(`[nuvyn] migration: browser restore ${restoreResult.outcome}`)
  // Seed the four vault root folders (inbox / literature / archive / diary)
  // before the HTTP server starts accepting requests. Idempotent — existing
  // folders and files are left alone; only missing roots are created.
  // See server/seed.ts for the rationale.
  await prepareStoragePairingForStartup(CONTENT_DIR, getDataDir(), getDatabasePath(), getDb)
  await ensureInitialFolders(CONTENT_DIR)
  console.log(`[nuvyn] content dir: ${CONTENT_DIR}`)

  // Authentication is intentionally initialized as a narrow dependency seam
  // in Phase 2. The global application boundary remains disabled until the
  // later atomic cutover; auth routes can still use this runtime safely.
  initializeAuthRuntime({
    db: getDb(),
    config: loadAuthConfig({ ...process.env, NUVYN_PUBLIC_ORIGIN: AUTH_ORIGIN }),
    env: inPlaceReset?.outcome === 'reset' ? { ...process.env, NUVYN_SETUP_TOKEN: inPlaceReset.token } : process.env,
  })

  // Reconcile operations interrupted by a previous crash (kill -9, power
  // loss, container stop) BEFORE the server accepts a single request.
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

  // Reconcile the generic History metadata journal after filesystem crash
  // recovery and before the server accepts requests. An unresolved
  // cross-store state fails startup closed instead of being guessed by a
  // later History request.
  await reconcileHistoryMetadata(getDb(), CONTENT_DIR)
  await reconcileLegacyBundleOwnership(getDb(), CONTENT_DIR)
  // Only scan live vault metadata after crash recovery has restored every
  // formal path. Otherwise an interrupted takeover can be misclassified
  // as an orphan during this very startup.
  const metadataReport = await migrateVaultMetadata(getDb(), CONTENT_DIR)
  console.log(`[nuvyn] metadata migration: ${JSON.stringify(metadataReport)}`)
  const tagIdentityHealth = await initializeTagIdentityAndHealth(getDb(), CONTENT_DIR, metadataReport)
  console.log(`[nuvyn] tag identity health: ${JSON.stringify(tagIdentityHealth)}`)
  const tagUndoFoundationHealth = initializeTagUndoFoundationHealth(getDb())
  console.log(`[nuvyn] tag Undo foundation health: ${JSON.stringify(tagUndoFoundationHealth)}`)
  await recoverOnlineWorkspace(workspace, { vault: CONTENT_DIR, data: getDataDir() })
  startOnlineExportServing(workspace)
  stopLedgerMaintenance = startLedgerRecycleBinMaintenance(getDb())
  stopBoardMaintenance = startBoardRecycleBinMaintenance(getDb())

  const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
    console.log(`[nuvyn] listening on http://${info.address}:${info.port}`)
  })
  let draining: Promise<void> | undefined
  const drain = () => draining ??= (async () => {
    stopLedgerMaintenance?.()
    await Promise.all([stopBrowserRestore(), stopOnlineExportServing(), stopBoardMaintenance?.()])
  })()
  let restart = false
  let closing: Promise<void> | undefined
  const closeServer = () => closing ??= (async () => {
    await drain()
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      // After the confirmation is flushed and all writers are drained,
      // stale clients polling the stopped instance cannot keep it alive.
      if (restart && 'closeAllConnections' in server) server.closeAllConnections()
    })
    closeDb()
  })()
  const removeSignalHandlers = installVaultWriterShutdownHandlers(writerOwnership, closeServer)
  const restartForMaintenance = () => {
    if (restart) return
    restart = true
    void closeServer().then(async () => {
      if (!await writerOwnership.release()) throw new Error('writer-release-failed')
      process.exit(BROWSER_RESTORE_RESTART_EXIT)
    }).catch(() => {
      console.error('[nuvyn] could not shut down cleanly for instance maintenance')
      process.exit(1)
    })
  }
  if (managedRestore) startBrowserRestore({ ...managedRestore, targetKeyEnv, restart: restartForMaintenance }, restoreResult)
  else if (!managedStorage && process.send) startBrowserRestore({ local: true, target: resetScope, restart: restartForMaintenance },
    inPlaceReset?.outcome === 'restored' ? inPlaceReset : undefined)
  if (process.send) unbindInPlaceReset = bindInPlaceReset({
    ...resetScope, result: inPlaceReset?.outcome === 'reset' ? inPlaceReset.id : undefined,
    async availability() {
      requireMigration(!browserRestoreInProgress(), 'migration-job-busy')
      requireMigration(await realpath(CONTENT_DIR) === CONTENT_DIR && await realpath(getDataDir()) === getDataDir(),
        'reset-storage-unsafe-path')
    },
    async restart() { restartForMaintenance() },
  })
  server.once('close', () => {
    unbindInPlaceReset?.()
    removeSignalHandlers()
    if (restart) return
    void drain().then(() => { closeDb(); return writerOwnership.release() }).catch(() => {
      console.error('[nuvyn] instance writers did not drain; retained writer ownership')
    })
  })
} catch (error) {
  unbindInPlaceReset?.()
  stopLedgerMaintenance?.()
  await Promise.all([stopBrowserRestore(), stopOnlineExportServing(), stopBoardMaintenance?.()])
  closeDb()
  await writerOwnership.release()
  throw error
}
