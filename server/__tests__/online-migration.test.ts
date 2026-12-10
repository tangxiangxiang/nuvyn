import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { extract } from 'tar-stream'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { loadAuthConfig } from '../auth/config.js'
import { authBoundary } from '../auth/middleware.js'
import { hashPassword } from '../auth/password.js'
import { createAuthRuntime, installAuthRuntimeForTesting, resetAuthRuntimeForTesting } from '../auth/runtime.js'
import { createSession } from '../auth/session.js'
import { applyMigrations } from '../db.js'
import { InstanceWriteBarrier, instanceWriteBarrier, instanceWriteBoundary, ONLINE_EXPORT_PATH } from '../migration/barrier.js'
import { authenticateArchive } from '../migration/envelope.js'
import { acquireOnlineWorkspace } from '../migration/onlineWorkspace.js'
import { verifyPackage } from '../migration/package.js'
import { createOnlineExportRoutes } from '../migration/routes.js'

function deferred() {
  let resolve!: () => void
  return { promise: new Promise<void>(done => { resolve = done }), resolve: () => resolve() }
}

const healthySignal = new AbortController().signal

describe('instance write barrier', () => {
  it('drains admitted continuations, including producer work after the route has returned', async () => {
    const barrier = new InstanceWriteBarrier()
    const request = barrier.enterRequest()!
    const canStart = deferred()
    const finishWriter = deferred()
    const copying = deferred()
    const finishCopy = deferred()
    let wrote = false
    const producer = barrier.run(request, () => barrier.track(async () => {
      await canStart.promise
      let nestedRan = false
      await barrier.track(async () => { nestedRan = true })
      expect(nestedRan).toBe(true)
      await finishWriter.promise
      wrote = true
    }))
    request.release() // the response callback or socket lifetime is not the producer's
    const capture = barrier.freeze(healthySignal, async () => {
      expect(wrote).toBe(true)
      copying.resolve()
      await finishCopy.promise
    })
    expect(barrier.enterRequest()).toBeNull()
    expect(await barrier.track(() => { throw new Error('background sweep entered') })).toBeUndefined()
    canStart.resolve()
    finishWriter.resolve()
    await producer
    await copying.promise
    expect(barrier.enterRequest()).toBeNull()
    finishCopy.resolve()
    await capture
    expect(await barrier.track(() => 'resumed')).toBe('resumed')
  })

  it('rejects recursive freezes, duplicate freezes and releases on failures and cancellation', async () => {
    const barrier = new InstanceWriteBarrier()
    await barrier.track(async () => expect(barrier.freeze(healthySignal, async () => {}))
      .rejects.toThrow('instance-maintenance-reentry'))
    const request = barrier.enterRequest()!
    const cancelled = new AbortController()
    const freeze = barrier.freeze(cancelled.signal, async () => { throw new Error('should not snapshot') })
    await expect(barrier.freeze(healthySignal, async () => {})).rejects.toThrow('instance-maintenance-busy')
    cancelled.abort()
    await expect(freeze).rejects.toMatchObject({ name: 'AbortError' })
    request.release()
    await expect(barrier.freeze(healthySignal, async () => { throw new Error('I/O failed') })).rejects.toThrow('I/O failed')
    expect(await barrier.track(() => true)).toBe(true)
  })
})

const origin = 'http://127.0.0.1:5173'
const ownerPassword = 'synthetic-owner-passphrase'
const packagePassword = 'synthetic-export-passphrase'
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  try {
    for (const action of cleanup.splice(0).reverse()) await action()
  } finally { resetAuthRuntimeForTesting() }
})

async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-online-test-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const subs = { vault: path.join(dir, 'vault'), data: path.join(dir, 'data'), work: path.join(dir, 'work') }
  await Promise.all(Object.values(subs).map(x => mkdir(x, { mode: 0o700 })))
  await mkdir(path.join(subs.vault, 'inbox'))
  await writeFile(path.join(subs.vault, 'inbox/online.md'), '# Synthetic live note')
  const db = new Database(path.join(subs.data, 'nuvyn.db'))
  cleanup.push(() => { db.close() })
  db.pragma('foreign_keys = ON')
  db.pragma('journal_mode = WAL')
  db.pragma('wal_autocheckpoint = 0')
  // One fixture transaction; still runs the real migrations and WAL writes.
  db.transaction(() => applyMigrations(db))()
  db.prepare("INSERT INTO users(id,username,username_normalized,password_hash,created_at,updated_at) VALUES(1,'owner','owner',?,1,1)")
    .run(await hashPassword(ownerPassword))
  db.exec('INSERT INTO auth_instance VALUES(1,1,1,1)')
  const runtime = createAuthRuntime({ db, config: loadAuthConfig({ NUVYN_PUBLIC_ORIGIN: origin }), env: {}, logger() {} })
  installAuthRuntimeForTesting(runtime)
  const app = new Hono()
  const online = createOnlineExportRoutes({ source: () => ({ ...subs, masterKeyEnv: {} }), workDir: () => subs.work, db: () => db })
  cleanup.push(() => online.stop())
  app.use('/api/*', instanceWriteBoundary)
  app.use('/api/*', authBoundary)
  app.route('/', online.routes)
  app.get('/api/health', c => c.json({ ok: true }))
  app.get('/api/test-side-effect', c => {
    db.prepare("INSERT INTO settings VALUES('get-mutated', 'yes')").run()
    return c.json({ ok: true })
  })
  const write = createSession(db, 1, { now: Date.now() })
  const other = createSession(db, 1, { now: Date.now() })
  const cookie = (session: typeof write) => runtime.config.cookie.name + '=' + session.rawToken
  const api = (method: string, options: { signal?: AbortSignal; origin?: string | null; session?: typeof write | null; data?: Record<string, unknown> } = {}) => {
    const headers = new Headers()
    if (options.origin !== null) headers.set('Origin', options.origin ?? origin)
    if (options.session !== null) headers.set('Cookie', cookie(options.session ?? write))
    let body: string | undefined
    if (method === 'POST') {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(options.data ?? { ownerPassword, packagePassword, externalWritersPaused: true })
      headers.set('Content-Length', String(Buffer.byteLength(body)))
    }
    return app.request(origin + ONLINE_EXPORT_PATH, { method, headers, body, signal: options.signal })
  }
  return { ...subs, app, api, db, write, other, cookie, stop: online.stop }
}

describe('online migration API', () => {
  it('requires the current owner session, exact Origin, independent secret and re-authentication', async () => {
    const f = await fixture()
    expect((await f.api('POST', { session: null })).status).toBe(401)
    expect((await f.api('POST', { origin: 'https://different.invalid' })).status).toBe(403)
    expect((await f.api('POST', { origin: null })).status).toBe(403)
    expect((await f.api('POST', { data: { ownerPassword, packagePassword: ownerPassword, externalWritersPaused: true } })).status).toBe(400)
    expect((await f.api('POST', { data: { ownerPassword, packagePassword, externalWritersPaused: false } })).status).toBe(400)
    expect((await f.api('POST', { data: { ownerPassword: 'wrong-fixture-password', packagePassword, externalWritersPaused: true } })).status).toBe(401)
    expect((await f.api('POST', { data: { ownerPassword, packagePassword: 'x'.repeat(9000) } })).status).toBe(413)
    expect(await (await f.api('GET')).json()).toEqual({ enabled: true, stage: 'idle' })
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('captures committed WAL via the live connection, reopens writes before download, and revokes only the copied sessions', async () => {
    const f = await fixture()
    f.db.prepare("INSERT INTO settings VALUES('wal-only', 'ready')").run()
    const sourceBefore = createHash('sha256').update(await readFile(path.join(f.data, 'nuvyn.db'))).digest('hex')
    expect((await lstat(path.join(f.data, 'nuvyn.db-wal'))).size).toBeGreaterThan(32)

    const response = await f.api('POST')
    expect(response.status, await (response.status === 200 ? Promise.resolve('ok') : response.clone().text())).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-disposition')).toContain('attachment;')
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes.length).toBe(Number(response.headers.get('content-length')))
    expect(bytes.includes(Buffer.from('Synthetic live note'))).toBe(false)
    expect(f.db.open).toBe(true)
    expect(f.db.prepare('SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL').pluck().get()).toBe(2)
    expect(createHash('sha256').update(await readFile(path.join(f.data, 'nuvyn.db'))).digest('hex')).toBe(sourceBefore)
    expect((await f.app.request(origin + '/api/test-side-effect', { headers: { Cookie: f.cookie(f.write) } })).status).toBe(200)

    const output = path.join(f.work, 'result.nuvyn')
    await writeFile(output, bytes)
    const manifest = await verifyPackage(output, f.work, Buffer.from(packagePassword), healthySignal)
    expect(manifest.entries.some(e => e.name === 'vault/inbox/online.md')).toBe(true)
    expect(manifest.entries.some(e => e.name.endsWith('-wal'))).toBe(false)
    const tar = path.join(f.work, 'test-only.tar')
    await authenticateArchive(output, tar, Buffer.from(packagePassword), healthySignal)
    const extracted = path.join(f.work, 'extracted.db')
    const archive = extract()
    archive.on('entry', (header, stream, next) => {
      if (header.name === 'data/nuvyn.db') void pipeline(stream, createWriteStream(extracted)).then(() => next(), next)
      else { stream.once('end', next); stream.resume() }
    })
    await pipeline(createReadStream(tar), archive)
    const copy = new Database(extracted, { readonly: true, fileMustExist: true })
    try {
      expect(copy.prepare("SELECT value FROM settings WHERE key='wal-only'").pluck().get()).toBe('ready')
      expect(copy.prepare("SELECT 1 FROM settings WHERE key='get-mutated'").get()).toBeUndefined()
      expect(copy.prepare('SELECT count(*) FROM auth_sessions WHERE revoked_at IS NOT NULL').pluck().get()).toBe(2)
    } finally { copy.close() }
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects write-producing GETs during draining, restricts cancellation to the creating session, and reopens writes', async () => {
    const f = await fixture()
    const admitted = instanceWriteBarrier.enterRequest()!
    cleanup.push(admitted.release)
    const exportRequest = f.api('POST')
    // Avoid sleeps: probe the real admission boundary while the deliberate
    // writer lease prevents the export from completing.
    let settled = false
    void exportRequest.then(() => { settled = true }, () => { settled = true })
    for (;;) {
      if (settled) throw new Error('export did not wait for the writer')
      const probe = instanceWriteBarrier.enterRequest()
      if (!probe) break
      probe.release()
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    expect((await f.app.request(origin + '/api/health')).status).toBe(200)
    const blocked = await f.app.request(origin + '/api/test-side-effect', { headers: { Cookie: f.cookie(f.write) } })
    expect(blocked.status).toBe(503)
    expect((await blocked.json()).code).toBe('instance-maintenance-busy')
    expect(f.db.prepare("SELECT 1 FROM settings WHERE key='get-mutated'").get()).toBeUndefined()
    expect((await f.api('POST', { session: f.other })).status).toBe(409)
    expect(await (await f.api('GET', { session: f.other })).json()).toEqual({ enabled: true, stage: 'idle' })
    expect((await f.api('DELETE', { session: f.other })).status).toBe(404)
    expect((await f.api('DELETE', { origin: null })).status).toBe(403)
    expect((await f.api('DELETE')).status).toBe(202)
    expect((await exportRequest).status).toBe(409)
    admitted.release()
    expect((await f.app.request(origin + '/api/test-side-effect', { headers: { Cookie: f.cookie(f.write) } })).status).toBe(200)
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['disconnect', 'revocation'] as const)('stops an in-progress download after %s', async action => {
    const f = await fixture()
    await writeFile(path.join(f.vault, 'inbox/large.md'), Buffer.alloc(3 * 1024 * 1024, 75))
    const connection = new AbortController()
    const response = await f.api('POST', { signal: connection.signal })
    expect(response.status).toBe(200)
    const body = response.body!.getReader()
    expect((await body.read()).done).toBe(false)
    if (action === 'disconnect') connection.abort()
    else f.db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE id=?').run(Date.now(), f.write.session.id)
    await expect((async () => { while (!(await body.read()).done) { /* drain encrypted chunks */ } })())
      .rejects.toThrow(/migration-download/)
    // Wait on the actual shutdown/cleanup boundary instead of relying on a delay.
    await f.stop()
    await expect(lstat(path.join(f.work, 'nuvyn-online-export-v1/active-job'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('clears only its reserved private slot during recovery', async () => {
    const f = await fixture()
    const unrelated = path.join(f.work, 'unrelated.txt')
    await writeFile(unrelated, 'keep')
    const orphan = await acquireOnlineWorkspace(f.work, f)
    await mkdir(orphan.job, { mode: 0o700 })
    await writeFile(path.join(orphan.job, 'partial'), 'mock crash')
    await orphan.release()
    const recovered = await acquireOnlineWorkspace(f.work, f)
    try { await recovered.clean() } finally { await recovered.release() }
    expect(await readFile(unrelated, 'utf8')).toBe('keep')
    await expect(lstat(orphan.job)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
