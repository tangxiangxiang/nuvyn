<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { noteDocumentUrl } from '../../lib/note-route'
import CommandPalette from '../vault/CommandPalette.vue'
import { createDocumentSearchProvider, type SearchResult } from '../../lib/searchResults'
import { documentSearchSource } from '../../lib/documentSearchSource'
import { boardMetadataSource } from '../../features/board/boardMetadataSource'
import { createBoardSearchProvider, type BoardSearchPayload } from '../../features/board/searchProvider'
import { isNuvynShortcutBlocked } from '../../lib/keyboard'
import { workspaceKindForPath, type WorkspaceKind } from '../../lib/workspace'
import { clearSearchReveal, requestSearchReveal } from '../../composables/useSearchReveal'
import {
  clearBoardSearchReveal,
  consumeBoardSearchReveal,
  requestBoardSearchReveal,
} from '../../features/board/boardSearchReveal'
import { clearLinkNavigation } from '../../composables/useLinkNavigation'
import { subscribeDiaryTeardown, useDiaryAccessSession } from '../../composables/diary/useDiaryAccessSession'
import { clearDiarySearchOpen, requestDiaryEventSearchOpen, requestDiarySearchOpen, requestDiaryTaskSearchOpen } from '../../composables/diary/useDiarySearchNavigation'
import { createDiarySearchProvider, type DiarySearchPayload } from '../../features/diary/diarySearchProvider'
import { createDiaryEventSearchProvider, type DiaryEventSearchPayload } from '../../features/diary/diaryEventSearchProvider'
import { createDiaryTaskSearchProvider, type DiaryTaskSearchPayload } from '../../features/diary/diaryTaskSearchProvider'

const router = useRouter()
const route = useRoute()
const paletteRef = ref<InstanceType<typeof CommandPalette> | null>(null)
const diaryAccess = useDiaryAccessSession()
const documentProvider = createDocumentSearchProvider(documentSearchSource)
const boardProvider = createBoardSearchProvider()
const diaryProvider = createDiarySearchProvider()
const diaryEventProvider = createDiaryEventSearchProvider()
const diaryTaskProvider = createDiaryTaskSearchProvider()
const workspaceKind = computed<WorkspaceKind>(() => (
  route.meta.workspaceKind !== undefined
    ? route.meta.workspaceKind
    : workspaceKindForPath(route.path)
))
const providers = computed(() => {
  if (workspaceKind.value === 'board') return [boardProvider]
  if (workspaceKind.value === 'vault') return [documentProvider]
  if (workspaceKind.value === 'diary' && diaryAccess.isUnlocked.value) return [diaryProvider, diaryEventProvider, diaryTaskProvider]
  return []
})
const canOpen = computed(() => (
  route.meta.workspace === true
  && route.meta.homeWorkspace !== true
  && (route.meta.chromeStyle !== 'immersive' || workspaceKind.value === 'board')
  && workspaceKind.value !== 'ledger'
))

function show(): void {
  if (!canOpen.value) return
  paletteRef.value?.show()
}

function hide(): void {
  paletteRef.value?.hide()
}

watch(canOpen, (allowed) => {
  if (!allowed) hide()
})

watch([workspaceKind, diaryAccess.isUnlocked], ([kind, unlocked], [previousKind]) => {
  if (previousKind === 'board' && kind !== 'board') clearBoardSearchReveal()
  if (kind !== 'diary' || !unlocked) {
    diaryProvider.clear?.()
    diaryEventProvider.clear?.()
    diaryTaskProvider.clear?.()
    if (kind === 'diary' || previousKind === 'diary') {
      clearDiarySearchOpen()
      hide()
    }
  }
}, { flush: 'sync' })

const stopDiaryTeardown = subscribeDiaryTeardown(() => {
  diaryProvider.clear?.()
  diaryEventProvider.clear?.()
  diaryTaskProvider.clear?.()
  if (workspaceKind.value === 'diary') {
    clearDiarySearchOpen()
    hide()
  }
})

function commit(result: SearchResult): void {
  if (result.type !== 'board') clearBoardSearchReveal()
  if (result.type === 'diary-day') {
    const payload = result.payload as Partial<DiarySearchPayload>
    if (!diaryAccess.isUnlocked.value || workspaceKind.value !== 'diary' || typeof payload.date !== 'string') {
      clearDiarySearchOpen()
      return
    }
    clearLinkNavigation()
    clearSearchReveal()
    requestDiarySearchOpen({
      date: payload.date,
      ...(typeof payload.entryId === 'string' ? { entryId: payload.entryId } : {}),
      ...(typeof payload.entryIndex === 'number' ? { entryIndex: payload.entryIndex } : {}),
    })
    return
  }
  if (result.type === 'diary-event') {
    const payload = result.payload as Partial<DiaryEventSearchPayload>
    if (!diaryAccess.isUnlocked.value || workspaceKind.value !== 'diary' || typeof payload.id !== 'string') {
      clearDiarySearchOpen()
      return
    }
    clearLinkNavigation()
    clearSearchReveal()
    requestDiaryEventSearchOpen({ eventId: payload.id, date: typeof payload.targetDate === 'string' ? payload.targetDate : null })
    return
  }
  if (result.type === 'diary-task') {
    const payload = result.payload as Partial<DiaryTaskSearchPayload>
    if (!diaryAccess.isUnlocked.value || workspaceKind.value !== 'diary' || typeof payload.id !== 'string') {
      clearDiarySearchOpen()
      return
    }
    clearLinkNavigation()
    clearSearchReveal()
    requestDiaryTaskSearchOpen(payload.kind === 'recurring' && typeof payload.seriesId === 'string'
      ? { seriesId: payload.seriesId, date: typeof payload.targetDate === 'string' ? payload.targetDate : null }
      : { taskId: payload.id, date: typeof payload.targetDate === 'string' ? payload.targetDate : null })
    return
  }
  if (result.type === 'file') {
    const payload = result.payload as { path?: unknown; documentId?: unknown; match?: unknown; bodyQuery?: unknown }
    const path = payload.path
    if (typeof path === 'string' && path.length > 0) {
      clearLinkNavigation()
      if (payload.match === 'body' && typeof payload.bodyQuery === 'string' && payload.bodyQuery.trim()) {
        requestSearchReveal({ path, text: payload.bodyQuery })
      } else {
        clearSearchReveal()
      }
      const state = { nuvynTabMode: 'preview' }
      const href = typeof payload.documentId === 'string' ? noteDocumentUrl(payload.documentId) : null
      void router.push(href ? { path: href, state } : { name: 'note-path', params: { pathMatch: path.split('/') }, state })
    }
    return
  }
  if (result.type === 'board') {
    clearSearchReveal()
    clearLinkNavigation()
    const payload = result.payload as Partial<BoardSearchPayload>
    const boardId = payload.boardId
    if (typeof boardId === 'string' && boardId.length > 0) {
      let revealRequestId: number | null = null
      if (payload.match === 'body'
        && typeof payload.elementId === 'string'
        && payload.elementId.length > 0
        && Number.isSafeInteger(payload.revision)
        && (payload.revision ?? -1) >= 0) {
        revealRequestId = requestBoardSearchReveal({
          boardId,
          elementId: payload.elementId,
          revision: payload.revision!,
        }).requestId
      } else {
        clearBoardSearchReveal()
      }
      void router.push({ name: 'board-editor', params: { boardId } }).then(() => {
        const currentBoardId = router.currentRoute.value.params.boardId
        const activeBoardId = Array.isArray(currentBoardId) ? currentBoardId[0] : currentBoardId
        if (revealRequestId !== null && activeBoardId !== boardId) consumeBoardSearchReveal(revealRequestId)
      }).catch(() => {
        if (revealRequestId !== null) consumeBoardSearchReveal(revealRequestId)
      })
    } else {
      clearBoardSearchReveal()
    }
  }
}

function onKeydown(event: KeyboardEvent): void {
  const modifier = event.metaKey || event.ctrlKey
  if (!isNuvynShortcutBlocked(event) && canOpen.value && modifier && event.key.toLowerCase() === 'p') {
    event.preventDefault()
    show()
  }
}

watch(boardMetadataSource.snapshot, () => {
  if (workspaceKind.value === 'board') void paletteRef.value?.refresh()
})
watch(documentSearchSource.snapshot, () => {
  if (workspaceKind.value === 'vault') void paletteRef.value?.refresh()
})

onMounted(() => document.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  stopDiaryTeardown()
  diaryProvider.clear?.()
  diaryEventProvider.clear?.()
  diaryTaskProvider.clear?.()
})

defineExpose({ show, hide })
</script>

<template>
  <CommandPalette
    ref="paletteRef"
    :providers="providers"
    :keyboard-shortcut="false"
    :allow-create="false"
    @commit="commit"
  />
</template>
