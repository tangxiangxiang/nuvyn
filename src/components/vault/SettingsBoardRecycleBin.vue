<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { NAlert, NButton, NIcon, NSpin } from 'naive-ui'
import { Artboard } from '@vicons/tabler'
import { BOARD_RECYCLE_BIN_RETENTION_MS } from '../../../shared/boardProtocol'
import { useConfirm } from '../../composables/useConfirm'
import { useI18n } from '../../composables/useI18n'
import { useToast } from '../../composables/useToast'
import { BoardApiError, boardAssetUrl, emptyBoardTrash, listTrashedBoards, purgeTrashedBoard, restoreTrashedBoard, type TrashedBoardMetadata } from '../../features/board/api'
import { boardFolderSource } from '../../features/board/boardFolderSource'
import { boardMetadataSource } from '../../features/board/boardMetadataSource'
import { captureAuthSessionGeneration } from '../../lib/auth-session'

type Action = { kind: 'restore' | 'purge'; board: TrashedBoardMetadata } | { kind: 'clear' }
const dayMs = 24 * 60 * 60_000
const retentionDays = BOARD_RECYCLE_BIN_RETENTION_MS / dayMs
const { locale, t } = useI18n()
const { confirmCancellable } = useConfirm()
const toast = useToast()
const boards = shallowRef<TrashedBoardMetadata[]>([])
const failedThumbnails = ref(new Set<string>())
const activeAction = shallowRef<Action>()
const loading = ref(true)
const loadFailed = ref(false)
const mutationError = ref<'failed' | 'changed'>()
const now = ref(Date.now())
const dates = computed(() => new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en', { dateStyle: 'medium' }))
let disposed = false
let loadRequest: AbortController | undefined
let timer: ReturnType<typeof setInterval> | undefined
let cancelConfirmation: (() => void) | undefined

async function load(): Promise<void> {
  if (disposed) return
  loadRequest?.abort()
  const request = new AbortController()
  const session = captureAuthSessionGeneration()
  const isCurrent = () => !request.signal.aborted && captureAuthSessionGeneration() === session
  loadRequest = request
  loading.value = true
  loadFailed.value = false
  try {
    const result = await listTrashedBoards(request.signal)
    if (!isCurrent()) return
    boards.value = result
    failedThumbnails.value.clear()
    now.value = Date.now()
  } catch {
    if (isCurrent()) loadFailed.value = true
  } finally {
    if (loadRequest === request) {
      loadRequest = undefined
      loading.value = false
    }
  }
}

function remaining(board: TrashedBoardMetadata): string {
  const days = Math.max(0, Math.ceil((board.deletedAt + BOARD_RECYCLE_BIN_RETENTION_MS - now.value) / dayMs))
  if (days === 0) return t('board.trash_expired')
  return days === 1 ? t('board.trash_one_day') : t('board.trash_remaining', { days })
}

function formatDeletedAt(deletedAt: number): string {
  const date = new Date(deletedAt)
  return Number.isFinite(date.getTime()) ? t('board.trash_deleted_on', { date: dates.value.format(date) }) : ''
}

function refreshActiveBoardLists(): void {
  // Do not reuse requests begun before the restore; their results may omit it.
  boardMetadataSource.invalidate()
  boardFolderSource.invalidate()
  void Promise.allSettled([boardMetadataSource.ensureLoaded(), boardFolderSource.ensureLoaded()])
}

async function mutate(action: Action): Promise<void> {
  if (activeAction.value || loading.value || loadFailed.value) return
  const confirmedBoards = (action.kind === 'clear' ? boards.value : [action.board]).map(({ id, deletedAt }) => ({ id, deletedAt }))
  activeAction.value = action
  mutationError.value = undefined
  const session = captureAuthSessionGeneration()
  const isSameSession = () => captureAuthSessionGeneration() === session
  try {
    if (action.kind !== 'restore') {
      const clear = action.kind === 'clear'
      const request = confirmCancellable(
        clear ? t('board.trash_clear_confirm') : t('board.trash_purge_confirm', { title: action.board.title }),
        t(clear ? 'board.trash_clear_detail' : 'board.trash_purge_detail'),
        { confirmLabel: t(clear ? 'board.trash_clear' : 'board.trash_purge'), cancelLabel: t('common.cancel'), destructive: true },
      )
      cancelConfirmation = request.cancel
      const confirmed = await request.promise
      cancelConfirmation = undefined
      if (!confirmed || disposed || !isSameSession()) return
    }
    let cleanupPending = false
    if (action.kind === 'clear') cleanupPending = (await emptyBoardTrash(confirmedBoards)).cleanupPending
    else {
      const { id, deletedAt } = confirmedBoards[0]!
      if (action.kind === 'restore') await restoreTrashedBoard(id, deletedAt)
      else cleanupPending = (await purgeTrashedBoard(id, deletedAt)).cleanupPending
    }
    if (!isSameSession()) return
    if (action.kind === 'restore') refreshActiveBoardLists()
    if (disposed) return
    const messages = { restore: 'board.trash_restored', purge: 'board.trash_purged', clear: 'board.trash_cleared' }
    if (cleanupPending) toast.info(t('board.trash_cleanup_pending'))
    else toast.success(t(messages[action.kind]))
    await load()
  } catch (error) {
    // A dropped response may still represent a committed change. Reload the
    // authoritative list before exposing actions again.
    if (!isSameSession()) return
    if (action.kind === 'restore') refreshActiveBoardLists()
    if (!disposed) {
      mutationError.value = error instanceof BoardApiError && error.code === 'BOARD_TRASH_CHANGED' ? 'changed' : 'failed'
      await load()
    }
  } finally {
    if (!disposed) activeAction.value = undefined
  }
}

onMounted(() => {
  void load()
  timer = setInterval(() => { now.value = Date.now() }, 60_000)
})
onBeforeUnmount(() => {
  disposed = true
  loadRequest?.abort()
  cancelConfirmation?.()
  clearInterval(timer)
})
</script>

<template>
  <section class="settings-section" aria-labelledby="settings-board-trash-title">
    <header class="settings-section-header">
      <div>
        <h3 id="settings-board-trash-title">{{ t('board.trash_title') }}</h3>
        <p>{{ t('board.trash_retention', { days: retentionDays }) }}</p>
      </div>
      <NButton
        size="small"
        quaternary
        :loading="activeAction?.kind === 'clear'"
        :disabled="loading || loadFailed || !!activeAction || !boards.length"
        @click="mutate({ kind: 'clear' })"
      >{{ t('board.trash_clear') }}</NButton>
    </header>
    <div class="settings-section-body" :aria-busy="loading">
      <NAlert v-if="mutationError" type="error">{{ t(mutationError === 'changed' ? 'board.trash_changed' : 'board.trash_operation_failed') }}</NAlert>
      <NSpin :show="loading">
        <div v-if="loadFailed" class="board-trash-load-error">
          <p role="alert">{{ t('board.trash_load_failed') }}</p>
          <NButton size="small" :disabled="loading" @click="load">{{ t('board.trash_retry') }}</NButton>
        </div>
        <ul v-else-if="boards.length" class="board-trash-list">
          <li v-for="board in boards" :key="board.id" class="board-trash-row">
            <div class="board-trash-summary">
              <span class="board-trash-thumbnail" aria-hidden="true">
                <img
                  v-if="board.thumbnailAssetId && !failedThumbnails.has(board.id)"
                  :src="boardAssetUrl(board.thumbnailAssetId)"
                  alt=""
                  loading="lazy"
                  @error="failedThumbnails.add(board.id)"
                >
                <NIcon v-else><Artboard /></NIcon>
              </span>
              <div class="board-trash-text">
                <strong>{{ board.title }}</strong>
                <span>{{ [formatDeletedAt(board.deletedAt), remaining(board)].filter(Boolean).join(' · ') }}</span>
              </div>
            </div>
            <div class="board-trash-actions">
              <NButton
                size="small"
                secondary
                :aria-label="t('board.trash_restore_label', { title: board.title })"
                :loading="activeAction?.kind === 'restore' && activeAction.board.id === board.id"
                :disabled="loading || !!activeAction"
                @click="mutate({ kind: 'restore', board })"
              >{{ t('board.trash_restore') }}</NButton>
              <NButton
                size="small"
                quaternary
                type="error"
                :aria-label="t('board.trash_purge_label', { title: board.title })"
                :loading="activeAction?.kind === 'purge' && activeAction.board.id === board.id"
                :disabled="loading || !!activeAction"
                @click="mutate({ kind: 'purge', board })"
              >{{ t('board.trash_purge') }}</NButton>
            </div>
          </li>
        </ul>
        <p v-else class="board-trash-empty" role="status">
          {{ t(loading ? 'board.trash_loading' : 'board.trash_empty') }}
        </p>
      </NSpin>
    </div>
  </section>
</template>

<style scoped>
.board-trash-list { margin: 0; padding: 0; list-style: none; }
.board-trash-row, .board-trash-summary, .board-trash-actions, .board-trash-load-error {
  display: flex;
  align-items: center;
  gap: 8px;
}
.board-trash-row { justify-content: space-between; gap: 10px 14px; padding: 10px 0; }
.board-trash-row + .board-trash-row { border-top: 1px solid var(--settings-border); }
.board-trash-summary, .board-trash-text { min-width: 0; }
.board-trash-text { display: grid; gap: 3px; overflow-wrap: anywhere; }
.board-trash-thumbnail {
  display: grid;
  place-items: center;
  flex: 0 0 46px;
  width: 46px;
  height: 36px;
  border-radius: 5px;
  overflow: hidden;
  background: var(--settings-card);
  color: var(--text-muted);
}
.board-trash-thumbnail img { display: block; width: 100%; height: 100%; object-fit: contain; }
.board-trash-text span, .board-trash-empty { font-size: .8rem; color: var(--text-muted); }
.board-trash-actions { flex: 0 0 auto; flex-wrap: wrap; }
.board-trash-load-error { flex-wrap: wrap; }

@media (max-width: 560px) {
  .board-trash-row { align-items: flex-start; flex-wrap: wrap; }
  .board-trash-actions { justify-content: flex-end; margin-inline-start: auto; }
}
</style>
