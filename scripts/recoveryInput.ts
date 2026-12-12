import { readFileSync } from 'node:fs'
import type { recoverAttachmentCopy } from '../server/dataRepairRecovery.js'

export async function recoverFromStdin(recover: typeof recoverAttachmentCopy) {
  const args = process.argv.slice(2)
  if (args.length !== 4 || process.stdin.isTTY) throw new Error('Expected database vault backup new-output-directory and password on stdin')
  const input = readFileSync(0)
  const password = input.subarray(0, input.at(-1) === 10 ? (input.at(-2) === 13 ? -2 : -1) : input.length)
  try { console.log(await recover(args[0]!, args[1]!, args[2]!, args[3]!, password)) }
  finally { input.fill(0) }
}
