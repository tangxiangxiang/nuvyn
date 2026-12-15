import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { ENVELOPE_OVERHEAD_BYTES, MAX_ENVELOPE_BYTES } from './envelope.js'
import { requireMigration } from './errors.js'
import { sameStat } from './inventory.js'
import { readRange } from './readRange.js'

export type BackupProof = { bytes: number; sha256: string }

export async function ciphertextProof(file: FileHandle, signal: AbortSignal, changedCode: string): Promise<BackupProof> {
  const before = await file.stat({ bigint: true })
  requireMigration(before.isFile() && before.nlink === 1n && before.size > BigInt(ENVELOPE_OVERHEAD_BYTES)
    && before.size <= BigInt(MAX_ENVELOPE_BYTES), 'invalid-package-size')
  const bytes = Number(before.size)
  const hash = createHash('sha256')
  for await (const chunk of readRange(file, 0, bytes, signal, changedCode)) hash.update(chunk)
  requireMigration(sameStat(before, await file.stat({ bigint: true })), changedCode)
  return { bytes, sha256: hash.digest('hex') }
}

export async function compareSavedBackup(body: ReadableStream<Uint8Array>, expected: BackupProof, signal: AbortSignal, mismatchCode: string) {
  const reader = body.getReader()
  const hash = createHash('sha256')
  let length = 0
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      requireMigration(length <= expected.bytes, mismatchCode)
      hash.update(next.value)
    }
    signal.throwIfAborted()
    requireMigration(length === expected.bytes && hash.digest('hex') === expected.sha256, mismatchCode)
  } finally {
    signal.removeEventListener('abort', cancel)
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
