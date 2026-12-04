// Synthetic localhost transport measurements against the real production API.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export async function benchmarkBundleHttp(temporary: string, folderZip: Uint8Array<ArrayBuffer>, singleZip: Uint8Array<ArrayBuffer>) {
  // Only the isolated synthetic Vault/DB is opened by this server.
  const port = process.env.NUVYN_BENCH_PORT ?? '4397'
  const origin = 'http://127.0.0.1:' + port
  const token = 'synthetic-bundle-benchmark-bootstrap-only'
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/prod.ts'], {
    env: { ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: port, NUVYN_PUBLIC_ORIGIN: origin,
      NUVYN_SETUP_TOKEN: token, VAULT_DIR: path.join(temporary, 'http-vault'),
      NUVYN_E2E_DB_PATH: path.join(temporary, 'http-db/nuvyn.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  let log = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log = (log + data).slice(-20_000) })
  let cookie = ''
  async function api(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set('Origin', origin)
    if (cookie) headers.set('Cookie', cookie)
    return fetch(origin + url, { ...init, headers, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(60_000) })
  }
  async function timed<T>(fn: () => Promise<T>) {
    const start = performance.now()
    const result = await fn()
    return { result, ms: Math.round(performance.now() - start) }
  }
  async function verified(zip: Uint8Array<ArrayBuffer>) {
    const r = await api('/api/note-bundle-export/validate', { method: 'POST',
      body: new Blob([zip], { type: 'application/zip' }) })
    if (r.status !== 204) throw Error('Portable validation failed: ' + r.status + ' ' + await r.text())
  }
  async function upload(route: 'preview' | 'apply', previewToken?: string) {
    const form = new FormData()
    form.set('manifest', JSON.stringify({ folder: 'inbox', strategy: 'keep-both', names: ['bench.zip'], token: previewToken }))
    form.set('file', new Blob([folderZip], { type: 'application/zip' }), 'bench.zip')
    const r = await api('/api/note-import/bundle-' + route, { method: 'POST', body: form })
    if (!r.ok) throw Error('HTTP ' + route + ' failed: ' + r.status + ' ' + await r.text())
    return r.json() as Promise<{ token?: string; projectFolder?: string }>
  }
  try {
    let ready = false
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null || child.signalCode !== null) throw Error(log)
      if (await api('/api/health', { signal: AbortSignal.timeout(300) }).then(r => r.ok, () => false)) {
        // A pre-existing listener is never accepted as this synthetic process.
        if (log.includes('http://127.0.0.1:' + port)) { ready = true; break }
      }
      await delay(100)
    }
    if (!ready) throw Error('Synthetic production server did not start: ' + log)
    const setup = await api('/api/auth/setup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bench-owner', password: 'synthetic-bench-only-password', bootstrapToken: token }),
    })
    if (setup.status !== 201) throw Error('Synthetic setup failed: ' + setup.status)
    cookie = setup.headers.getSetCookie()[0]?.split(';')[0] ?? ''
    if (!cookie.startsWith('nuvyn_session=')) throw Error('Synthetic session missing')
    const single = await timed(() => verified(singleZip))
    const folder = await timed(() => verified(folderZip))
    const preview = await timed(() => upload('preview'))
    if (!preview.result.token) throw Error('Synthetic preview token missing')
    const apply = await timed(() => upload('apply', preview.result.token))
    if (!apply.result.projectFolder) throw Error('Synthetic project missing')
    const status = await readFile('/proc/' + child.pid + '/status', 'utf8').catch(() => '')
    const peak = /VmHWM:\s+(\d+) kB/u.exec(status)
    return { singleValidateMs: single.ms, folderValidateMs: folder.ms, previewMs: preview.ms, applyMs: apply.ms,
      serverPeakRssMiB: peak ? Number((Number(peak[1]) / 1024).toFixed(1)) : null }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await exited
  }
}
