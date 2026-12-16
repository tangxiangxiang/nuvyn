import { managedNoteImage } from '../../shared/managedNoteImage.js'
import { isAssetId } from '../../shared/assetProtocol.js'
import { isIntegrityNotePath } from '../knowledgeIntegrity.js'
import { isDiaryAttachmentUuid } from '../diaryAttachments/envelope.js'
import { safeName } from './inventory.js'
import { MigrationError } from './errors.js'

export type InventoryResourceFinding = { domain: string; code: string; resource: string }

/** Map an enumerated resource finding to its physical inventory name.
 * This is not a decision to allow an omission or accept a pairing. */
export function missingResourceInventoryPath(issue: InventoryResourceFinding): string | undefined {
  if (issue.domain === 'note' && issue.code === 'document-file-missing' && issue.resource.endsWith('.md')) {
    const logical = issue.resource.slice(0, -3)
    if (isIntegrityNotePath(logical)) {
      const name = `vault/${issue.resource}`
      try { safeName(name) }
      catch (error) {
        if (error instanceof MigrationError && error.code === 'unsafe-path') return undefined
        throw error
      }
      return name
    }
  }
  if (issue.domain === 'attachments' && issue.code === 'registered-image-missing'
    && managedNoteImage(issue.resource)) {
    const name = `vault/${issue.resource}`
    safeName(name)
    return name
  }
  if (issue.domain === 'diary' && issue.code === 'diary-attachment-missing'
    && issue.resource.startsWith('attachment/') && isDiaryAttachmentUuid(issue.resource.slice('attachment/'.length))) {
    return `data/diary-attachments/${issue.resource.slice('attachment/'.length)}`
  }
  if (issue.domain === 'board' && issue.code === 'board-asset-missing'
    && /^asset\/[0-9a-f-]{36}$/i.test(issue.resource)
    && isAssetId(issue.resource.slice('asset/'.length))) {
    return `data/assets/${issue.resource.slice('asset/'.length)}`
  }
}
