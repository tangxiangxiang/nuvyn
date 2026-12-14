import path from 'node:path'
import { assertLocalResetStorage } from '../server/instanceReset/platform.js'
import { MigrationError } from '../server/migration/errors.js'

const [, , vault, data] = process.argv
if (process.platform !== 'win32' || !vault || !data || process.argv.length !== 4) {
  console.error('Usage on Windows: node --import tsx scripts/check-reset-storage.ts <Vault> <Data>')
  process.exitCode = 1
} else {
  try {
    await assertLocalResetStorage(path.resolve(vault), path.resolve(data))
    console.log('Vault and Data filesystem checks passed')
  } catch (error) {
    console.error(error instanceof MigrationError ? error.code : 'reset-storage-path-check-failed')
    process.exitCode = 1
  }
}
