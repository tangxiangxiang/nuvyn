#!/usr/bin/env bash
# Exercise the real production Compose defaults on disposable stores only.
set -euo pipefail
repo=$(pwd)
fixture=$(mktemp -d)
project="nuvyn-migration-workspace-$(node -p 'crypto.randomUUID()')"
# Production names this volume explicitly, so -p alone cannot isolate down -v.
export NUVYN_DATA_VOLUME="${project}-data"
mkdir "$fixture/vault"
chmod 0777 "$fixture/vault" # UID 1000 writes the isolated bind mount.
cat > "$fixture/override.yml" <<YAML
services:
  nuvyn:
    container_name: ${project}
YAML
unset NUVYN_MIGRATION_WORK_DIR NUVYN_MASTER_KEY_FILE NUVYN_BIND_ADDRESS
export NUVYN_IMAGE=${DOCKER_IMAGE:?Use the locally built production image}
export NUVYN_PORT=18091 NUVYN_CONTENT_DIR="$fixture/vault" NUVYN_STORAGE_LAYOUT=legacy
export NUVYN_SETUP_TOKEN=synthetic-compose-workspace-bootstrap-only
export NUVYN_PUBLIC_ORIGIN=http://127.0.0.1:18091
export NUVYN_MASTER_KEY=e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2
compose() { docker compose --env-file /dev/null -p "$project" -f "$repo/compose.production.yml" -f "$fixture/override.yml" "$@"; }
cleanup() {
  local status=$?
  trap - EXIT
  if (( status )); then compose logs nuvyn >&2 || true; fi
  compose down -v >/dev/null || status=1
  docker run --rm --read-only --network none --user 1000:1000     --mount "type=bind,src=$fixture/vault,dst=/app/src/content" "$NUVYN_IMAGE" node -e '
      const fs = require("node:fs"), path = require("node:path"), root = "/app/src/content";
      for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), {recursive:true});
    ' || status=1
  rm -rf -- "$fixture" || status=1
  exit "$status"
}
trap cleanup EXIT
wait_health() {
  local i
  for ((i=0; i<80; i++)); do
    if curl --fail --silent --max-time 2 http://127.0.0.1:18091/api/health >/dev/null; then return; fi
    sleep 1
  done
  return 1
}
compose up -d --pull never
wait_health
test "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$project")" = true
compose exec -T nuvyn node --import tsx --input-type=module - <<'JS'
import assert from 'node:assert/strict'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { verifyPackage, withVerifiedCandidate } from './server/migration/package.ts'
const base = 'http://127.0.0.1:18091', internal = 'http://127.0.0.1:3000'
const workspace = '/app/migration/work', job = workspace + '/nuvyn-online-export-v1/active-job'
assert.equal(process.getuid(), 1000)
assert.equal(process.env.NUVYN_MIGRATION_WORK_DIR, workspace)
assert.equal((await lstat(workspace)).uid, 1000)
assert.equal((await lstat(workspace)).mode & 0o777, 0o700)
assert.ok((await readFile('/proc/self/mountinfo','utf8')).split('\n').some(line => line.split(' ')[4] === '/app/migration'))
const ownerPassword = 'synthetic-compose-owner-password'
const packagePassword = 'synthetic-compose-package-password'
const post = (url, data, headers = {}) => fetch(internal + url, {
  method: 'POST', body: JSON.stringify(data), headers: { Origin: base, 'Content-Type': 'application/json', ...headers },
})
const setup = await post('/api/auth/setup', { bootstrapToken: process.env.NUVYN_SETUP_TOKEN, username: 'compose-owner', password: ownerPassword })
assert.equal(setup.status, 201, await setup.clone().text())
const Cookie = setup.headers.get('set-cookie').split(';')[0]
const noteText = '# Compose migration fixture\n'
await writeFile('/app/src/content/inbox/compose-fixture.md', noteText, { flag: 'wx' })
const url = '/api/migration/exports'
const capability = await fetch(internal + url, { headers: { Cookie } })
assert.deepEqual(await capability.json(), { enabled: true, stage: 'idle' })
const download = await post(url, { ownerPassword, packagePassword, externalWritersPaused: true }, { Cookie })
assert.equal(download.status, 200, await download.clone().text())
const bytes = Buffer.from(await download.arrayBuffer())
assert.ok(bytes.length > 52)
assert.equal(bytes.length, Number(download.headers.get('content-length')))
// The last Content-Length byte can reach the client before the server has
// closed its file handle and removed the job. Wait for the actual idle
// transition, then still require the directory to be absent.
const cleanupSignal = AbortSignal.timeout(5_000)
for (;;) {
  const status = await fetch(internal + url, { headers: { Cookie }, signal: cleanupSignal })
  assert.equal(status.status, 200, await status.clone().text())
  const state = await status.json()
  if (state.stage === 'idle') {
    assert.deepEqual(state, { enabled: true, stage: 'idle' })
    break
  }
  assert.ok(state.stage === 'downloading' || state.stage === 'cleanup',
    `Unexpected export stage after download: ${state.stage}`)
  await delay(50, undefined, { signal: cleanupSignal })
}
await assert.rejects(lstat(job), { code: 'ENOENT' })
const output = workspace + '/compose-fixture.nuvyn'
await writeFile(output, bytes, { flag: 'wx', mode: 0o600 })
const pass = Buffer.from(packagePassword)
const signal = AbortSignal.timeout(60_000)
try {
  await verifyPackage(output, workspace, pass, signal)
  await withVerifiedCandidate(output, workspace, pass, signal, async candidate => {
    assert.equal(await readFile(candidate + '/vault/inbox/compose-fixture.md', 'utf8'), noteText)
  })
} finally { pass.fill(0) }
await mkdir(job, { mode: 0o700 })
await writeFile(job + '/abandoned', 'interrupted synthetic transfer')
console.log(`Production Compose: verified ${bytes.length} bytes; private UID/GID workspace on the named volume`)
JS
compose up -d --pull never --force-recreate
wait_health
compose exec -T nuvyn node --input-type=module - <<'JS'
import assert from 'node:assert/strict'
import { lstat, readFile } from 'node:fs/promises'
import Database from 'better-sqlite3'
assert.match(await readFile('/app/src/content/inbox/compose-fixture.md', 'utf8'), /Compose migration fixture/)
const db = new Database('/app/data/nuvyn.db', { readonly: true, fileMustExist: true })
try { assert.equal(db.prepare('SELECT username FROM users').pluck().get(), 'compose-owner') }
finally { db.close() }
await assert.rejects(lstat('/app/migration/work/nuvyn-online-export-v1/active-job'), { code: 'ENOENT' })
assert.ok((await lstat('/app/migration/work/compose-fixture.nuvyn')).size > 52)
console.log('Production Compose: recreation preserved Vault, Data and unrelated workspace files; recovered the abandoned transfer slot')
JS
