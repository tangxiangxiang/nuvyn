import 'dotenv/config'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BROWSER_RESTORE_RESTART_EXIT } from './migration/restartProtocol.js'
import { resolveManagedStorage } from './storageLayout.js'

if (!resolveManagedStorage(process.env)) {
  await import('./prod.js')
} else {
  // Managed targets restart only when the running app has drained and
  // released its write leases. No Docker socket or restart-policy timing.
  let stopping: NodeJS.Signals | undefined
  let child = start()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      stopping ??= signal
      child.kill(signal)
    })
  }
  function start() {
    const running = fork(fileURLToPath(new URL('./prod.ts', import.meta.url)), [], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] })
    running.once('error', () => process.exit(1))
    running.once('exit', (code, signal) => {
      if (!stopping && !signal && code === BROWSER_RESTORE_RESTART_EXIT) child = start()
      else process.exit(code === BROWSER_RESTORE_RESTART_EXIT ? 0 : code ?? 1)
    })
    return running
  }
}
