import { enrollFromKnownBackup, enrollFromKnownCheckpoint, fingerprintPairingCheckpoint } from './enrollLegacy.js'
import { stdin, stderr } from 'node:process'
import { parseArgs } from 'node:util'
import { MigrationError, requireMigration } from './errors.js'
import path from 'node:path'
import { mkdir, realpath, rmdir } from 'node:fs/promises'
import { CONTENT_DIR } from '../paths.js'
import { getDataDir } from '../db.js'
import { canonicalDir, separateRoots } from './inventory.js'
import { exportPackage, stagePreEnrollmentBackup, stageRestorePackage, verifyPackage } from './package.js'
import { applyOfflineRestore, recoverOfflineRestore } from './cutover.js'

async function passwordFromInput(fromStdin: boolean, signal: AbortSignal): Promise<Buffer> {
  const capacity = Buffer.alloc(1026)
  let used = 0
  try {
    if (fromStdin) {
      for await (const value of stdin) {
        signal.throwIfAborted()
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
        requireMigration(used + chunk.length <= capacity.length, 'invalid-package-password-length')
        chunk.copy(capacity, used)
        used += chunk.length
      }
      if (capacity[used - 1] === 10) used -= 1
      if (capacity[used - 1] === 13) used -= 1
      requireMigration(!capacity.subarray(0, used).includes(10) && !capacity.subarray(0, used).includes(13), 'invalid-package-password')
    } else {
      requireMigration(stdin.isTTY && stderr.isTTY, 'package-password-input-required')
      signal.throwIfAborted()
      const raw = stdin.isRaw
      stderr.write('Migration package password (hidden): ')
      stdin.setRawMode(true)
      try {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            stdin.off('data', onData).off('end', onEnd).off('error', onError)
            signal.removeEventListener('abort', onAbort)
          }
          const onAbort = () => { cleanup(); reject(signal.reason) }
          const onEnd = () => { cleanup(); reject(new MigrationError('package-password-input-ended')) }
          const onError = (error: Error) => { cleanup(); reject(error) }
          const onData = (data: Buffer) => {
            for (const byte of data) {
              if (byte === 3) {
                cleanup()
                reject(new MigrationError('cancelled'))
                return
              }
              if (byte === 13 || byte === 10) {
                cleanup()
                resolve()
                return
              }
              if (byte === 8 || byte === 127) {
                if (used) do { used -= 1 } while (used && (capacity[used]! & 0xc0) === 0x80)
                continue
              }
              if (byte < 32) continue
              if (used >= 1024) {
                cleanup()
                reject(new MigrationError('invalid-package-password-length'))
                return
              }
              capacity[used++] = byte
            }
          }
          stdin.on('data', onData).once('end', onEnd).once('error', onError)
          signal.addEventListener('abort', onAbort, { once: true })
        })
      } finally {
        stdin.pause()
        stdin.setRawMode(raw)
        stderr.write('\n')
      }
    }
    requireMigration(used >= 12 && used <= 1024, 'invalid-package-password-length')
    return Buffer.from(capacity.subarray(0, used))
  } finally {
    capacity.fill(0)
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      vault: { type: 'string' }, data: { type: 'string' }, staging: { type: 'string' },
      output: { type: 'string' }, input: { type: 'string' },
      'offline-confirmed': { type: 'boolean' }, 'isolated-staging-confirmed': { type: 'boolean' },
      'source-key': { type: 'string' }, 'master-key-file': { type: 'string' },
      'stopped-isolated-target-confirmed': { type: 'boolean' },
      'known-matching-backup-confirmed': { type: 'boolean' },
      checkpoint: { type: 'string' }, 'trusted-checkpoint-sha256': { type: 'string' },
      'password-stdin': { type: 'boolean' },
    },
  })
  const action = positionals[0]
  const fingerprint = action === 'fingerprint-pairing-checkpoint'
  requireMigration(positionals.length === 1 && ['export', 'verify', 'stage-enrollment-backup', 'stage-restore', 'apply-restore', 'recover-restore', 'enroll-pairing', 'fingerprint-pairing-checkpoint'].includes(action ?? ''),
    'migration-usage')
  requireMigration(Boolean(values['known-matching-backup-confirmed']) === (action === 'enroll-pairing'), 'migration-usage')
  const cutover = action === 'apply-restore' || action === 'recover-restore'
  requireMigration(Boolean(values['stopped-isolated-target-confirmed']) === cutover, 'migration-usage')
  requireMigration(action === 'recover-restore' || fingerprint ? !values.staging : values.staging, 'migration-usage')
  requireMigration(!(values.checkpoint || values['trusted-checkpoint-sha256']) || action === 'enroll-pairing' || fingerprint, 'migration-usage')
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(2 * 60 * 60_000)])
  const onInterrupt = () => controller.abort(new MigrationError('cancelled'))
  process.on('SIGINT', onInterrupt)
  process.on('SIGTERM', onInterrupt)
  let password: Buffer | undefined
  try {
    if (action === 'stage-enrollment-backup') {
      requireMigration(values.input && values.staging && values['isolated-staging-confirmed']
        && Object.keys(values).every(key => ['input', 'staging', 'isolated-staging-confirmed', 'password-stdin', 'vault', 'data'].includes(key)),
        'migration-enrollment-stage-usage')
      const destination = path.resolve(values.staging)
      const parent = await canonicalDir(path.dirname(destination))
      const output = path.join(parent, path.basename(destination))
      for (const root of [CONTENT_DIR, getDataDir(), values.vault, values.data]) {
        if (!root) continue
        const active = await realpath(root).catch(error => {
          if (error.code !== 'ENOENT') throw error
          return path.resolve(root)
        })
        separateRoots(active, output)
      }
      password = await passwordFromInput(Boolean(values['password-stdin']), signal)
      await mkdir(output, { mode: 0o700 })
      try {
        const { root, manifest } = await stagePreEnrollmentBackup(values.input, output, password, signal)
        console.log(JSON.stringify({ result: 'enrollment-backup-staged', directory: root, schemaVersion: manifest.schemaVersion,
          entries: manifest.entries.length, findings: manifest.findings.length, pairing: 'unpaired' }))
      } catch (error) {
        await rmdir(output).catch(() => {}) // Only remove the new directory if empty.
        throw error
      }
    } else if (fingerprint) {
      requireMigration(values.checkpoint && Object.keys(values).length === 1, 'migration-checkpoint-fingerprint-usage')
      const { digest } = await fingerprintPairingCheckpoint(values.checkpoint, signal)
      console.log(JSON.stringify({ result: 'checkpoint-fingerprinted', sha256: digest }))
    } else if (action === 'apply-restore' || action === 'recover-restore') {
      requireMigration(values.vault && values.data && !values.output && !values['source-key'] && !values['master-key-file']
        && !values['offline-confirmed'] && !values['isolated-staging-confirmed'], 'migration-cutover-usage')
      const roots = { vault: values.vault, data: values.data }
      if (action === 'recover-restore') {
        requireMigration(!values.input && !values['password-stdin'], 'migration-cutover-usage')
        console.log(JSON.stringify(await recoverOfflineRestore(roots, true)))
      } else {
        requireMigration(values.input && values.staging, 'migration-cutover-usage')
        password = await passwordFromInput(Boolean(values['password-stdin']), signal)
        console.log(JSON.stringify(await applyOfflineRestore({ roots, workspace: values.staging, input: values.input,
          password, stoppedAndIsolatedConfirmed: true, signal, targetKeyEnv: process.env })))
      }
    } else if (action === 'export' || action === 'enroll-pairing') {
      requireMigration(values.vault && values.data && values.staging && values['offline-confirmed'] && !values['isolated-staging-confirmed'], 'migration-export-usage')
      const mode = values['source-key']
      requireMigration(mode === 'fallback' || mode === 'file' || mode === 'environment', 'confirm-source-key-mode')
      const specifiedKey = mode === 'environment' ? process.env.NUVYN_MASTER_KEY?.trim() : undefined
      requireMigration(mode !== 'environment' || specifiedKey, 'source-master-key-unavailable')
      requireMigration((mode === 'file') === Boolean(values['master-key-file']), 'confirm-source-key-mode')
      const source = {
        vault: values.vault, data: values.data, offlineConfirmed: true,
        masterKeyEnv: { NUVYN_MASTER_KEY: specifiedKey, NUVYN_MASTER_KEY_FILE: values['master-key-file'] },
      }
      if (action === 'enroll-pairing') {
        requireMigration(!values.output, 'migration-enroll-pairing-usage')
        if (values.checkpoint || values['trusted-checkpoint-sha256']) {
          requireMigration(values.checkpoint && values['trusted-checkpoint-sha256'] && !values.input && !values['password-stdin'], 'migration-enroll-pairing-usage')
          const { evidence } = await enrollFromKnownCheckpoint({ source, workspace: values.staging, checkpoint: values.checkpoint,
            trustedDigest: values['trusted-checkpoint-sha256'], signal })
          const counts = new Map<string, number>()
          for (const issue of evidence.issues) counts.set(issue.code, (counts.get(issue.code) ?? 0) + issue.occurrences)
          console.log(JSON.stringify({ result: 'storage-paired', origin: 'verified-backup',
            retainedFindings: [...counts].map(([code, occurrences]) => ({ code, occurrences })) }))
          return
        } else {
          requireMigration(values.input, 'migration-enroll-pairing-usage')
          password = await passwordFromInput(Boolean(values['password-stdin']), signal)
          await enrollFromKnownBackup({ source, workspace: values.staging, input: values.input, password, signal })
        }
        console.log(JSON.stringify({ result: 'storage-paired', origin: 'verified-backup' }))
        return
      }
      requireMigration(values.output && !values.input, 'migration-export-usage')
      password = await passwordFromInput(Boolean(values['password-stdin']), signal)
      const result = await exportPackage({
        source,
        workspace: values.staging, output: values.output, password, signal,
        onCaptured: () => stderr.write('Snapshot captured and storage released. Source service may resume.\n'),
      })
      console.log(JSON.stringify({ result: 'package-verified', entries: result.entries.length, schemaVersion: result.schemaVersion, pairing: result.pairing ? 'paired' : 'unpaired' }))
    } else {
      requireMigration(values.input && values.staging && !values.output && !values.vault && !values.data && !values['source-key']
        && !values['master-key-file'] && !values['offline-confirmed']
        && (action === 'stage-restore') === Boolean(values['isolated-staging-confirmed']), 'migration-verify-or-stage-usage')
      password = await passwordFromInput(Boolean(values['password-stdin']), signal)
      if (action === 'stage-restore') {
        console.log(JSON.stringify(await stageRestorePackage(values.input, values.staging, password, signal, process.env)))
      } else {
        const result = await verifyPackage(values.input, values.staging, password, signal)
        console.log(JSON.stringify({ result: 'package-verified', entries: result.entries.length, schemaVersion: result.schemaVersion, pairing: result.pairing ? 'paired' : 'unpaired' }))
      }
    }
  } finally {
    password?.fill(0)
    process.off('SIGINT', onInterrupt)
    process.off('SIGTERM', onInterrupt)
  }
}

await main().catch(error => {
  const code = error instanceof MigrationError ? error.code :
    error instanceof Error && error.name === 'AbortError' ? 'cancelled' :
    error instanceof Error && error.name === 'TimeoutError' ? 'migration-timeout' :
    (error as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'destination-already-exists' :
    (error as NodeJS.ErrnoException)?.code === 'ENOSPC' ? 'insufficient-space' : 'migration-operation-failed'
  stderr.write(code + '\n')
  process.exitCode = 1
})
