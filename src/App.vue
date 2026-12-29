<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch, watchEffect } from 'vue'
import { NButton } from 'naive-ui'
import { useMediaQuery } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { noteDocumentUrl } from './lib/note-route'
import NavBar from './components/NavBar.vue'
import AiPanel from './components/vault/AiPanel.vue'
import GlobalSearchHost from './components/search/GlobalSearchHost.vue'
import ToastHost from './components/ToastHost.vue'
import ConfirmHost from './components/ConfirmHost.vue'
import PromptHost from './components/PromptHost.vue'
import SettingsModal from './components/vault/SettingsModal.vue'
import LedgerBudgetSettingsDialog from './components/ledger/LedgerBudgetSettingsDialog.vue'
import { VaultViewModeKey, type VaultViewMode } from './composables/vault/viewMode'
import { useAuth } from './composables/useAuth'
import { shouldShowNormalChrome } from './lib/auth-chrome'
import { useI18n } from './composables/useI18n'
import { ensureVaultIdentity, getVaultIdentityState } from './lib/vault-identity'
import { useToast } from './composables/useToast'
import { useScopeFilter } from './composables/vault/useScopeFilter'
import { useZenMode } from './composables/vault/useZenMode'
import { createZenModeChord } from './views/zenModeChord'
import { createGoBackChord, goBackInWorkspace } from './features/shortcuts/goBack'
import { useDiaryAccessSession } from './composables/diary/useDiaryAccessSession'
import { DiaryAccessContextKey } from './composables/diary/diaryAccessContext'
import { AppShellContextKey, type LedgerBookkeepingEntry, type NoteAiContextBridge } from './composables/appShellContext'
import DiaryAnalysisExportDialog from './components/diary/DiaryAnalysisExportDialog.vue'
import DiaryAccessDialog from './components/diary/DiaryAccessDialog.vue'
import type { ScopeKey } from '../shared/scopeProtocol'
import { boardMaterialSource } from './features/board/boardMaterialSource'
import { boardMetadataSource } from './features/board/boardMetadataSource'
import { documentSearchSource } from './lib/documentSearchSource'
import { clearSearchReveal, consumeSearchReveal, requestSearchReveal } from './composables/useSearchReveal'
import { clearLinkNavigation } from './composables/useLinkNavigation'
import { workspacePhoneRouteQuery, workspaceKindForPath, type ChromeStyle, type WorkspaceKind } from './lib/workspace'
import { createLedgerAnalysisExportCommand } from './features/ledger/ledgerAnalysisExport'
import { preventNativePullRefresh } from './lib/preventNativePullRefresh'
import { createIndexedDbBoardCheckpointStore } from './features/board/checkpointStore'
import { NUVYN_BROWSER_STORAGE_KEYS, ownerScopedStorageKey, readStorageKey, writeStorageKey, removeRetiredWorkspacePreference } from './technicalNamespace'
import { resetLegacyAiHistory } from './composables/vault/useAiHistory'
import type { IntegrityIssue } from '../shared/knowledgeIntegrity'
import type { AttachmentReference } from '../shared/attachmentProtocol'

const route = useRoute()
const router = useRouter()
const initialRouteReady = ref(false)
void router.isReady().then(
  () => { initialRouteReady.value = true },
  () => { initialRouteReady.value = true },
)
const auth = useAuth()
watch(auth.user, owner => { if (owner) removeRetiredWorkspacePreference(owner) }, { immediate: true })
const phoneWorkspace = useMediaQuery(workspacePhoneRouteQuery)
const desktopRouteBlocked = computed(() => route.meta.desktopOnly === true && phoneWorkspace.value)
watch(desktopRouteBlocked, (blocked) => {
  if (blocked && auth.state.value === 'authenticated') {
    void router.replace({ name: 'home' })
  }
}, { flush: 'post' })
const vaultIdentity = getVaultIdentityState()
const { t } = useI18n()
const toast = useToast()
const diaryAccess = useDiaryAccessSession()
const { active: zenModeActive, enter: enterZenMode, exit: exitZenMode } = useZenMode()
const { activeScope, selectScope, diaryScopeRestorePending, settleDiaryScopeRestore } = useScopeFilter()
watch(activeScope, (scope) => {
  if (scope === 'diary') {
    if (route.meta.workspaceKind === 'vault') void router.replace({ name: 'diary' })
    selectScope('note')
  }
}, { flush: 'post' })
const settingsRequestTick = ref(0)
const ledgerBudgetSettingsOpen = ref(false)
const ledgerBudgetRevision = ref(0)
function notifyLedgerBudgetSaved(): void { ledgerBudgetRevision.value += 1 }

function openLedgerBudgetSettings(): void {
  if (auth.state.value === 'authenticated' && auth.transitionKind.value === null && route.meta.workspace) {
    ledgerBudgetSettingsOpen.value = true
  }
}

watch([() => route.fullPath, () => auth.state.value, () => auth.user.value?.id, () => auth.transitionKind.value], () => {
  ledgerBudgetSettingsOpen.value = false
}, { flush: 'sync' })

const noteTabletImageCommand = ref<(() => void) | null>(null)
const ledgerSettingsOpen = ref(false)
const diarySettingsOpen = ref(false)
const boardSettingsOpen = ref(false)
const homeSettingsOpen = ref(false)
const ledgerSettingsInitialSection = ref<'ledger-exchange'>()
// Consume legacy one-shot bookmarks without navigating out of Settings on
// normal opens. An import bookmark opens the single embedded workspace.
watch([initialRouteReady, () => route.fullPath, () => auth.state.value, () => auth.transitionKind.value], async ([ready]) => {
  const importSettings = route.query.importSettings === '1'
  const budgetSettings = route.query.budgetSettings === '1'
  if (!ready || route.name !== 'ledger' || (!importSettings && !budgetSettings)
    || auth.state.value !== 'authenticated' || auth.transitionKind.value !== null) return
  const owner = auth.user.value?.id
  const query = { ...route.query }
  delete query.budgetSettings
  delete query.importSettings
  const target = { name: 'ledger', query, hash: route.hash }
  const expected = router.resolve(target).fullPath
  const failure = await router.replace(target)
  if (failure || route.fullPath !== expected || auth.user.value?.id !== owner || auth.transitionKind.value !== null) return
  if (importSettings) {
    ledgerSettingsInitialSection.value = 'ledger-exchange'
    ledgerSettingsOpen.value = true
  } else openLedgerBudgetSettings()
}, { immediate: true })
const ledgerAnalysisExportCommand = ref<(() => Promise<void>) | null>(null)
const vaultScopeChangeCommand = ref<((scope: 'note' | 'diary') => Promise<boolean>) | null>(null)
const diaryViewToggleCommand = ref<((mode: 'diary' | 'events' | 'tasks') => void) | null>(null)
const diaryViewMode = ref<'diary' | 'events' | 'tasks'>('diary')
const ledgerFinanceCalendarMonth = ref<string | null>(null)
const ledgerFinanceCalendarNavigationGuard = ref<(() => Promise<boolean>) | null>(null)
const zenModeBrandEntry = ref<{ canEnter: () => boolean; enter: () => boolean } | null>(null)
const noteSpeechReadAllCommand = ref<(() => void) | null>(null)
const noteSpeechReadSelectionCommand = ref<(() => void) | null>(null)
const zenModeBrandTransitioning = ref(false)
const globalSearchHost = ref<{ show: () => void } | null>(null)
const globalAiOpen = ref(false)
const ledgerBookkeepingEntry = shallowRef<LedgerBookkeepingEntry | null>(null)
const noteAiContext = ref<NoteAiContextBridge | null>(null)
const boardRecoveryStore = createIndexedDbBoardCheckpointStore()

function registerNoteAiContext(context: NoteAiContextBridge): () => void {
  noteAiContext.value = context
  return () => {
    if (noteAiContext.value === context) noteAiContext.value = null
  }
}

function toggleGlobalAi(): void {
  if (workspaceKind.value !== 'vault') return
  globalAiOpen.value = !globalAiOpen.value
}

function closeGlobalAi(): void {
  if (!globalAiOpen.value) return
  globalAiOpen.value = false
  void nextTick(() => {
    document.querySelector<HTMLElement>('[data-testid="global-ai-trigger"]')
      ?.focus({ preventScroll: true })
  })
}

function requestSettings(): void {
  settingsRequestTick.value += 1
  if (route.path === '/ledger' || route.path.startsWith('/ledger/')) {
    if (!ledgerSettingsOpen.value) ledgerSettingsInitialSection.value = undefined
    ledgerSettingsOpen.value = true
  }
  else if (route.path === '/diary' || route.path.startsWith('/diary/')) diarySettingsOpen.value = true
  else if (isBoardHomeRoute.value) boardSettingsOpen.value = true
  else if (isHomeRoute.value) homeSettingsOpen.value = true
}

function closeWorkspaceSettings(): void {
  ledgerSettingsOpen.value = false
  ledgerSettingsInitialSection.value = undefined
  diarySettingsOpen.value = false
  boardSettingsOpen.value = false
  homeSettingsOpen.value = false
}

function navigateToAttachmentReference(reference: AttachmentReference, destination: 'owner' | 'source' = 'owner'): void {
  closeWorkspaceSettings()
  void nextTick(() => {
    if (reference.owner.kind === 'note') {
      const path = destination === 'source' && reference.sourcePath && reference.navigable
        ? reference.sourcePath.replace(/\.md$/iu, '')
        : reference.owner.id
      void router.push({ name: 'note-path', params: { pathMatch: path.split('/') } })
      return
    }
    void router.push({ name: 'board-editor', params: { boardId: reference.owner.id } })
  })
}

async function navigateToIntegrityReference(source: IntegrityIssue['source']): Promise<void> {
  closeWorkspaceSettings()
  clearLinkNavigation()
  setViewMode('edit')
  const intent = requestSearchReveal({ path: source.path, text: source.raw, integritySource: source })
  try {
    const href = noteDocumentUrl(source.documentId)
    const failure = await router.push(href ?? { name: 'note-path', params: { pathMatch: source.path.split('/') } })
    if (failure) consumeSearchReveal(intent.id)
  } catch {
    consumeSearchReveal(intent.id)
  }
}

function onOpenSearch(): void {
  globalSearchHost.value?.show()
}

provide(AppShellContextKey, {
  settingsRequestTick,
  openLedgerBudgetSettings,
  ledgerBudgetRevision,
  notifyLedgerBudgetSaved,
  globalAiOpen,
  toggleGlobalAi,
  closeGlobalAi,
  ledgerBookkeepingEntry,
  noteAiContext,
  registerNoteAiContext,
  noteTabletImageCommand,
  ledgerAnalysisExportCommand,
  vaultScopeChangeCommand,
  diaryViewToggleCommand,
  diaryViewMode,
  ledgerFinanceCalendarMonth,
  ledgerFinanceCalendarNavigationGuard,
  zenModeBrandEntry,
  noteSpeechReadAllCommand,
  noteSpeechReadSelectionCommand,
  zenModeBrandTransitioning,
  openGlobalSearch: onOpenSearch,
})

const workspaceKind = computed<WorkspaceKind>(() => (
  route.meta.workspaceKind !== undefined
    ? route.meta.workspaceKind
    : workspaceKindForPath(route.path)
))
const chromeStyle = computed<ChromeStyle>(() => route.meta.chromeStyle ?? 'workspace')
const requiresVaultIdentity = computed(() => (
  route.meta.workspace === true && route.meta.requiresVaultIdentity !== false
))
/* Vault and Ledger routes both use the compact workspace navbar. Board Home
   joins that chrome, while the Board editor placeholder is intentionally
   immersive and owns no global workspace bar. */
const isVaultRoute = computed(() => (
  workspaceKind.value === 'vault'
  && auth.state.value === 'authenticated'
  && vaultIdentity.state.value === 'ready'
))
watch(isVaultRoute, (isVault) => {
  if (!isVault) noteAiContext.value = null
}, { flush: 'sync' })
const isDiaryRoute = computed(() => workspaceKind.value === 'diary')
const diaryAnalysisExportOpen = ref(false)
const canExportDiary = computed(() => isDiaryRoute.value && diaryAccess.isUnlocked.value
  && auth.state.value === 'authenticated' && auth.transitionKind.value === null)
function openDiaryAnalysisExport(): void {
  if (canExportDiary.value) diaryAnalysisExportOpen.value = true
}
watch([canExportDiary, () => auth.user.value?.username], () => {
  diaryAnalysisExportOpen.value = false
}, { flush: 'sync' })
const isLedgerRoute = computed(() => workspaceKind.value === 'ledger')
watch(isDiaryRoute, (isDiary) => {
  if (!isDiary) diarySettingsOpen.value = false
}, { flush: 'sync' })
const isBoardHomeRoute = computed(() => route.name === 'board' || route.name === 'board-folder')
watch(isBoardHomeRoute, (isBoardHome) => {
  if (!isBoardHome) boardSettingsOpen.value = false
}, { flush: 'sync' })
const isHomeRoute = computed(() => route.meta.homeWorkspace === true && !desktopRouteBlocked.value)
watch(isHomeRoute, (isHome) => {
  if (!isHome) homeSettingsOpen.value = false
}, { flush: 'sync' })
const usesWorkspacePullRefresh = computed(() => isLedgerRoute.value || isBoardHomeRoute.value || workspaceKind.value === 'diary')
const ledgerZenEligible = computed(() => (
  isLedgerRoute.value
  && auth.state.value === 'authenticated'
  && chromeStyle.value === 'workspace'
  && !ledgerSettingsOpen.value
  && !ledgerBudgetSettingsOpen.value
  && !ledgerBookkeepingEntry.value?.isOpen()
))
const ledgerZenActive = computed(() => ledgerZenEligible.value && zenModeActive.value)
const zenModeOwnsChrome = computed(() => zenModeActive.value && (isVaultRoute.value || ledgerZenEligible.value))

// VaultView continues to own document Zen. Ledger's simpler Zen is owned by
// the App shell because Ledger has no editor/document lifecycle to manage.
const ledgerZenBrandEntry = {
  canEnter: () => ledgerZenEligible.value,
  enter: () => {
    if (!ledgerZenEligible.value) return false
    enterZenMode()
    return true
  },
}
watch(isLedgerRoute, (ledger) => {
  if (ledger) zenModeBrandEntry.value = ledgerZenBrandEntry
  else if (zenModeBrandEntry.value === ledgerZenBrandEntry) zenModeBrandEntry.value = null
}, { immediate: true, flush: 'sync' })

watch(workspaceKind, (kind, previous) => {
  if (kind !== 'vault' && kind !== 'ledger') globalAiOpen.value = false
  // Do not carry a Vault document's Zen state into Ledger or vice versa.
  if (kind !== previous) {
    exitZenMode()
    zenModeBrandTransitioning.value = false
  }
}, { flush: 'sync' })
watch([isVaultRoute, ledgerZenEligible], ([vault, ledger]) => {
  if (!vault && !ledger) {
    exitZenMode()
    zenModeBrandTransitioning.value = false
  }
}, { flush: 'sync' })
watch(() => route.fullPath, (next, previous) => {
  // Navigating between Ledger screens exits the temporary presentation.
  if (next !== previous && isLedgerRoute.value && zenModeActive.value) exitZenMode()
}, { flush: 'sync' })

const ledgerZenChord = createZenModeChord({
  canToggle: () => ledgerZenEligible.value,
  isActive: () => ledgerZenActive.value,
  isBlocked: () => Boolean(document.querySelector(
    '[role="dialog"], [role="menu"], [aria-modal="true"], .n-modal-mask, .n-drawer-mask',
  )),
  toggle: () => {
    if (ledgerZenActive.value) exitZenMode()
    else if (ledgerZenEligible.value) enterZenMode()
  },
  exit: exitZenMode,
})
watch(ledgerZenEligible, (eligible) => {
  if (!eligible) ledgerZenChord.reset()
}, { flush: 'sync' })
onMounted(() => window.addEventListener('keydown', ledgerZenChord.onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', ledgerZenChord.onKeydown)
  ledgerZenChord.dispose()
})
// Board's immersive editor uses the same command but owns its readiness
// and canvas-specific leave guard. All other workspaces use this shell binding.
const goBackChord = createGoBackChord({
  canGoBack: () => initialRouteReady.value && auth.state.value === 'authenticated'
    && auth.transitionKind.value === null && route.meta.workspace === true && !route.meta.immersive,
  goBack: () => goBackInWorkspace(router, '/', phoneWorkspace.value),
})
watch([() => route.fullPath, () => auth.state.value, () => auth.transitionKind.value], goBackChord.reset, { flush: 'sync' })
onMounted(() => {
  window.addEventListener('keydown', goBackChord.onKeydown, true)
  window.addEventListener('blur', goBackChord.reset)
})
onBeforeUnmount(() => {
  goBackChord.reset()
  window.removeEventListener('keydown', goBackChord.onKeydown, true)
  window.removeEventListener('blur', goBackChord.reset)
})
// Ledger's sibling routes have no shared view owner. Keep one module command
// across them, and invalidate it when leaving Ledger or changing auth owner.
watch([isLedgerRoute, () => auth.state.value, () => auth.user.value?.username ?? null], ([isLedger, authState], _previous, onCleanup) => {
  if (!isLedger || authState !== 'authenticated') {
    ledgerAnalysisExportCommand.value = null
    return
  }
  let current = true
  const command = createLedgerAnalysisExportCommand(
    () => current,
    () => toast.error('账本分析数据导出失败，请稍后重试。'),
  )
  ledgerAnalysisExportCommand.value = command
  onCleanup(() => {
    current = false
    if (ledgerAnalysisExportCommand.value === command) ledgerAnalysisExportCommand.value = null
  })
}, { immediate: true, flush: 'sync' })
const isWorkspaceChrome = computed(() => (
  auth.state.value === 'authenticated'
  && (workspaceKind.value !== null || route.meta.homeWorkspace === true)
  && chromeStyle.value === 'workspace'
))
const isImmersive = computed(() => chromeStyle.value === 'immersive')
const isPublicDevPreview = computed(() => route.meta.publicDevPreview === true)
// Do not mount a temporary Note workspace while a remembered Diary scope is
// waiting for authoritative authorization; that would flash and overwrite it.
const diaryScopeBootstrap = computed(() => (
  workspaceKind.value === 'vault'
  && auth.state.value === 'authenticated'
  && diaryScopeRestorePending.value
))
const showNormalChrome = computed(() => shouldShowNormalChrome(
  auth.state.value,
  route.meta.authPage === true,
  isPublicDevPreview.value,
  !requiresVaultIdentity.value || vaultIdentity.state.value === 'ready',
  initialRouteReady.value,
) && !isImmersive.value && !diaryScopeBootstrap.value)
const identityLoading = computed(() => auth.state.value === 'authenticated'
  && requiresVaultIdentity.value
  && (vaultIdentity.state.value === 'unknown' || vaultIdentity.state.value === 'loading'))
const identityFailure = computed(() => auth.state.value === 'authenticated'
  && requiresVaultIdentity.value
  && vaultIdentity.state.value === 'error')
const showRoutedContent = computed(() => initialRouteReady.value && !diaryScopeBootstrap.value
  && (isPublicDevPreview.value
    || (auth.state.value !== 'unknown'
      && (!route.meta.workspace || !requiresVaultIdentity.value || vaultIdentity.state.value === 'ready'))))

const globalAiPositionStorageKey = computed(() => {
  const owner = auth.user.value
  return owner ? ownerScopedStorageKey(NUVYN_BROWSER_STORAGE_KEYS.aiPanelPosition, owner) : null
})
const globalAiModelPreferenceStorageKey = computed(() => {
  const owner = auth.user.value
  return owner ? ownerScopedStorageKey(NUVYN_BROWSER_STORAGE_KEYS.aiModelProfile, owner) : null
})
let globalAiOwner: string | null = null
watch(
  [() => auth.state.value, () => auth.user.value?.id ?? null, () => auth.user.value?.username ?? null],
  ([state, id, username]) => {
    const nextOwner = state === 'authenticated' && id !== null && username !== null
      ? `${id}:${username}`
      : null
    if (nextOwner === globalAiOwner) return
    globalAiOwner = nextOwner
    ledgerFinanceCalendarMonth.value = null
    resetLegacyAiHistory()
    noteAiContext.value = null
    globalAiOpen.value = false
  },
  { immediate: true, flush: 'sync' },
)
const routeLoading = computed(() => !initialRouteReady.value)
const authLoading = computed(() => routeLoading.value || auth.hydrating.value || (auth.state.value === 'unknown' && !auth.hydrationError.value))
const authFailureMessage = computed(() => {
  return auth.hydrationError.value ? t('auth.unavailable') : ''
})
const bootstrapBusy = computed(() => authLoading.value || identityLoading.value || diaryScopeBootstrap.value)
const bootstrapFailure = computed(() => Boolean(authFailureMessage.value || identityFailure.value))
async function retryAuth(): Promise<void> {
  // A failed initial guard leaves currentRoute at START_LOCATION ('/').
  // The history still holds the requested path, query and fragment.
  const target = router.options.history.location
  const nextState = await auth.refreshStatus()
  if (nextState !== 'unknown' && router.options.history.location === target) await router.replace(target)
}
async function retryVaultIdentity(): Promise<void> {
  try {
    await ensureVaultIdentity()
    await router.replace(route.fullPath || '/note')
  } catch {
    // Keep the retry surface visible; the next click starts a new request.
  }
}

async function onLogout(): Promise<void> {
  if (auth.transitionKind.value) return
  try {
    const result = await auth.logout()
    if (result.status === 'logged-out') {
      if ('warning' in result) toast.info(t('auth.logout_revoke_unconfirmed'), 6000)
      await router.replace({ name: 'login' })
    }
  } catch {
    toast.error(t('auth.unavailable'))
  }
}

const diaryAccessOpen = ref(false)
const diaryAccessBusy = ref(false)
const diaryLockBusy = ref(false)
const diaryAccessError = ref('')
const diaryAccessMode = computed<'setup' | 'unlock'>(() => (
  diaryAccess.state.value === 'UNINITIALIZED' ? 'setup' : 'unlock'
))
let pendingAccess: Promise<boolean> | null = null
let resolveAccess: ((granted: boolean) => void) | null = null
let accessIntentGeneration = 0

async function requestDiaryAccess(): Promise<boolean> {
  if (diaryAccess.isUnlocked.value) return true
  if (pendingAccess) return pendingAccess
  const requestGeneration = accessIntentGeneration
  try {
    await diaryAccess.ensureStatus()
  } catch {
    toast.error(t('diary_access.unavailable'))
    return false
  }
  if (requestGeneration !== accessIntentGeneration || auth.state.value !== 'authenticated') return false
  if (diaryAccess.isUnlocked.value) return true
  diaryAccessError.value = ''
  diaryAccessOpen.value = true
  pendingAccess = new Promise<boolean>((resolve) => { resolveAccess = resolve })
  return pendingAccess
}

async function requestScopeChange(scope: ScopeKey): Promise<void> {
  if (scope === activeScope.value) return
  if (scope === 'diary') {
    if (!(await requestDiaryAccess())) return
    await router.push({ name: 'diary' })
    return
  }
  const scopeTransition = vaultScopeChangeCommand.value
  if (
    scope === 'note'
    && route.meta.workspaceKind === 'vault'
    && scopeTransition
  ) {
    await scopeTransition(scope)
    return
  }
  selectScope(scope)
}

function finishAccess(granted: boolean): void {
  accessIntentGeneration += 1
  diaryAccessOpen.value = false
  diaryAccessBusy.value = false
  diaryAccessError.value = ''
  const resolve = resolveAccess
  resolveAccess = null
  pendingAccess = null
  resolve?.(granted)
}

async function submitDiaryAccess(payload: { password: string; confirmPassword: string; rememberDevice: boolean }): Promise<void> {
  if (diaryAccessBusy.value) return
  if (diaryAccessMode.value === 'setup' && payload.password !== payload.confirmPassword) {
    diaryAccessError.value = t('auth.password_mismatch')
    return
  }
  diaryAccessBusy.value = true
  diaryAccessError.value = ''
  const requestGeneration = accessIntentGeneration
  try {
    if (diaryAccessMode.value === 'setup') await diaryAccess.setup(payload.password, payload.rememberDevice)
    else await diaryAccess.unlock(payload.password, payload.rememberDevice)
    if (requestGeneration !== accessIntentGeneration
      || auth.state.value !== 'authenticated'
      || !diaryAccess.isUnlocked.value) return
    finishAccess(true)
  } catch (error) {
    if (requestGeneration !== accessIntentGeneration || auth.state.value !== 'authenticated') return
    const code = (error as { code?: unknown } | null)?.code
    diaryAccessError.value = code === 'diary-access-invalid-password'
      ? t('diary_access.invalid_password')
      : t('diary_access.unavailable')
    diaryAccessBusy.value = false
  }
}

function cancelDiaryAccess(): void {
  if (diaryAccessBusy.value) return
  finishAccess(false)
}

async function lockDiary(): Promise<void> {
  if (diaryLockBusy.value || !diaryAccess.isUnlocked.value || diaryAccess.mode.value !== 'protected') return
  diaryLockBusy.value = true
  try {
    await diaryAccess.lock()
  } catch {
    toast.error(t('diary_access.unavailable'))
  } finally {
    diaryLockBusy.value = false
  }
}

provide(DiaryAccessContextKey, {
  session: diaryAccess,
  dialogOpen: diaryAccessOpen,
  requestAccess: requestDiaryAccess,
  requestScopeChange,
  lock: lockDiary,
})

watch(() => diaryAccess.state.value, (next) => {
  if (next !== 'UNLOCKED' && activeScope.value === 'diary') selectScope('note')
})

// Drop material publication rights before Vue unmounts the old workspace.
watch(
  [() => auth.state.value, () => auth.user.value?.id],
  ([state, id], [previousState, previousId]) => {
    if (previousState === 'authenticated'
      && (state !== 'authenticated' || (previousId != null && previousId !== id))) {
      boardMaterialSource.invalidate()
    }
  },
  { flush: 'sync' },
)

watch(() => auth.state.value, (next) => {
  if (next === 'authenticated') return
  // Recovery records are local, but Board ownership is authenticated. Clear
  // them at the session boundary so a later account cannot see another
  // account's checkpoint if a board identifier is ever reused.
  void boardRecoveryStore.clearAllRecovery().catch(() => {})
  boardMetadataSource.invalidate()
  documentSearchSource.invalidate()
  clearSearchReveal()
  clearLinkNavigation()
  if (pendingAccess) finishAccess(false)
  else accessIntentGeneration += 1
})

// Reconcile remembered Diary access when login is ready, including from Note
// and Ledger. Only a server-verified capability may restore a saved Diary
// navigation preference. A stale response cannot override newer auth state.
let diaryStartupGeneration = 0
watch(() => auth.state.value, (next) => {
  const request = ++diaryStartupGeneration
  if (next === 'unauthenticated' || next === 'setup-required') {
    settleDiaryScopeRestore(false)
    return
  }
  if (next !== 'authenticated') return
  void diaryAccess.ensureStatus().then((state) => {
    if (request === diaryStartupGeneration && auth.state.value === 'authenticated') {
      settleDiaryScopeRestore(state === 'UNLOCKED')
    }
  }).catch(() => {
    // A failed optional status check cannot authorize or block Note/Ledger.
    if (request === diaryStartupGeneration && auth.state.value === 'authenticated') {
      settleDiaryScopeRestore(false)
    }
  })
}, { immediate: true })

function recheckDiaryOnReturn(): void {
  if (document.visibilityState !== 'visible' || auth.state.value !== 'authenticated' || !diaryAccess.isUnlocked.value) return
  void diaryAccess.ensureStatus().catch(() => {
    // Network failures leave reconciliation available on the next focus or request.
  })
}

onMounted(() => {
  window.addEventListener('focus', recheckDiaryOnReturn)
  document.addEventListener('visibilitychange', recheckDiaryOnReturn)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', recheckDiaryOnReturn)
  document.removeEventListener('visibilitychange', recheckDiaryOnReturn)
})

// A persisted Diary scope is only a user preference, never permission to
// restore a Diary body. On a fresh browser process the capability is absent,
// so resolve the access status first and normalize the scope to note before
// VaultView can treat the persisted selection as an active Diary context.
let scopeBootstrapRequest = 0
watch(
  [() => auth.state.value, () => activeScope.value],
  ([authState, scope]) => {
    if (authState !== 'authenticated' || scope !== 'diary') return
    const request = ++scopeBootstrapRequest
    void diaryAccess.ensureStatus().then((next) => {
      if (request !== scopeBootstrapRequest || activeScope.value !== 'diary') return
      if (next !== 'UNLOCKED') selectScope('note')
    }).catch(() => {
      if (request === scopeBootstrapRequest && activeScope.value === 'diary') selectScope('note')
    })
  },
  { immediate: true },
)

/* The vault uses an internal scrollable surface (FileTree, Editor,
   Preview). It must NOT let the outer document scroll, otherwise
   two scrollbars fight and the page wobbles. Route-scoped classes keep
   workspace scrollbar treatments isolated. */
watchEffect(() => {
  const homeMode = route.name === 'home' && !desktopRouteBlocked.value && auth.state.value === 'authenticated'
  document.body.classList.toggle('home-mode', homeMode)
  document.documentElement.classList.toggle('home-mode', homeMode)
  document.body.classList.toggle('vault-mode', isVaultRoute.value)
  document.body.classList.toggle('diary-mode', isDiaryRoute.value)
  document.documentElement.classList.toggle('diary-mode', isDiaryRoute.value)
  document.body.classList.toggle('ledger-mode', isLedgerRoute.value)
  document.documentElement.classList.toggle('ledger-mode', isLedgerRoute.value)
  document.body.classList.toggle('board-mode', isBoardHomeRoute.value)
  document.documentElement.classList.toggle('board-mode', isBoardHomeRoute.value)
})

watch(usesWorkspacePullRefresh, (active, _previous, onCleanup) => {
  if (active) onCleanup(preventNativePullRefresh())
}, { immediate: true })

/* View mode for the vault (edit vs read). Persisted to localStorage so
   the user's preference survives reloads. Defaults to 'edit' — the
   current split-pane authoring experience. Provided globally so the
   NavBar (in the chrome) can toggle it and VaultView (in the router
   view) can react to it. */
const VIEW_MODE_KEY = NUVYN_BROWSER_STORAGE_KEYS.vaultViewMode

function readViewMode(): VaultViewMode {
  try {
    const raw = readStorageKey(VIEW_MODE_KEY)
    if (raw === 'read' || raw === 'edit') return raw
  } catch { /* private mode / storage blocked — fall through */ }
  return 'edit'
}

const viewMode = ref<VaultViewMode>(readViewMode())
function setViewMode(m: VaultViewMode) {
  viewMode.value = m
  writeStorageKey(VIEW_MODE_KEY, m)
}
function toggleViewMode() {
  setViewMode(viewMode.value === 'edit' ? 'read' : 'edit')
}
provide(VaultViewModeKey, { mode: viewMode, set: setViewMode, toggle: toggleViewMode })
</script>

<template>
  <NavBar
    v-if="showNormalChrome && (!zenModeOwnsChrome || zenModeBrandTransitioning)"
    :zen-mode-transitioning="zenModeBrandTransitioning"
    :workspace-kind="workspaceKind"
    :chrome-style="chromeStyle"
    :username="auth.user.value?.username"
    :logout-busy="auth.transitionKind.value === 'logout'"
    :diary-unlocked="diaryAccess.isUnlocked.value"
    :diary-lock-enabled="diaryAccess.mode.value === 'protected'"
    :diary-lock-busy="diaryLockBusy"
    @open-search="onOpenSearch"
    @open-diary-analysis-export="openDiaryAnalysisExport"
    @open-settings="requestSettings"
    @logout="onLogout"
    @lock-diary="lockDiary"
  />
  <!-- Preserve Note drafts/streams across workspaces without ever selecting the frozen Finance scope. -->
  <AiPanel
    v-if="auth.state.value === 'authenticated'"
    :key="globalAiPositionStorageKey ?? 'anonymous'"
    :open="globalAiOpen"
    :workspace-kind="isLedgerRoute ? null : workspaceKind"
    :position-storage-key="globalAiPositionStorageKey"
    :model-preference-storage-key="globalAiModelPreferenceStorageKey"
    @close="closeGlobalAi"
  />
  <SettingsModal
    v-if="auth.state.value === 'authenticated' && (isLedgerRoute || isDiaryRoute || isBoardHomeRoute || isHomeRoute)"
    :open="isLedgerRoute ? ledgerSettingsOpen : isDiaryRoute ? diarySettingsOpen : isBoardHomeRoute ? boardSettingsOpen : homeSettingsOpen"
    :initial-section="isLedgerRoute ? ledgerSettingsInitialSection : undefined"
    @close="closeWorkspaceSettings"
    @navigate-reference="navigateToAttachmentReference"
    @locate-integrity-reference="navigateToIntegrityReference"
  />
  <LedgerBudgetSettingsDialog v-if="auth.state.value === 'authenticated'" :open="ledgerBudgetSettingsOpen"
    @close="ledgerBudgetSettingsOpen = false" @saved="notifyLedgerBudgetSaved" />
  <section
    v-if="!showRoutedContent"
    :class="['auth-bootstrap-surface', { 'is-error': bootstrapFailure }]"
    :aria-busy="bootstrapBusy"
    aria-live="polite"
  >
    <div class="auth-bootstrap-card">
      <p v-if="authLoading" role="status">{{ t('auth.loading') }}</p>
      <template v-else-if="identityLoading">
        <p role="status">{{ t('auth.vault_identity_loading') }}</p>
      </template>
      <template v-else-if="identityFailure">
        <p role="alert">{{ t('auth.vault_identity_unavailable') }}</p>
        <NButton attr-type="button" @click="retryVaultIdentity">{{ t('auth.retry') }}</NButton>
      </template>
      <p v-else-if="diaryScopeBootstrap" role="status">{{ t('diary_access.working') }}</p>
      <template v-else>
        <p role="alert">{{ authFailureMessage }}</p>
        <NButton attr-type="button" @click="retryAuth">{{ t('auth.retry') }}</NButton>
      </template>
    </div>
  </section>
  <RouterView v-else v-slot="{ Component, route: r }">
    <!-- Do not key the wrapper on r.fullPath. The key on <main> caused
         VaultView to re-mount on every route change (e.g. /vault ->
         /vault/inbox/markdown-syntax), which reset the tabs ref to []
         and made multi-tab state impossible to keep. The component
         itself is keyed by the router, and re-mounting on every
         navigation is what we explicitly want to avoid. -->
    <main
      v-if="!desktopRouteBlocked"
      :class="['container', {
        'full-width': r.meta.fullWidth,
        'auth-page-shell': r.meta.authPage === true,
        'zen-mode-shell': isVaultRoute && zenModeActive,
      }]"
      :style="{ '--navbar-h': zenModeOwnsChrome ? '0px' : (showNormalChrome ? (isWorkspaceChrome ? '36px' : '56px') : '0px') }"
      :inert="auth.transitionKind.value !== null || undefined"
      :aria-busy="auth.transitionKind.value !== null || undefined"
    >
      <component :is="Component" @logout="onLogout" />
    </main>
  </RouterView>
  <GlobalSearchHost ref="globalSearchHost" />
  <ToastHost />
  <ConfirmHost />
  <PromptHost />
  <DiaryAnalysisExportDialog
    :open="diaryAnalysisExportOpen"
    :is-current="() => canExportDiary && diaryAnalysisExportOpen"
    @close="diaryAnalysisExportOpen = false"
  />
  <DiaryAccessDialog
    :open="diaryAccessOpen"
    :mode="diaryAccessMode"
    :busy="diaryAccessBusy"
    :error="diaryAccessError"
    @submit="submitDiaryAccess"
    @cancel="cancelDiaryAccess"
  />
</template>
