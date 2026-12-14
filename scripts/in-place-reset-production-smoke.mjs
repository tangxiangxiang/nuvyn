// Production launcher and browser APIs on isolated mounts emulated by a
// writable local fixture. Docker CI supplies separate real volume evidence.
import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(NUVYN_|VAULT_DIR$|GIT_|NODE_OPTIONS$)/i.test(key)))
for (const mode of ['legacy', 'managed']) {
  const root = await mkdtemp(path.join(await realpath(process.env.NUVYN_SUPERVISOR_SMOKE_TMP ?? os.tmpdir()), 'nuvyn-reset-prod-'))
  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  const migration = path.join(root, 'migration')
  await Promise.all(['src/content', 'data', 'dist', 'migration/work', 'migration/control'].map(dir =>
    mkdir(path.join(root, dir), { mode: 0o700, recursive: true })))
  await writeFile(path.join(root, 'dist/index.html'), '<!doctype html><html><head></head><body>Fixture</body></html>')
  const service = fork(path.join(repo, 'server/launch.ts'), [], {
    cwd: root, execArgv: ['--import', loader], silent: true,
    env: { ...env, PORT: String(port), HOST: '127.0.0.1', NUVYN_PUBLIC_ORIGIN: origin, NUVYN_STORAGE_LAYOUT: mode,
      NUVYN_MIGRATION_WORK_DIR: path.join(migration, 'work'),
      ...(mode === 'managed' ? { NUVYN_MIGRATION_RESTORE_CONTROL_DIR: path.join(migration, 'control', 'state') } : {}),
      NUVYN_SETUP_TOKEN: 'synthetic-reset-original-token-for-ci-only' },
  })
  let recent = ''
  for (const stream of [service.stdout, service.stderr]) stream.on('data', chunk => { recent = (recent + chunk).slice(-12_000) })
  const stopped = new Promise(resolve => service.once('close', resolve))
  try {
    let healthy = false
    for (let i = 0; i < 160 && service.exitCode === null; i++) {
      if ((await fetch(origin + '/api/health').catch(() => undefined))?.ok) { healthy = true; break }
      await delay(150)
    }
    assert.ok(healthy, recent)
    const code = await readFile(path.join(repo, 'scripts/migration-browser-reset-http-smoke.mjs'))
    await new Promise((resolve, reject) => {
      const harness = spawn(process.execPath, ['--import', loader, '--input-type=module', '-', mode], {
        cwd: repo, stdio: ['pipe', 'inherit', 'inherit'], env: { ...env, NUVYN_TEST_ORIGIN: origin,
          NUVYN_TEST_RESET_SYNTHETIC_ROOT: root, NUVYN_TEST_RESET_VERIFY_DIR: migration },
      })
      const timeout = setTimeout(() => harness.kill('SIGKILL'), 180_000)
      harness.once('error', error => { clearTimeout(timeout); reject(error) })
      harness.once('close', code => { clearTimeout(timeout); code === 0 ? resolve() : reject(new Error('Fixture exit ' + code)) })
      harness.stdin.on('error', reject)
      harness.stdin.end(code)
    })
  } catch (error) {
    console.error(recent)
    throw error
  } finally {
    service.kill('SIGTERM')
    await stopped
    await rm(root, { recursive: true, force: true })
  }
}
