// Synthetic data only, inside the same isolated Managed Docker service as CI.
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { stageRestorePackage, verifyPackage } from './server/migration/package.ts'

const origin = process.env.NUVYN_TEST_ORIGIN ?? 'http://127.0.0.1:3000'
const route = '/api/migration/reset'
const mode = process.argv[2]
const originalToken = 'synthetic-reset-original-token-for-ci-only'
const rotatedToken = 'synthetic-reset-rotated-token-for-ci-only'
const ownerPassword = 'synthetic-before-reset-password'
const backupPassword = 'synthetic-encrypted-reset-backup'
const original = { username: 'reset-fixture-owner', password: ownerPassword }
const request = (url, init = {}) => fetch(origin + url, {
  ...init, headers: { ...init.headers, Connection: 'close' }, signal: AbortSignal.timeout(90_000),
}).catch(error => { throw new Error(`${init.method ?? 'GET'} ${url} transport failed`, { cause: error }) })
const json = (url, body, headers = {}) => request(url, {
  method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
})
const session = response => response.headers.get('set-cookie')?.split(';')[0]
const fixturePath = 'inbox/reset-fixture'
if (mode === 'seed') {
  const setup = await json('/api/auth/setup', { ...original, bootstrapToken: originalToken })
  assert.equal(setup.status, 201, await setup.clone().text())
  const Cookie = session(setup)
  assert.ok(Cookie)
  const created = await json('/api/posts', { path: fixturePath, title: 'Reset fixture' }, { Cookie })
  assert.ok(created.ok, await created.clone().text())
  process.exit(0)
}
assert.equal(mode, 'reset')
const oldLogin = await json('/api/auth/login', original)
assert.ok(oldLogin.ok)
const oldCookie = session(oldLogin)
assert.ok(oldCookie)
const headers = { Cookie: oldCookie, Origin: origin }
assert.equal((await (await request(route, { headers })).json()).available, true)
assert.equal((await request(route)).status, 401)
assert.equal((await json(route, {}, { Cookie: oldCookie, Origin: 'https://foreign.invalid' })).status, 403)

const downloaded = await json(route, { ownerPassword, packagePassword: backupPassword, externalWritersPaused: true }, headers)
assert.equal(downloaded.status, 200, await downloaded.clone().text())
const id = downloaded.headers.get('X-Nuvyn-Reset-Id')
assert.match(id, /^[a-f0-9-]{36}$/)
const backup = Buffer.from(await downloaded.arrayBuffer())
assert.equal(backup.length, Number(downloaded.headers.get('Content-Length')))
assert.ok(backup.length > 0)
// The validator reserves more than 32 MiB for its manifest. Use the
// dedicated CI migration volume, not the restricted application tmpfs.
const verificationRoot = process.env.NUVYN_TEST_RESET_VERIFY_DIR ?? '/tmp'
const verifyDir = await mkdtemp(path.join(verificationRoot, 'nuvyn-reset-check-'))
const staging = await mkdtemp(path.join(verificationRoot, 'nuvyn-reset-restore-'))
try {
  const filename = path.join(verifyDir, 'backup.nuvyn')
  await writeFile(filename, backup, { mode: 0o600 })
  const key = Buffer.from(backupPassword)
  try {
    const manifest = await verifyPackage(filename, verifyDir, key, AbortSignal.timeout(90_000))
    assert.equal(manifest.version, 3)
    const staged = await stageRestorePackage(filename, staging, key, AbortSignal.timeout(90_000), {})
    assert.equal(staged.result, 'restore-staged')
    assert.match(await readFile(path.join(staged.directory, 'vault', fixturePath + '.md'), 'utf8'), /Reset fixture/)
  } finally { key.fill(0) }
} finally {
  await rm(verifyDir, { recursive: true, force: true })
  await rm(staging, { recursive: true, force: true })
}
function confirm(body = backup, extra = {}) {
  return request(route, { method: 'PUT', body, headers: { ...headers, 'Content-Type': 'application/octet-stream',
    'X-Nuvyn-Reset-Id': id, 'X-Nuvyn-Owner-Password': ownerPassword, 'X-Nuvyn-Reset-Confirmation': 'RESET',
    'X-Nuvyn-Reset-Acknowledged': 'true', 'X-Nuvyn-Backup-Saved': 'true', 'X-Nuvyn-External-Writers-Paused': 'true',
    ...extra,
  } })
}
assert.equal((await confirm(backup, { 'X-Nuvyn-Reset-Confirmation': '' })).status, 409)
assert.equal((await confirm(backup, { 'X-Nuvyn-Owner-Password': 'incorrect-synthetic-owner-password' })).status, 401)
assert.equal((await confirm(backup.subarray(1))).status, 409)
// A process handoff may legitimately lose this one response. The persisted
// outcome, not resubmitting the command, decides if a replacement occurred.
const accepted = await confirm().catch(() => null)
if (accepted) assert.equal(accepted.status, 202, await accepted.clone().text())
let result
for (let i = 0; i < 80 && !result; ++i) {
  const response = await request('/api/migration/restore-status', { headers: { 'X-Nuvyn-Restore-Id': id } }).catch(() => null)
  if (response?.ok) result = (await response.json()).result
  if (!result) await setTimeout(1000)
}
assert.equal(result, 'reset')
const status = await request('/api/auth/status', { headers: { Cookie: oldCookie } })
assert.deepEqual(await status.json(), { authenticated: false, setupRequired: true })
const generation = status.headers.get('X-Nuvyn-Instance-Generation')
assert.match(generation, /^[a-f0-9-]{36}$/)
assert.notEqual(generation, id)
for (const url of ['/', '/index.html', '/setup']) {
  const html = await (await request(url)).text()
  assert.match(html, new RegExp(`name="nuvyn-instance-generation" content="${generation}"`))
}
const replacement = { username: 'reset-fixture-owner', password: 'synthetic-after-reset-password' }
assert.equal((await json('/api/auth/setup', { ...replacement, bootstrapToken: originalToken })).status, 401)
const setup = await json('/api/auth/setup', { ...replacement, bootstrapToken: rotatedToken })
assert.equal(setup.status, 201, await setup.clone().text())
const Cookie = session(setup)
assert.ok(Cookie)
const created = { path: 'inbox/replacement-fixture', title: 'Replacement fixture' }
assert.equal((await json('/api/posts', created, { Cookie })).status, 409)
assert.ok((await json('/api/posts', created, { Cookie, 'X-Nuvyn-Instance-Generation': generation })).ok)
assert.equal((await request('/api/posts/' + fixturePath, { headers: { Cookie } })).status, 404)
assert.equal((await request(route, { headers: { Cookie } }).then(response => response.json())).code, 'cutover-control-already-used')
console.log('browser-reset-http-handoff-verified')
