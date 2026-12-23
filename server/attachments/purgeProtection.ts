import { managedNoteImage } from './managedNoteImage.js'
import { isAssetId } from '../../shared/assetProtocol.js'
import type { AttachmentResourceKey } from '../../shared/attachmentProtocol.js'
import { ApiRequestError } from '../apiErrors.js'
import type { AttachmentReferenceIndex } from './references.js'

function inUse(): never {
  throw new ApiRequestError('ATTACHMENT_TRASH_IN_USE', 409, 'This attachment is still referenced by current content and cannot be deleted.')
}

export function referencesUnverified(): never {
  throw new ApiRequestError('ATTACHMENT_TRASH_REFERENCES_UNVERIFIED', 409, 'Current references could not be verified. The attachment was not deleted.')
}

export type PurgeReferenceCheck = (resource: AttachmentResourceKey, id: string) => Promise<void>

/** Reuse exactly one fresh saved-Note snapshot while the write fence is
 * held. If it is invalidated, remaining items fail closed. */
export function createPurgeReferenceCheck(index: AttachmentReferenceIndex, signal: AbortSignal): PurgeReferenceCheck {
  let prepare: Promise<{ snapshotId: string; notes: ReadonlySet<string>; boards: ReadonlySet<string> }> | undefined
  return async (resource, id) => {
    if (!isAssetId(id) || resource.kind === 'board-material') return referencesUnverified()
    signal.throwIfAborted()
    prepare ??= (async () => {
      await index.refresh(true).catch(() => referencesUnverified())
      const status = index.getStatus()
      const notes = index.protectedImageIds()
      const boards = index.protectedBoardAssetIds()
      if (!notes || !boards || !status.complete || status.state !== 'ready' || !status.snapshotId) return referencesUnverified()
      return { snapshotId: status.snapshotId, notes, boards: new Set(Array.from(boards, value => value.toLowerCase())) }
    })()
    const { snapshotId, notes, boards } = await prepare
    const protectedIds = resource.kind === 'asset' ? boards : notes
    if ((resource.kind === 'asset' || managedNoteImage(resource.path)) && protectedIds.has(id.toLowerCase())) return inUse()
    const preview = await index.preview(resource).catch(() => referencesUnverified())
    if (!preview.stale && preview.currentFinding === 'in-use') return inUse()
    if (preview.stale || preview.currentFinding !== 'no-current-reference' || preview.snapshotId !== snapshotId) return referencesUnverified()
    signal.throwIfAborted()
    const current = index.getStatus()
    if (current.state !== 'ready' || !current.complete || current.snapshotId !== snapshotId) return referencesUnverified()
  }
}
