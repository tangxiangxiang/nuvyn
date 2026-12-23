import { onBeforeUnmount, ref } from 'vue'
import type { AttachmentCleanupPreview, ManagedAttachment } from '../../../shared/attachmentProtocol'
import { managedNoteImage } from '../../../shared/managedNoteImage'
import { previewAttachmentCleanup, quarantineAttachment } from '../../lib/attachments-api'
import { useConfirm } from '../../composables/useConfirm'
import { useI18n } from '../../composables/useI18n'
import { useToast } from '../../composables/useToast'

export function canRecycleAttachment(item: ManagedAttachment): boolean {
  return item.key.kind === 'asset' || (item.key.kind === 'vault-file' && (Boolean(managedNoteImage(item.key.path)) || item.bundleImage === true))
}

export function isMissingAttachmentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && 'status' in error && error.status === 404
    && 'code' in error && error.code === 'ATTACHMENT_RESOURCE_NOT_FOUND'
}

export function useAttachmentCleanup(
  onMoved: (item: ManagedAttachment) => void,
  refreshList: () => Promise<void>,
  reconcileMissing: (signal: AbortSignal) => Promise<boolean>,
) {
  const { t } = useI18n()
  const toast = useToast()
  const { confirmCancellable } = useConfirm()
  const busy = ref(false)
  const checking = ref(false)
  const error = ref(false)
  const result = ref<AttachmentCleanupPreview | null>(null)
  let cleanupController: AbortController | undefined
  let cancelConfirm: (() => void) | undefined
  let disposed = false

  async function recycle(items: ManagedAttachment[]): Promise<void> {
    if (busy.value) return
    const targets = items.filter(canRecycleAttachment)
    if (!targets.length) return
    busy.value = true
    checking.value = true
    error.value = false
    const controller = new AbortController()
    cleanupController = controller
    const eligible: Array<{ item: ManagedAttachment; preview: AttachmentCleanupPreview }> = []
    let blocked = items.length - targets.length
    let referenced = 0
    let missing = 0
    try {
      for (const item of targets) {
        if (disposed || controller.signal.aborted) return
        const preview = await previewAttachmentCleanup(item.key, controller.signal).catch((cause: unknown) => {
          if (isMissingAttachmentError(cause)) missing++
          return null
        })
        if (disposed || controller.signal.aborted) return
        if (items.length === 1) {
          result.value = preview
          error.value = preview === null
        }
        if (preview?.quarantineAllowed && preview.quarantineToken) eligible.push({ item, preview })
        else {
          blocked++
          if (preview?.currentFinding === 'in-use') referenced++
        }
      }
      if (missing > 0) await reconcileMissing(controller.signal)
      if (disposed || controller.signal.aborted) return
      checking.value = false
      if (!eligible.length) {
        const reason = items.length === 1 ? result.value?.quarantineReason : undefined
        toast.error(reason ? t(`attachments.trash.reason.${reason}`) : t('attachments.library.cleanup_result', { moved: 0, blocked }))
        return
      }
      const confirmationTitle = items.length === 1
        ? t('attachments.trash.confirm')
        : t('attachments.trash.confirm.multiple', { count: items.length })
      const confirmationLines = [t('attachments.trash.confirm.body')]
      if (blocked > 0) confirmationLines.push(t('attachments.trash.confirm.skipped', { count: blocked }))
      if (referenced > 0) confirmationLines.push(t('attachments.trash.confirm.in_use', { count: referenced }))
      const confirmation = confirmCancellable(confirmationTitle, confirmationLines.join('\n'), {
        confirmLabel: t('attachments.trash.quarantine'),
        cancelLabel: t('common.cancel'),
        destructive: true,
      })
      cancelConfirm = confirmation.cancel
      const approved = await confirmation.promise
      cancelConfirm = undefined
      if (!approved || disposed || controller.signal.aborted) return
      let moved = 0
      let singleFailure: AttachmentCleanupPreview['quarantineReason']
      for (const entry of eligible) {
        if (disposed || controller.signal.aborted) return
        try {
          // Batch preflights and each move can supersede the index snapshot behind
          // every older token. Get a fresh token immediately before each write.
          const preview = eligible.length === 1 && targets.length === 1 ? entry.preview
            : await previewAttachmentCleanup(entry.item.key, controller.signal)
          if (disposed || controller.signal.aborted) return
          if (!preview.quarantineAllowed || !preview.quarantineToken) { blocked++; continue }
          if ((entry.item.key.kind === 'asset' && !entry.preview.quarantineGeneration)
            || (entry.preview.quarantineGeneration && preview.quarantineGeneration !== entry.preview.quarantineGeneration)) {
            blocked++
            if (items.length === 1) singleFailure = 'identity-changed'
            continue
          }
          if (entry.item.key.kind === 'asset') await quarantineAttachment(preview.quarantineToken, 'asset')
          else await quarantineAttachment(preview.quarantineToken)
        } catch (cause) {
          blocked++
          if (items.length !== 1 || !cause || typeof cause !== 'object' || !('code' in cause)) continue
          if (cause.code === 'ATTACHMENT_TRASH_IN_USE') singleFailure = 'in-use'
          else if (cause.code === 'ATTACHMENT_TRASH_STALE' || cause.code === 'ATTACHMENT_TRASH_REFERENCES_UNVERIFIED') singleFailure = 'index-unverified'
          else if (cause.code === 'ATTACHMENT_TRASH_CONFLICT') singleFailure = 'storage-unavailable'
          else if (cause.code === 'ATTACHMENT_REFERENCES_UNAVAILABLE' || cause.code === 'ATTACHMENT_CATALOG_UNAVAILABLE') singleFailure = 'index-refresh-failed'
          continue
        }
        if (disposed || controller.signal.aborted) return
        moved++
        onMoved(entry.item)
      }
      if (disposed) return
      toast[blocked ? 'error' : 'success'](singleFailure ? t(`attachments.trash.reason.${singleFailure}`) : t('attachments.library.cleanup_result', { moved, blocked }))
      await refreshList()
    } finally {
      busy.value = false
      checking.value = false
    }
  }


  onBeforeUnmount(() => {
    disposed = true
    cleanupController?.abort()
    cancelConfirm?.()
  })

  return { busy, checking, error, result, recycle }
}
