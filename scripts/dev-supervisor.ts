import { fork } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import dotenv from 'dotenv'
import { developmentResetRuntimeScope, recoverResetForLauncher } from '../server/instanceReset/runtime.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DEV_RESET_COMMITTED, DEV_RESET_INTENT, DEV_STOP, DEV_STOPPED, DEV_RESET_TEST_BARRIER,
  installDevSupervisorChildLifecycle,
} from '../server/devSupervisorLifecycle.js'
import { MigrationError } from '../server/migration/errors.js'
import { rejectRetiredDevelopmentAdoption } from '../server/migration/retiredDevelopmentAdoption.js'

const childMarker = '--nuvyn-supervised-vite-child'
const args = process.argv.slice(2)
const entry = fileURLToPath(import.meta.url)

async function supervise() {
  let stopping = false
  const cancellation = new AbortController()
  let stopCurrent: (() => void) | undefined
  const stop = () => {
    stopping = true
    cancellation.abort(new Error('Development supervisor stopped'))
    stopCurrent?.()
  }
  const onMessage = (message: unknown) => {
    if (message === DEV_STOP) stop()
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  process.on('message', onMessage)
  if (process.send) process.once('disconnect', stop)
  try {
    const checkout = await realpath(process.cwd())
    await rejectRetiredDevelopmentAdoption(checkout)
    const nativeEnv = { ...process.env }
    dotenv.config({ path: path.join(checkout, '.env'), processEnv: nativeEnv, override: true, quiet: true })
    if (nativeEnv.NUVYN_DEV_RESET_ROOT?.trim()) throw new MigrationError('retired-dev-reset-profile-active')
    const native = developmentResetRuntimeScope(checkout, nativeEnv)
    const fault = process.env.NUVYN_TEST_IN_PLACE_RESET_AT
    const test = !!(fault && process.connected && native
      && /^nuvyn-reset-http-[A-Za-z0-9]+$/.test(path.basename(checkout))
      && native.vault === path.join(checkout, 'vault') && native.data === path.join(checkout, 'data'))
    if (fault && !test) throw new MigrationError('dev-reset-test-fixture-required')
    const interrupt = test ? async (point: string) => {
      if (point !== fault) return
      process.send?.({ kind: DEV_RESET_TEST_BARRIER, point })
      await delay(45_000, undefined, { signal: cancellation.signal })
      throw new Error('Development reset fault controller timed out')
    } : undefined
    const recoverNative = () => native && recoverResetForLauncher(native,
      AbortSignal.any([cancellation.signal, AbortSignal.timeout(15 * 60_000)]), interrupt)
    let originalPathReset = await recoverNative()

    while (!stopping) {
      const childEnv: NodeJS.ProcessEnv = { ...process.env }
      delete childEnv.NUVYN_DEV_ORIGINAL_RESET_ID
      delete childEnv.NUVYN_DEV_RESTORED_ID
      if (originalPathReset?.outcome === 'restored') childEnv.NUVYN_DEV_RESTORED_ID = originalPathReset.id
      else if (originalPathReset) {
        childEnv.NUVYN_DEV_ORIGINAL_RESET_ID = originalPathReset.id
        childEnv.NUVYN_SETUP_TOKEN = originalPathReset.token
      }
      const child = fork(entry, [childMarker, ...args], {
        execArgv: process.execArgv, stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: childEnv,
      })
      let stoppingChild = false
      let stopFailed = false
      let closedGracefully = false
      let stopTimer: NodeJS.Timeout | undefined
      let intent: string | undefined

      const requestStop = () => {
        if (stoppingChild || child.exitCode !== null || child.signalCode !== null) return
        stoppingChild = true
        stopTimer = setTimeout(() => {
          // A timed-out process is not evidence that storage can be moved.
          stopFailed = true
          console.error('[nuvyn] Development service did not shut down cleanly; terminating the Vite child.')
          child.kill('SIGKILL')
        }, 45_000)
        if (child.connected) child.send(DEV_STOP, error => {
          if (error && child.exitCode === null) console.error('[nuvyn] Development shutdown IPC failed:', error.message)
        })
      }
      stopCurrent = requestStop
      child.on('message', message => {
        if (message === DEV_STOPPED) closedGracefully = true
        if (!native || !message || typeof message !== 'object') return
        const data = message as { kind?: string; id?: unknown }
        if (data.kind === DEV_RESET_INTENT && typeof data.id === 'string' && !stopping && !stoppingChild) {
          intent = data.id
          requestStop()
        }
      })
      const closed = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
        child.once('error', error => {
          stopFailed = true
          console.error('[nuvyn] Could not start the Vite child:', error.message)
        })
        child.once('close', (code, signal) => resolve({ code, signal }))
      })
      clearTimeout(stopTimer)
      stopCurrent = undefined
      if (!intent || stopping || stopFailed || closed.code !== 0 || !closedGracefully) {
        process.exitCode = stopFailed || intent && !stopping ? 1 : closed.code ?? (closed.signal === 'SIGINT' ? 130 : 1)
        return
      }
      await interrupt?.('stopped')
      originalPathReset = await recoverNative()
      if (originalPathReset?.id !== intent) throw new MigrationError('reset-intent-invalid')
      if (process.connected) process.send?.({ kind: DEV_RESET_COMMITTED, id: intent })
    }
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    process.off('message', onMessage)
    process.off('disconnect', stop)
    if (process.connected) process.disconnect?.()
  }
}

if (process.send && args[0] === childMarker) {
  installDevSupervisorChildLifecycle()
  const vite = path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js')
  process.argv = [process.execPath, vite, ...args.slice(1)]
  await import(pathToFileURL(vite).href)
} else {
  try { await supervise() }
  catch (error) {
    const code = error instanceof MigrationError ? error.code : 'development-service-failed'
    console.error('[nuvyn] Development supervisor stopped:', code)
    process.exitCode = 1
  }
}
