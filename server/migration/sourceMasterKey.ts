import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type BigIntStats } from 'node:fs'
import path from 'node:path'
import { resolveExistingMasterKey } from '../ai/settings.js'
import { NUVYN_MASTER_KEY_FILE_NAME } from '../technicalNamespace.js'
import { MigrationError, requireMigration } from './errors.js'
import { sameStat } from './inventory.js'

export type SourceMasterKey = {
  masterKeyEnv?: Pick<NodeJS.ProcessEnv, 'NUVYN_MASTER_KEY' | 'NUVYN_MASTER_KEY_FILE'>
  historicalMasterKeyFile?: string
}

const MAX_KEY_FILE_BYTES = 1024

/** Snapshot/proof reads use the normal precedence but must also prove that
 * the selected file (including a mount-root or external key) stayed stable. */
export function captureSourceMasterKey(source: SourceMasterKey, data: string) {
  const read = () => {
    let selected: { filename: string; stat: BigIntStats } | undefined
    const key = resolveExistingMasterKey(source.masterKeyEnv ?? {}, {
      primary: path.join(data, NUVYN_MASTER_KEY_FILE_NAME), historical: source.historicalMasterKeyFile,
    }, filename => {
      filename = path.resolve(filename)
      let before: BigIntStats
      try { before = lstatSync(filename, { bigint: true }) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw new MigrationError('master-key-file-unreadable', { cause: error })
      }
      requireMigration(before.isFile() && before.nlink === 1n && before.size <= BigInt(MAX_KEY_FILE_BYTES),
        'invalid-master-key-source')
      const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      const bytes = Buffer.alloc(MAX_KEY_FILE_BYTES + 1)
      try {
        requireMigration(sameStat(before, fstatSync(fd, { bigint: true })), 'master-key-source-changed')
        const length = readSync(fd, bytes, 0, bytes.length, 0)
        requireMigration(length === Number(before.size) && sameStat(before, fstatSync(fd, { bigint: true }))
          && sameStat(before, lstatSync(filename, { bigint: true })), 'master-key-source-changed')
        selected = { filename, stat: before }
        return bytes.toString('utf8', 0, length)
      } finally {
        bytes.fill(0)
        closeSync(fd)
      }
    })
    return { key, selected, fingerprint: key ? createHash('sha256').update(key).digest('hex') : 'absent' }
  }
  const { key, selected, fingerprint } = read()
  return {
    key, fingerprint,
    assertUnchanged() {
      const current = read()
      try {
        requireMigration(fingerprint === current.fingerprint && (selected && current.selected
          ? selected.filename === current.selected.filename && sameStat(selected.stat, current.selected.stat)
          : !selected && !current.selected), 'master-key-source-changed')
      } finally { current.key?.fill(0) }
    },
  }
}
