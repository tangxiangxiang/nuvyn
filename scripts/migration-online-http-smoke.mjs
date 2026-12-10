// Isolated fixture only. Run with a synthetic instance providing this setup token.
import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const origin = process.env.NUVYN_TEST_ORIGIN ?? 'http://127.0.0.1:3000'
const output = process.env.NUVYN_TEST_EXPORT_OUTPUT ?? '/home/node/output/online-fixture.nuvyn'
const timeout = AbortSignal.timeout(90_000)
const ownerPassword = 'synthetic-http-owner-password'
const packagePassword = 'synthetic-container-passphrase-only'
const json = { Origin: origin, 'Content-Type': 'application/json' }
const request = (route, init = {}) => fetch(origin + route, { ...init, signal: timeout })
const setup = await request('/api/auth/setup', {
  method: 'POST', headers: json,
  body: JSON.stringify({ bootstrapToken: 'synthetic-migration-http-bootstrap-only', username: 'migration-fixture', password: ownerPassword }),
})
assert.equal(setup.status, 201)
const cookie = setup.headers.get('set-cookie')?.split(';')[0]
assert.ok(cookie)
const route = '/api/migration/exports'
assert.equal((await request(route)).status, 401)
const exportRequest = async (input, headers = json) => request(route, {
  method: 'POST', headers: { ...headers, Cookie: cookie },
  body: JSON.stringify({ ownerPassword, packagePassword, externalWritersPaused: true, ...input }),
})
assert.equal((await exportRequest({}, { ...json, Origin: 'https://different.invalid' })).status, 403)
assert.equal((await exportRequest({ ownerPassword: 'synthetic-wrong-owner-password' })).status, 401)
const response = await exportRequest({})
if (!response.ok) throw new Error('Online export failed: ' + (await response.json()).code)
assert.equal(response.headers.get('cache-control'), 'no-store')
assert.match(response.headers.get('content-disposition') ?? '', /^attachment;/)
await pipeline(Readable.fromWeb(response.body), createWriteStream(output, { flags: 'wx', mode: 0o600 }))
assert.equal((await lstat(output)).size, Number(response.headers.get('content-length')))
assert.deepEqual(await (await request(route, { headers: { Cookie: cookie } })).json(), { enabled: true, stage: 'idle' })
assert.equal((await (await request('/api/auth/status', { headers: { Cookie: cookie } })).json()).authenticated, true)
console.log('online-export-authenticated-and-streamed')
