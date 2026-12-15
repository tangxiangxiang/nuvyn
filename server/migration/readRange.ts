import type { FileHandle } from 'node:fs/promises'
import { requireMigration } from './errors.js'

/** The caller exclusively owns the descriptor. Unlike an fs stream backed
 * by a raw fd, pipeline cancellation cannot close that fd behind its owner. */
export async function* readRange(file: FileHandle, start: number, end: number, signal: AbortSignal, shortReadCode: string) {
  let position = start
  while (position < end) {
    signal.throwIfAborted()
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, end - position))
    const { bytesRead } = await file.read(chunk, 0, chunk.length, position)
    requireMigration(bytesRead > 0, shortReadCode)
    position += bytesRead
    yield chunk.subarray(0, bytesRead)
  }
}
