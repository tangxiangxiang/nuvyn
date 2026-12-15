// Authorized in-place reset on isolated packaged Docker mounts, never a
// deployment or user backup. Export and Import use their regular APIs.
import assert from 'node:assert/strict'
import { openAsBlob } from 'node:fs'
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { verifyPackage } from './server/migration/package.ts'
import { seedMaintenanceFixture } from './scripts/maintenance-fixture.ts'
import { ensureRepo } from './server/history/repo.ts'

const origin = process.env.NUVYN_TEST_ORIGIN ?? 'http://127.0.0.1:3000'
const mode = process.argv[2]
assert.ok(mode === 'legacy' || mode === 'managed')
const suffix = mode === 'managed' ? '/.nuvyn-instance/active' : ''
const override = process.env.NUVYN_TEST_RESET_SYNTHETIC_ROOT
const root = override ? await realpath(override) : '/app'
if (override) assert.match(path.basename(root), /^nuvyn-reset-prod-[a-zA-Z0-9]+$/)
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))
const vault = path.join(root, 'src/content') + suffix
const data = path.join(root, 'data') + suffix
const reset = '/api/migration/reset'
const exportsRoute = '/api/migration/exports'
const originalToken = 'synthetic-reset-original-token-for-ci-only'
const owner = { username: 'reset-fixture-owner', password: 'synthetic-before-reset-password' }
const replacement = { username: 'reset-replacement-owner', password: 'synthetic-after-reset-password' }
const packagePassword = 'synthetic-reset-independent-export-passphrase'
const fixturePath = 'literature/reset-fixture'
const request = (url, init = {}) => fetch(origin + url, {
  ...init, headers: { ...init.headers, Connection: 'close' }, signal: AbortSignal.timeout(90_000),
})
const send = (url, body, headers = {}, method = 'POST') => request(url, {
  method, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
})
const cookie = response => response.headers.getSetCookie()[0]?.split(';')[0]
const awaitOutcome = async (id, expected) => {
  for (let i = 0; i < 80; ++i) {
    const response = await request('/api/migration/restore-status', { headers: { 'X-Nuvyn-Restore-Id': id } }).catch(() => null)
    if (response?.ok) {
      const result = (await response.json()).result
      if (result === expected) return
      assert.notEqual(result, 'failed')
    }
    await setTimeout(1000)
  }
  assert.fail('Timed out awaiting ' + expected)
}
const generationOf = response => response.headers.get('X-Nuvyn-Instance-Generation')
const createNote = (name, Cookie, generation) =>
  send('/api/posts', { path: name, title: 'Reset fixture' }, { Cookie, 'X-Nuvyn-Instance-Generation': generation })
const verifyDir = await mkdtemp(path.join(process.env.NUVYN_TEST_RESET_VERIFY_DIR ?? '/tmp', 'nuvyn-reset-ci-'))
async function exportPackage(Cookie, ownerPassword, filename, generation) {
  const prepared = await send(exportsRoute, { ownerPassword, packagePassword, externalWritersPaused: true, exportMode: 'complete' },
    { Cookie, 'X-Nuvyn-Instance-Generation': generation, 'X-Nuvyn-Export-Mode': 'prepare' })
  assert.equal(prepared.status, 200, await prepared.clone().text())
  const { jobId, bytes } = await prepared.json()
  const response = await request(exportsRoute, { headers: { Cookie, 'X-Nuvyn-Export-Id': jobId } })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Content-Type'), 'application/octet-stream')
  const content = Buffer.from(await response.arrayBuffer())
  assert.ok(bytes > 52 && content.length === bytes && Number(response.headers.get('Content-Length')) === bytes)
  await writeFile(filename, content, { flag: 'wx', mode: 0o600 })
  const key = Buffer.from(packagePassword)
  try {
    const manifest = await verifyPackage(filename, verifyDir, key, AbortSignal.timeout(90_000))
    assert.ok(manifest.entries.some(entry => entry.name === 'vault/' + fixturePath + '.md'))
    assert.ok(!manifest.entries.some(entry => entry.name.includes('.nuvyn/instance-reset')))
    return { manifest, bytes }
  } finally { key.fill(0) }
}

try {
  const setup = await send('/api/auth/setup', { ...owner, bootstrapToken: originalToken })
  assert.equal(setup.status, 201, await setup.clone().text())
  const old = cookie(setup)
  assert.ok(old)
  await ensureRepo(vault)
  assert.ok((await createNote(fixturePath, old, generationOf(setup))).ok)

  const { verifyBusiness } = await seedMaintenanceFixture(vault, data)
  const originVault = (await lstat(vault, { bigint: true })).ino
  const originData = (await lstat(data, { bigint: true })).ino
  const oldPair = await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8')
  const backupPath = path.join(verifyDir, 'before-reset.nuvyn')
  const backup = await exportPackage(old, owner.password, backupPath, generationOf(setup))

  assert.equal((await request(reset)).status, 401)
  assert.deepEqual(await (await request(reset, { headers: { Cookie: old } })).json(), { available: true, mode: 'in-place' })
  assert.equal((await send(reset, {}, { Cookie: old, Origin: 'https://foreign.invalid' })).status, 403)
  assert.equal((await send(reset, { ownerPassword: owner.password, confirmation: 'reset' }, { Cookie: old })).status, 400)
  assert.equal((await send(reset, { ownerPassword: 'wrong-owner-password', confirmation: 'RESET' }, { Cookie: old })).status, 401)
  const ready = await send(reset, { ownerPassword: owner.password, confirmation: 'RESET' }, { Cookie: old })
  assert.equal(ready.status, 201, await ready.clone().text())
  const { id } = await ready.json()
  const receipt = cookie(ready)
  assert.ok(receipt && ready.headers.getSetCookie().every(value => value.includes('HttpOnly')))
  const activate = Cookie => send(reset, {}, { Cookie, 'X-Nuvyn-Reset-Id': id }, 'PUT')
  assert.equal((await activate(old)).status, 409)
  const accepted = await activate(old + '; ' + receipt).catch(() => null)
  if (accepted) assert.equal(accepted.status, 202, await accepted.clone().text())
  await awaitOutcome(id, 'reset')

  assert.equal((await lstat(vault, { bigint: true })).ino, originVault)
  assert.equal((await lstat(data, { bigint: true })).ino, originData)
  assert.notEqual(await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8'), oldPair)
  assert.deepEqual(await (await request('/api/auth/status', { headers: { Cookie: old } })).json(),
    { authenticated: false, setupRequired: true })
  const status = await request('/api/auth/status', { headers: { Cookie: receipt } })
  assert.deepEqual(await status.json(), { authenticated: false, setupRequired: true, setupAuthorized: true })
  const generation = generationOf(status)
  assert.match(generation, /^[a-f0-9-]{36}$/)
  assert.notEqual(generation, generationOf(setup))
  for (const url of ['/', '/index.html', '/setup']) {
    assert.match(await (await request(url)).text(), new RegExp('name="nuvyn-instance-generation" content="' + generation + '"'))
  }
  assert.equal((await send('/api/auth/setup', { ...replacement, bootstrapToken: originalToken })).status, 401)
  const newSetup = await send('/api/auth/setup', { ...replacement, bootstrapToken: '' }, { Cookie: receipt })
  assert.equal(newSetup.status, 201, await newSetup.clone().text())
  const newOwner = cookie(newSetup)
  assert.ok(newOwner)
  assert.equal((await request('/api/posts/' + fixturePath, { headers: { Cookie: newOwner } })).status, 404)
  assert.equal((await send('/api/posts', { path: 'inbox/new-note', title: 'New note' }, { Cookie: newOwner })).status, 409)
  assert.ok((await createNote('inbox/new-note', newOwner, generation)).ok)
  assert.deepEqual(await (await request(reset, { headers: { Cookie: newOwner } })).json(), { available: true, mode: 'in-place' })

  {
    const importRoute = '/api/migration/restore'
    const staged = await request(importRoute, { method: 'POST', body: await openAsBlob(backupPath),
      headers: { Cookie: newOwner, Origin: origin, 'X-Nuvyn-Instance-Generation': generation,
        'Content-Type': 'application/octet-stream', 'X-Nuvyn-Package-Password': packagePassword } })
    assert.equal(staged.status, 200, await staged.clone().text())
    const report = await staged.json()
    const applied = await send(importRoute, { ownerPassword: replacement.password, confirmReplacement: true, externalWritersPaused: true },
      { Cookie: newOwner, 'X-Nuvyn-Instance-Generation': generation, 'X-Nuvyn-Restore-Id': report.id }, 'PUT')
    assert.equal(applied.status, 202, await applied.clone().text())
    await awaitOutcome(report.id, 'restored')
    const restored = await send('/api/auth/login', owner)
    assert.equal(restored.status, 200)
    assert.equal(generationOf(restored), report.id)
    assert.notEqual(report.id, generation)
    assert.notEqual(report.id, generationOf(setup))
    for (const Cookie of [old, newOwner]) assert.equal((await request('/api/tree', { headers: { Cookie } })).status, 401)
    const stale = await createNote('inbox/stale', cookie(restored), generation)
    assert.equal(stale.status, 409)
    assert.equal((await stale.json()).code, 'instance-generation-changed')
    await verifyBusiness(vault, data)
    assert.equal(await readFile(path.join(vault, '.nuvyn/storage-identity.json'), 'utf8'), oldPair)
    assert.ok((await request('/api/posts/' + fixturePath, { headers: { Cookie: cookie(restored) } })).ok)
    const after = await exportPackage(cookie(restored), owner.password, path.join(verifyDir, 'after-restore.nuvyn'), report.id)
    assert.deepEqual(after.manifest.pairing, backup.manifest.pairing)
    assert.equal(after.manifest.historyVaultId, backup.manifest.historyVaultId)
    console.log('reset-' + mode + '-independent-restore-export bytes=' + after.bytes)
  }
  console.log('original-path-reset-' + mode + ' bytes=' + backup.bytes)
} finally { await rm(verifyDir, { recursive: true, force: true }) }
