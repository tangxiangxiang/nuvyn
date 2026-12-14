// Process-local bridge shared by the CLI child and the bundled Vite config.
// IPC carries control, not filesystem or SQL commands.
type Close = () => Promise<void>
export type DevResetCredentials = { sessionToken: string; password: string; confirmation: 'RESET'; externalWritersPaused: true }
type Prepare = (credentials: DevResetCredentials) => Promise<string>
type Lifecycle = { readonly env: NodeJS.ProcessEnv; bind(close: Close, prepare?: Prepare): () => void; request(credentials: DevResetCredentials): Promise<string>; signal(id: string): Promise<void> }
type ChildProcess = NodeJS.Process & { [key: symbol]: Lifecycle | undefined }

const bridge = Symbol.for('nuvyn.dev-supervisor.lifecycle.v1')
export const DEV_STOP = 'nuvyn:dev:stop'
export const DEV_STOPPED = 'nuvyn:dev:stopped'
export const DEV_TEST_RESET = 'nuvyn:dev:test-reset'
export const DEV_RESET_INTENT = 'nuvyn:dev:reset-intent'
export const DEV_RESET_REJECTED = 'nuvyn:dev:reset-rejected'
export const DEV_RESET_COMMITTED = 'nuvyn:dev:reset-committed'
export const DEV_RESET_TEST_BARRIER = 'nuvyn:dev:reset-test-barrier'

export function installDevSupervisorChildLifecycle() {
  if (!process.send || !process.connected) throw new Error('Development supervisor IPC is required')
  const child = process as ChildProcess
  const env = { ...process.env }
  let active: { close: Close; prepare?: Prepare } | undefined
  let stopping = false
  let closing = false
  let preparing = false

  function drain() {
    const service = active
    if (!service || closing || preparing || !stopping) return
    closing = true
    setImmediate(() => {
      void service.close().then(() => {
        if (process.connected) process.send?.(DEV_STOPPED, error => process.exit(error ? 1 : 0))
        else process.exit(0)
      }, (error: unknown) => {
        console.error('[nuvyn] Development service shutdown failed:', error instanceof Error ? error.message : 'unknown error')
        process.exit(1)
      })
    })
  }
  function requestStop() {
    stopping = true
    drain()
  }

  async function request(credentials: DevResetCredentials) {
    if (stopping || preparing || !active?.prepare) {
      throw Object.assign(new Error('Development reset is not available'), { code: 'dev-reset-unavailable' })
    }
    preparing = true
    try {
      const id = await active.prepare(credentials)
      await signal(id)
      return id
    } finally { preparing = false; drain() }
  }

  async function signal(id: string) {
    if (stopping || !process.connected) {
      throw Object.assign(new Error('Development supervisor is stopping'), { code: 'dev-reset-unavailable' })
    }
    await new Promise<void>((resolve, reject) => {
      process.send!({ kind: DEV_RESET_INTENT, id }, error => error ? reject(error) : resolve())
    })
  }

  child[bridge] = {
    env,
    request,
    signal,
    bind(close, prepare) {
      const service = { close, prepare }
      active = service
      drain()
      return () => { if (active === service) active = undefined }
    },
  }
  process.on('message', message => {
    if (message === DEV_STOP) return requestStop()
    if (env.NUVYN_DEV_RESET_TEST_IPC !== '1' || !message || typeof message !== 'object') return
    const input = message as Partial<DevResetCredentials> & { kind?: string }
    if (input.kind !== DEV_TEST_RESET) return
    if (typeof input.sessionToken !== 'string' || input.sessionToken.length > 128
      || typeof input.password !== 'string' || input.password.length > 1024
      || input.confirmation !== 'RESET' || input.externalWritersPaused !== true) {
      process.send?.({ kind: DEV_RESET_REJECTED, code: 'dev-reset-unavailable' })
      return
    }
    void request({ sessionToken: input.sessionToken, password: input.password, confirmation: input.confirmation, externalWritersPaused: true }).catch((error: unknown) => {
      const value = (error as { code?: unknown })?.code
      const code = typeof value === 'string' && /^[a-z0-9-]{1,70}$/.test(value) ? value : 'dev-reset-preparation-failed'
      if (process.connected) process.send?.({ kind: DEV_RESET_REJECTED, code })
    })
  })
  process.once('disconnect', requestStop)
  // A terminal Ctrl+C can reach both child and supervisor. Never rely on it
  // reaching the child on Windows; the IPC request follows the same path.
  process.on('SIGINT', requestStop)
  // CLI help/version must still exit when they never create a server.
  process.channel?.unref()
}

export function devSupervisorEnvironment(): NodeJS.ProcessEnv | undefined {
  return (process as ChildProcess)[bridge]?.env
}

export function bindDevSupervisorShutdown(close: Close, prepare?: Prepare): (() => void) | undefined {
  return (process as ChildProcess)[bridge]?.bind(close, prepare)
}

/** Internal A3 seam; no HTTP route is installed by A2. */
export async function requestDevSupervisorReset(credentials: DevResetCredentials): Promise<string> {
  const service = (process as ChildProcess)[bridge]
  if (!service) throw Object.assign(new Error('Development supervisor IPC is required'), { code: 'dev-reset-unavailable' })
  return service.request(credentials)
}

/** Production HTTP must publish and verify the armed browser intent first. */
export async function signalArmedDevelopmentReset(id: string): Promise<void> {
  const service = (process as ChildProcess)[bridge]
  if (!service) throw Object.assign(new Error('Development supervisor IPC is required'), { code: 'dev-reset-unavailable' })
  await service.signal(id)
}
