import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { MIGRATION_ENVELOPE_BYTES, MIGRATION_MAX_WIRE_BYTES } from '../../shared/instanceMigration.js'
import { MigrationError, requireMigration } from './errors.js'
import { readRange } from './readRange.js'
import { MAX_BYTES, sameStat } from './inventory.js'

// Candidate v1: one authenticated message, capped far below the GCM limit.
// The version commits to the KDF profile; no attacker-selected work factors.
const MAGIC = Buffer.from('NUVYNM\x01\n', 'ascii')
const SALT_BYTES = 16
const NONCE_BYTES = 12
const TAG_BYTES = 16
export const HEADER_BYTES = MAGIC.length + SALT_BYTES + NONCE_BYTES
export const ENVELOPE_OVERHEAD_BYTES = MIGRATION_ENVELOPE_BYTES
export const MAX_ENVELOPE_BYTES = MIGRATION_MAX_WIRE_BYTES
if (HEADER_BYTES + TAG_BYTES !== ENVELOPE_OVERHEAD_BYTES) throw new Error('Migration envelope size does not match its wire contract')

function derive(password: Buffer, salt: Buffer): Promise<Buffer> {
  requireMigration(password.byteLength >= 12 && password.byteLength <= 1024, 'invalid-package-password-length')
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 ** 2 },
      (error, key) => error ? reject(error) : resolve(key))
  })
}

export async function encryptArchive(archive: Readable, filename: string, password: Buffer, signal: AbortSignal): Promise<void> {
  const salt = randomBytes(SALT_BYTES)
  const nonce = randomBytes(NONCE_BYTES)
  const header = Buffer.concat([MAGIC, salt, nonce])
  const key = await derive(password, salt)
  try {
    signal.throwIfAborted()
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES })
    cipher.setAAD(header)
    let bytes = 0
    const limit = new Transform({ transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length
      if (bytes > MAX_BYTES) return done(new MigrationError('archive-size-limit'))
      done(null, chunk)
    } })
    const output = await open(filename, 'wx', 0o600)
    await output.close()
    const encrypted = async function* (chunks: AsyncIterable<Buffer>) {
      yield header
      yield* chunks
      yield cipher.getAuthTag()
    }
    await pipeline(archive, limit, cipher, encrypted, createWriteStream(filename, { flags: 'a' }), { signal })
  } finally {
    key.fill(0)
  }
}

/** Unauthenticated plaintext is never inspected; caller owns and cleans private staging. */
export async function authenticateArchive(filename: string, target: string, password: Buffer, signal: AbortSignal): Promise<void> {
  const file = await open(filename, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW))
  try {
    const stat = await file.stat({ bigint: true })
    requireMigration(stat.isFile() && stat.nlink === 1n && stat.size > BigInt(ENVELOPE_OVERHEAD_BYTES)
      && stat.size <= BigInt(MAX_ENVELOPE_BYTES), 'invalid-package-size')
    const bytes = Number(stat.size)
    const header = Buffer.alloc(HEADER_BYTES)
    const tag = Buffer.alloc(TAG_BYTES)
    requireMigration((await file.read(header, 0, header.length, 0)).bytesRead === header.length
      && header.subarray(0, MAGIC.length).equals(MAGIC), 'unsupported-package-header')
    requireMigration((await file.read(tag, 0, tag.length, bytes - TAG_BYTES)).bytesRead === tag.length, 'truncated-package')
    const key = await derive(password, header.subarray(MAGIC.length, MAGIC.length + SALT_BYTES))
    try {
      signal.throwIfAborted()
      const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length + SALT_BYTES), { authTagLength: TAG_BYTES })
      decipher.setAAD(header)
      decipher.setAuthTag(tag)
      try {
        await pipeline(readRange(file, HEADER_BYTES, bytes - TAG_BYTES, signal, 'package-changed'),
          decipher, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal })
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof Error && /authenticate data|bad decrypt/i.test(error.message)) throw new MigrationError('package-authentication-failed')
        throw error
      }
      requireMigration(sameStat(stat, await file.stat({ bigint: true })), 'package-changed')
    } finally {
      key.fill(0)
    }
  } finally {
    await file.close()
  }
}
