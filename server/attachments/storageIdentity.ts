import { createHash } from 'node:crypto'
import path from 'node:path'

/** Physical Vault scope used by the attachment registry and recycle bin. */
export function attachmentVaultKey(root: string): string {
  return createHash('sha256').update(path.resolve(root)).digest('hex')
}
