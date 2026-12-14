import { fork } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import dotenv from 'dotenv'
import { adoptDevelopmentStorage, applyDevelopmentAdoptionEnvironment, readDevelopmentAdoption, verifyInitialDevelopmentAdoption } from '../server/migration/devAdoption.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DEV_RESET_COMMITTED, DEV_RESET_INTENT, DEV_RESET_REJECTED, DEV_STOP, DEV_STOPPED, DEV_TEST_RESET, DEV_RESET_TEST_BARRIER,
  installDevSupervisorChildLifecycle,
} from '../server/devSupervisorLifecycle.js'
import { MigrationError } from '../server/migration/errors.js'
import { acquireVaultWriterOwnership } from '../server/vaultWriterOwnership.js'

const childMarker = '--nuvyn-supervised-vite-child'
const args = process.argv.slice(2)
const entry = fileURLToPath(import.meta.url)

async function supervise() {
  let stopping = false
  const cancellation = new AbortController()
  let stopCurrent: (() => void) | undefined
  let forward: ((message: unknown) => void) | undefined
  const stop = () => {
    stopping = true
    cancellation.abort(new Error('Development supervisor stopped'))
    stopCurrent?.()
  }
  const onMessage = (message: unknown) => {
    if (message === DEV_STOP) stop()
    else forward?.(message)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  process.on('message', onMessage)
  if (process.send) process.once('disconnect', stop)
  let controlLease: Awaited<ReturnType<typeof acquireVaultWriterOwnership>> | undefined

  try {
    const project = await realpath(path.resolve(path.dirname(entry), '..'))
    const checkout = await realpath(process.cwd())
    const stored = await readDevelopmentAdoption(checkout)
    const adoptionFlag = '--adopt-development-storage'
    const adopt = args.includes(adoptionFlag)
    if (adopt && (stored || args[0] !== adoptionFlag)) throw new MigrationError('dev-adoption-already-active')
    let launchEnv = process.env
    if (stored || adopt) {
      launchEnv = { ...process.env }
      dotenv.config({ path: path.join(checkout, '.env'), processEnv: launchEnv, override: true, quiet: true })
    }
    if (adopt) {
      args.shift()
      const adoptionTestPoint = launchEnv.NUVYN_DEV_ADOPTION_TEST_AT
      const test = adoptionTestPoint && process.connected
        && /^nuvyn-supervisor-smoke-[A-Za-z0-9]+$/.test(path.basename(path.dirname(checkout)))
        && path.basename(checkout) === 'checkout'
      if (adoptionTestPoint && !test) throw new MigrationError('dev-reset-test-fixture-required')
      await adoptDevelopmentStorage(checkout, launchEnv,
        AbortSignal.any([cancellation.signal, AbortSignal.timeout(15 * 60_000)]), undefined,
        test ? async point => {
          if (point === adoptionTestPoint) {
            process.send?.({ kind: DEV_RESET_TEST_BARRIER, point })
            await delay(45_000, undefined, { signal: cancellation.signal })
            throw new Error('Development adoption fault controller timed out')
          }
        } : undefined)
    }
    const adopted = stored ?? (adopt ? await readDevelopmentAdoption(checkout) : undefined)
    if (adopt && !adopted) throw new MigrationError('dev-adoption-record-invalid')
    if (adopted) launchEnv = applyDevelopmentAdoptionEnvironment(launchEnv, adopted)
    const reset = launchEnv.NUVYN_DEV_RESET_ROOT?.trim() ? await import('../server/migration/devReset.js') : undefined
    const env = reset ? await reset.initializeDevelopmentProfileEnvironment(launchEnv, project, async control => {
      controlLease = await acquireVaultWriterOwnership(control)
    }) : launchEnv
    const profile = await reset?.resolveDevelopmentResetProfile(env, project)
    if (profile && reset) {
      controlLease ??= await acquireVaultWriterOwnership(profile.control)
      await reset.initializeDevelopmentResetBrowserKey(profile, controlLease)
    }
    if (args.length === 1 && args[0] === '--dev-reset-setup-recovery') {
      if (!profile || !controlLease || !reset) throw new Error('An authorized profile is required')
      const privateFile = await reset.writeDevelopmentSetupRecovery(profile, controlLease)
      console.log('[nuvyn] Local Setup credential saved to this private file:', privateFile)
      return
    }
    const interrupt = async (point: string) => {
      if (profile && process.connected && process.env.NUVYN_DEV_RESET_TEST_IPC === '1'
        && process.env.NUVYN_DEV_RESET_TEST_AT === point) {
        process.send?.({ kind: DEV_RESET_TEST_BARRIER, point })
        // Give the isolated harness a deterministic kill boundary.
        await delay(45_000, undefined, { signal: cancellation.signal })
        throw new Error('Development reset fault-injection controller timed out')
      }
    }
    let active = profile && controlLease && reset
      ? await reset.recoverDevelopmentProfile(profile, controlLease, interrupt)
      : { setupToken: env.NUVYN_SETUP_TOKEN, result: undefined }

    while (!stopping) {
      if (adopted && active.result?.outcome !== 'reset') await verifyInitialDevelopmentAdoption(checkout, adopted)
      const childEnv: NodeJS.ProcessEnv = { ...env }
      delete childEnv.NUVYN_DEV_RESET_RESULT
      delete childEnv.NUVYN_DEV_ADOPTED_ROOT
      if (adopted) childEnv.NUVYN_DEV_ADOPTED_ROOT = adopted
      if (profile && controlLease) {
        delete childEnv.NUVYN_MIGRATION_RESTORE_CONTROL_DIR
        if (process.platform === 'win32') {
          childEnv.VAULT_DIR = profile.roots.vault
          childEnv.NUVYN_E2E_DB_PATH = path.join(profile.roots.data, 'nuvyn.db')
        }
        childEnv.NUVYN_DEV_SUPERVISOR_NONCE = controlLease.record.nonce
        childEnv.NUVYN_DEV_SUPERVISOR_PROJECT = profile.project
        if (active.result) childEnv.NUVYN_DEV_RESET_RESULT = JSON.stringify(active.result)
        if (active.setupToken !== undefined) childEnv.NUVYN_SETUP_TOKEN = active.setupToken
        else delete childEnv.NUVYN_SETUP_TOKEN
      }
      const child = fork(entry, [childMarker, ...args], {
        execArgv: process.execArgv, stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: childEnv,
      })
      let stoppingChild = false
      let stopFailed = false
      let closedGracefully = false
      let stopTimer: NodeJS.Timeout | undefined
      let requested = false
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
      // Only the opt-in isolated integration path can forward this IPC
      // request. No unauthenticated web route or arbitrary target path.
      forward = message => {
        if (!profile || process.env.NUVYN_DEV_RESET_TEST_IPC !== '1' || !child.connected || stoppingChild
          || !message || typeof message !== 'object' || (message as { kind?: string }).kind !== DEV_TEST_RESET) return
        if (requested) {
          process.send?.({ kind: DEV_RESET_REJECTED, code: 'dev-reset-in-progress' })
          return
        }
        const value = message as { sessionToken?: unknown; password?: unknown; confirmation?: unknown; externalWritersPaused?: unknown }
        if (typeof value.sessionToken !== 'string' || value.sessionToken.length > 128
          || typeof value.password !== 'string' || value.password.length > 1024
          || value.confirmation !== 'RESET' || value.externalWritersPaused !== true) {
          process.send?.({ kind: DEV_RESET_REJECTED, code: 'dev-reset-unavailable' })
          return
        }
        requested = true
        child.send({ kind: DEV_TEST_RESET, sessionToken: value.sessionToken, password: value.password,
          confirmation: value.confirmation, externalWritersPaused: true }, error => {
          if (!error) return
          requested = false
          if (process.connected) process.send?.({ kind: DEV_RESET_REJECTED, code: 'dev-reset-unavailable' })
        })
      }
      child.on('message', message => {
        if (message === DEV_STOPPED) closedGracefully = true
        if (!profile || !message || typeof message !== 'object') return
        const data = message as { kind?: string; id?: unknown; code?: unknown }
        if (data.kind === DEV_RESET_REJECTED) {
          requested = false
          if (process.connected) process.send?.({ kind: DEV_RESET_REJECTED, code: data.code })
        }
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
      forward = undefined
      if (!intent || stopping || !profile || !controlLease || !reset || stopFailed || closed.code !== 0 || !closedGracefully) {
        process.exitCode = stopFailed || intent && !stopping ? 1 : closed.code ?? (closed.signal === 'SIGINT' ? 130 : 1)
        return
      }
      // Keep the independent parent lease attached while no Vite process
      // exists. A clean exit and the persisted Owner intent are both required.
      await interrupt('stopped')
      try {
        await reset.applyDevelopmentReset(profile, controlLease, controlLease.record.nonce, intent,
          AbortSignal.any([cancellation.signal, AbortSignal.timeout(15 * 60_000)]), interrupt)
      } catch (error) {
        const code = error instanceof MigrationError ? error.code : 'development-reset-failed'
        console.error('[nuvyn] Development reset did not finish:', code)
      }
      // Reopen the service only if startup recovery proves the active pair.
      active = await reset.recoverDevelopmentProfile(profile, controlLease)
      if (process.connected && active.result?.outcome === 'reset') {
        process.send?.({ kind: DEV_RESET_COMMITTED, id: intent })
      }
    }
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    process.off('message', onMessage)
    process.off('disconnect', stop)
    try {
      if (controlLease && !await controlLease.release()) throw new Error('Development supervisor control lease could not be released')
    } finally { if (process.connected) process.disconnect?.() }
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
