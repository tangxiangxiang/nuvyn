// Isolated fixture only. Run with a synthetic instance providing this setup token.
import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import Database from 'better-sqlite3'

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
const preparedResponse = await exportRequest({}, { ...json, 'X-Nuvyn-Export-Mode': 'prepare' })
if (!preparedResponse.ok) throw new Error('Online export preparation failed: ' + (await preparedResponse.json()).code)
const prepared = await preparedResponse.json()
assert.ok(prepared.bytes > 52)
const response = await request(route, { headers: { Cookie: cookie, 'X-Nuvyn-Export-Id': prepared.jobId } })
if (!response.ok) throw new Error('Online export download failed: ' + (await response.json()).code)
assert.equal(response.headers.get('cache-control'), 'no-store')
assert.match(response.headers.get('content-disposition') ?? '', /^attachment;/)
await pipeline(Readable.fromWeb(response.body), createWriteStream(output, { flags: 'wx', mode: 0o600 }))
assert.equal((await lstat(output)).size, prepared.bytes)
assert.equal((await lstat(output)).size, Number(response.headers.get('content-length')))
assert.equal((await request(route, { headers: { Cookie: cookie, 'X-Nuvyn-Export-Id': prepared.jobId } })).status, 404)
assert.deepEqual(await (await request(route, { headers: { Cookie: cookie } })).json(), { enabled: true, stage: 'idle' })
assert.equal((await (await request('/api/auth/status', { headers: { Cookie: cookie } })).json()).authenticated, true)
console.log('online-export-authenticated-and-streamed')

// Enabled only by the disposable Docker smoke fixture. Keep the full package
// above and remove only the synthetic registration once the partial stream ends.
if (process.env.NUVYN_TEST_PARTIAL_DB) {
  const db = new Database(process.env.NUVYN_TEST_PARTIAL_DB, { fileMustExist: true })
  const id = 'migration-smoke-missing-note'
  const missingPath = 'inbox/migration-smoke-missing'
  let seeded = false
  try {
    db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(id, missingPath, 'Synthetic missing document', 1, 1)
    seeded = true
    const checked = await request('/api/migration/preflight', { method: 'POST', headers: { ...json, Cookie: cookie } })
    assert.equal(checked.status, 200, await checked.clone().text())
    const preflight = await checked.json()
    assert.equal(preflight.completeExportAvailable, false)
    assert.equal(preflight.partialExportAvailable, true)
    const missing = preflight.report.issues.find(issue => issue.domain === 'note'
      && issue.code === 'document-file-missing' && issue.resource === missingPath + '.md')
    assert.ok(missing)
    assert.deepEqual(preflight.partialIssueIds, [missing.id])
    const partial = await exportRequest({ exportMode: 'partial', confirmedPartialIssueIds: [missing.id] })
    assert.equal(partial.status, 200, partial.ok ? undefined : await partial.clone().text())
    const partialOutput = path.join(path.dirname(output), 'partial-fixture.nuvyn')
    await pipeline(Readable.fromWeb(partial.body), createWriteStream(partialOutput, { flags: 'wx', mode: 0o600 }))
    const bytes = (await lstat(partialOutput)).size
    assert.ok(bytes > 52)
    assert.equal(bytes, Number(partial.headers.get('content-length')))
    console.log('online-partial-export-confirmed-and-streamed')
  } finally {
    try {
      if (seeded) db.prepare('DELETE FROM documents WHERE id=? AND path=?').run(id, missingPath)
    } finally { db.close() }
  }
}
