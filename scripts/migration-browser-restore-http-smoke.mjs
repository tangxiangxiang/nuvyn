// Uses only synthetic owners/data on isolated mounts. Exercises the real
// supervised production HTTP handoff without requiring a browser in the image.
import assert from 'node:assert/strict'
import { openAsBlob } from 'node:fs'
import { setTimeout } from 'node:timers/promises'

const origin = process.env.NUVYN_TEST_ORIGIN ?? 'http://127.0.0.1:3000'
const input = process.env.NUVYN_TEST_PACKAGE ?? '/home/node/output/online-fixture.nuvyn'
const isSetup = process.argv[2] === 'setup'
assert.ok(isSetup || process.argv[2] === 'owner')
const bootstrapToken = 'synthetic-migration-http-bootstrap-only'
const ownerPassword = 'synthetic-old-target-password-123'
const packagePassword = 'synthetic-container-passphrase-only'
const oldTargetOwner = 'old-target-owner'
const sourceOwner = 'migration-fixture'
const request = (route, init = {}) => fetch(origin + route, { ...init, signal: AbortSignal.timeout(90_000) })
const credentials = (username, password) => ({ username, password })
const json = (route, body, cookie) => request(route, { method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
  body: JSON.stringify(body),
})
let oldCookie
if (!isSetup) {
  const setup = await json('/api/auth/setup', { ...credentials(oldTargetOwner, ownerPassword), bootstrapToken })
  assert.equal(setup.status, 201, await setup.clone().text())
  oldCookie = setup.headers.get('set-cookie')?.split(';')[0]
  assert.ok(oldCookie)
}
const route = isSetup ? '/api/migration/setup-restore' : '/api/migration/restore'
const auth = isSetup ? { 'X-Nuvyn-Setup-Token': bootstrapToken } : { Cookie: oldCookie }
assert.equal((await (await request(route, { headers: auth })).json()).enabled, true)
const send = async (password, headers = auth, originHeader = origin) => request(route, {
  method: 'POST', body: await openAsBlob(input), headers: {
    ...headers, Origin: originHeader, 'X-Nuvyn-Package-Password': password, 'Content-Type': 'application/octet-stream',
  },
})
const unauthorized = await send(packagePassword, {})
assert.equal(unauthorized.status, 401)
assert.equal((await send(packagePassword, auth, 'https://invalid.example')).status, 403)
const wrongPackage = await send('synthetic-wrong-package-password')
assert.equal(wrongPackage.status, 400)
assert.equal((await wrongPackage.json()).code, 'package-authentication-failed')
const damaged = new Uint8Array(await (await openAsBlob(input)).arrayBuffer())
damaged[0] ^= 1
const invalid = await request(route, { method: 'POST', body: damaged, headers: {
  ...auth, Origin: origin, 'X-Nuvyn-Package-Password': packagePassword, 'Content-Type': 'application/octet-stream',
} })
assert.equal(invalid.status, 400)
assert.equal((await invalid.json()).code, 'migration-package-invalid')
if (isSetup) {
  const cancelled = await send(packagePassword)
  assert.equal(cancelled.status, 200)
  const preview = await cancelled.json()
  const discard = await request(route, { method: 'DELETE', headers: {
    ...auth, Origin: origin, 'X-Nuvyn-Restore-Id': preview.id,
  } })
  assert.equal(discard.status, 204)
  assert.equal((await request('/api/migration/restore-status', { headers: { 'X-Nuvyn-Restore-Id': preview.id } })).status, 404)
}
const prepared = await send(packagePassword)
assert.equal(prepared.status, 200, await prepared.clone().text())
const review = await prepared.json()
assert.equal(review.result, 'package-verified')
assert.match(review.id, /^[a-f0-9-]{36}$/)
const original = await request('/api/auth/status', { headers: auth })
assert.equal((await original.json()).setupRequired, isSetup)
const confirm = (id, input = {}) => request(route, {
  method: 'PUT', headers: { ...auth, Origin: origin, 'Content-Type': 'application/json', 'X-Nuvyn-Restore-Id': id },
  body: JSON.stringify({ confirmReplacement: true, externalWritersPaused: true,
    ...(!isSetup ? { ownerPassword } : {}), ...input }),
})
assert.equal((await confirm('wrong-id')).status, 409)
assert.equal((await confirm(review.id, { confirmReplacement: false })).status, 400)
if (!isSetup) assert.equal((await confirm(review.id, { ownerPassword: 'synthetic-wrong-owner-password' })).status, 401)
const accepted = await confirm(review.id)
assert.equal(accepted.status, 202, await accepted.clone().text())

const resultPath = '/api/migration/restore-status'
let outcome
for (let i = 0; i < 80 && !outcome; i++) {
  const response = await request(resultPath, { headers: { 'X-Nuvyn-Restore-Id': review.id } }).catch(() => null)
  if (response?.ok) outcome = (await response.json()).result
  else await setTimeout(1000)
}
assert.equal(outcome, 'restored')
assert.equal((await request(resultPath)).status, 404)
assert.equal((await request('/api/tree', { headers: oldCookie ? { Cookie: oldCookie } : {} })).status, 401)
if (!isSetup) assert.equal((await json('/api/auth/login', credentials(oldTargetOwner, ownerPassword))).status, 401)
const login = await json('/api/auth/login', credentials(sourceOwner, 'synthetic-http-owner-password'))
assert.equal(login.status, 200, await login.clone().text())
assert.equal(login.headers.get('X-Nuvyn-Instance-Generation'), review.id)
assert.notEqual(review.id, original.headers.get('X-Nuvyn-Instance-Generation'))
const restoredCookie = login.headers.get('set-cookie')?.split(';')[0]
assert.ok(restoredCookie)
const tree = await request('/api/tree', { headers: { Cookie: restoredCookie } })
assert.equal(tree.status, 200)
assert.match(await tree.text(), /migration-fixture/)
const availability = await request('/api/migration/restore', { headers: { Cookie: restoredCookie } })
assert.deepEqual(await availability.json(), process.env.NUVYN_STORAGE_LAYOUT === 'legacy'
  ? { enabled: true, retainedRollback: false } : { enabled: false, retainedRollback: true })
console.log(`browser-restore-${process.argv[2]}-http-handoff-verified`)
