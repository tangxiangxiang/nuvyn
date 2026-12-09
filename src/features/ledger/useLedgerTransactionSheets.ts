import type { LedgerBookkeepingDraft } from '../../../shared/ledgerBookkeeping'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { LedgerTransactionDto } from '../../../shared/ledgerProtocol'
import { AppShellContextKey, type LedgerBookkeepingEntry } from '../../composables/appShellContext'
import { useAuth } from '../../composables/useAuth'
import { useLedgerStore } from './ledgerStore'
import type { LedgerTransactionPrefill } from './transactionPrefill'

export function useLedgerTransactionSheets(bookkeepingAllowed = () => true) {
  const store = useLedgerStore()
  const { user } = useAuth()
  const shellEntry = inject(AppShellContextKey, null)?.ledgerBookkeepingEntry
  const transactionSheetOpen = ref(false)
  const detailOpen = ref(false)
  const selectedTransaction = shallowRef<LedgerTransactionDto | null>(null)
  const prefill = shallowRef<LedgerTransactionPrefill | null>(null)
  const bookkeepingOpen = ref(false)
  const bookkeepingDraft = shallowRef<LedgerBookkeepingDraft | null>(null)
  const handoffPending = computed(() => prefill.value !== null && !transactionSheetOpen.value)

  let trigger: HTMLElement | null = null
  const canOpenBookkeeping = () => store.workspaceState.value === 'READY' && store.activeAccounts.value.length > 0
    && !store.recoveryGateVisible.value && !store.hasUnresolvedCreate.value
    && !transactionSheetOpen.value && !detailOpen.value && !handoffPending.value && bookkeepingAllowed()

  const entry: LedgerBookkeepingEntry = {
    canOpen: canOpenBookkeeping,
    isOpen: () => bookkeepingOpen.value,
    open(element) {
      if (bookkeepingOpen.value || shellEntry?.value !== entry || !canOpenBookkeeping()) return
      trigger = element
      bookkeepingOpen.value = true
    },
  }

  function closeBookkeeping(restoreFocus = true): void {
    if (!bookkeepingOpen.value) return
    bookkeepingOpen.value = false
    const opener = trigger
    trigger = null
    if (restoreFocus) void nextTick(() => {
      if (shellEntry?.value === entry && !bookkeepingOpen.value && !transactionSheetOpen.value
        && opener?.isConnected) opener.focus({ preventScroll: true })
    })
  }

  function finishBookkeeping(draft: LedgerBookkeepingDraft | null = null): void {
    if (!bookkeepingOpen.value) return
    if (!canOpenBookkeeping()) return closeBookkeeping(false)
    closeBookkeeping(false)
    openWithBookkeepingDraft(draft)
  }

  onMounted(() => { if (shellEntry) shellEntry.value = entry })
  onBeforeUnmount(() => {
    closeBookkeeping(false)
    if (shellEntry?.value === entry) shellEntry.value = null
  })
  watch(() => bookkeepingOpen.value && !canOpenBookkeeping(), blocked => {
    if (blocked) closeBookkeeping(false)
  }, { flush: 'sync' })

  function openTransactionSheet(): void {
    openWithBookkeepingDraft(null)
  }

  function openWithBookkeepingDraft(draft: LedgerBookkeepingDraft | null): void {
    if (bookkeepingOpen.value || transactionSheetOpen.value || detailOpen.value || handoffPending.value || store.hasUnresolvedCreate.value) return
    prefill.value = null
    bookkeepingDraft.value = draft
    transactionSheetOpen.value = true
  }

  function closeTransactionSheet(): void {
    transactionSheetOpen.value = false
    prefill.value = null
    bookkeepingDraft.value = null
  }

  function inspectTransaction(transaction: LedgerTransactionDto): void {
    if (bookkeepingOpen.value || transactionSheetOpen.value || handoffPending.value || store.recoveryGateVisible.value || store.hasUnresolvedCreate.value) return
    selectedTransaction.value = transaction
    detailOpen.value = true
  }

  function repeatTransaction(draft: LedgerTransactionPrefill): void {
    if (!detailOpen.value || transactionSheetOpen.value || store.hasUnresolvedCreate.value) return
    prefill.value = draft
    detailOpen.value = false
  }

  function finishTransactionDetailLeave(): void {
    if (detailOpen.value) return
    selectedTransaction.value = null
    if (!handoffPending.value) return
    if (!store.settings.value || store.hasUnresolvedCreate.value) {
      closeTransactionSheet()
      return
    }
    transactionSheetOpen.value = true
  }

  function resetTransactionSheets(): void {
    closeBookkeeping(false)
    closeTransactionSheet()
    detailOpen.value = false
    selectedTransaction.value = null
  }

  watch([() => user.value?.id, () => user.value?.username], () => {
    closeBookkeeping(false)
    if (prefill.value || bookkeepingDraft.value) closeTransactionSheet()
    detailOpen.value = false
    selectedTransaction.value = null
  }, { flush: 'sync' })
  watch(store.recoveryGateVisible, (visible) => {
    if (visible) resetTransactionSheets()
  }, { flush: 'sync' })

  return {
    transactionSheetOpen, detailOpen, selectedTransaction, prefill, bookkeepingDraft, handoffPending,
    bookkeepingOpen, closeBookkeeping, finishBookkeeping,
    openTransactionSheet, closeTransactionSheet, inspectTransaction, repeatTransaction,
    finishTransactionDetailLeave, resetTransactionSheets,
  }
}
