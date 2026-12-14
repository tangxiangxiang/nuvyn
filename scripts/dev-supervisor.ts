import { fork } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DEV_STOP, installDevSupervisorChildLifecycle } from '../server/devSupervisorLifecycle.js'

const childMarker = '--nuvyn-supervised-vite-child'
const args = process.argv.slice(2)

if (process.send && args[0] === childMarker) {
  installDevSupervisorChildLifecycle()
  const vite = path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js')
  // Use Vite's actual CLI rather than mirroring its argument parser.
  process.argv = [process.execPath, vite, ...args.slice(1)]
  await import(pathToFileURL(vite).href)
} else {
  const child = fork(fileURLToPath(import.meta.url), [childMarker, ...args], {
    execArgv: process.execArgv, stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  })
  let stopping = false
  let stopTimer: NodeJS.Timeout | undefined
  let stopFailed = false

  const requestStop = () => {
    if (stopping || child.exitCode !== null || child.signalCode !== null) return
    stopping = true
    stopTimer = setTimeout(() => {
      // This is a failed shutdown, never evidence that storage can be moved.
      stopFailed = true
      console.error('[nuvyn] Development service did not shut down cleanly; terminating the Vite child.')
      child.kill('SIGKILL')
    }, 45_000)
    if (child.connected) child.send(DEV_STOP, error => {
      if (error && child.exitCode === null) console.error('[nuvyn] Development shutdown IPC failed:', error.message)
    })
  }
  process.on('SIGINT', requestStop)
  process.on('SIGTERM', requestStop)
  // Allows a supervising terminal or the isolated integration runner to stop
  // this process without emulating POSIX signals on Windows.
  const onMessage = (message: unknown) => { if (message === DEV_STOP) requestStop() }
  process.on('message', onMessage)
  if (process.send) process.once('disconnect', requestStop)
  child.once('error', error => {
    stopFailed = true
    console.error('[nuvyn] Could not start the Vite child:', error.message)
  })
  child.once('close', (code, signal) => {
    clearTimeout(stopTimer)
    process.off('SIGINT', requestStop)
    process.off('SIGTERM', requestStop)
    process.off('message', onMessage)
    process.off('disconnect', requestStop)
    process.exitCode = stopFailed ? 1 : code ?? (signal === 'SIGINT' ? 130 : 1)
    if (process.connected) process.disconnect?.()
  })
}
