// Process-local bridge shared by the Vite CLI child and the bundled Vite
// config. Only the parent IPC channel can request a stop; no HTTP entry point.
type Close = () => Promise<void>
type Lifecycle = { bind(close: Close): () => void }
type ChildProcess = NodeJS.Process & { [key: symbol]: Lifecycle | undefined }

const bridge = Symbol.for('nuvyn.dev-supervisor.lifecycle.v1')
export const DEV_STOP = 'nuvyn:dev:stop'

export function installDevSupervisorChildLifecycle() {
  if (!process.send || !process.connected) throw new Error('Development supervisor IPC is required')
  const child = process as ChildProcess
  let closeCurrent: Close | undefined
  let stopping = false
  let closing = false

  function drain() {
    const close = closeCurrent
    if (!close || closing || !stopping) return
    closing = true
    // Do not call Vite close inside configureServer. Startup must be allowed to
    // finish binding its cleanup before the event loop dispatches the stop.
    setImmediate(() => {
      void close().then(() => process.exit(0), (error: unknown) => {
        console.error('[nuvyn] Development service shutdown failed:', error instanceof Error ? error.message : 'unknown error')
        process.exit(1)
      })
    })
  }
  function requestStop() {
    stopping = true
    drain()
  }

  child[bridge] = {
    bind(close) {
      closeCurrent = close
      drain()
      return () => { if (closeCurrent === close) closeCurrent = undefined }
    },
  }
  process.on('message', message => { if (message === DEV_STOP) requestStop() })
  process.once('disconnect', requestStop)
  // A terminal Ctrl+C can reach both child and supervisor. Never rely on it
  // reaching the child on Windows; the IPC request follows the same path.
  process.on('SIGINT', requestStop)
  // CLI help/version must still exit when they never create a server.
  process.channel?.unref()
}

export function bindDevSupervisorShutdown(close: Close): (() => void) | undefined {
  return (process as ChildProcess)[bridge]?.bind(close)
}
