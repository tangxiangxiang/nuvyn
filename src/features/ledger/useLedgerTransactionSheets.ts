import { computed, ref, shallowRef, watch } from 'vue'
import type { LedgerTransactionDto } from '../../../shared/ledgerProtocol'
import { useAuth } from '../../composables/useAuth'
import { useLedgerStore } from './ledgerStore'
import type { LedgerTransactionPrefill } from './transactionPrefill'

export function useLedgerTransactionSheets() {
  const store = useLedgerStore()
  const { user } = useAuth()
  const transactionSheetOpen = ref(false)
  const detailOpen = ref(false)
  const selectedTransaction = shallowRef<LedgerTransactionDto | null>(null)
  const prefill = shallowRef<LedgerTransactionPrefill | null>(null)
  const handoffPending = computed(() => prefill.value !== null && !transactionSheetOpen.value)

  function openTransactionSheet(): void {
    if (transactionSheetOpen.value || detailOpen.value || handoffPending.value || store.hasUnresolvedCreate.value) return
    prefill.value = null
    transactionSheetOpen.value = true
  }

  function closeTransactionSheet(): void {
    transactionSheetOpen.value = false
    prefill.value = null
  }

  function inspectTransaction(transaction: LedgerTransactionDto): void {
    if (transactionSheetOpen.value || handoffPending.value || store.recoveryGateVisible.value || store.hasUnresolvedCreate.value) return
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
    closeTransactionSheet()
    detailOpen.value = false
    selectedTransaction.value = null
  }

  watch([() => user.value?.id, () => user.value?.username], () => {
    if (prefill.value) closeTransactionSheet()
    detailOpen.value = false
    selectedTransaction.value = null
  }, { flush: 'sync' })
  watch(store.recoveryGateVisible, (visible) => {
    if (visible) resetTransactionSheets()
  }, { flush: 'sync' })

  return {
    transactionSheetOpen, detailOpen, selectedTransaction, prefill, handoffPending,
    openTransactionSheet, closeTransactionSheet, inspectTransaction, repeatTransaction,
    finishTransactionDetailLeave, resetTransactionSheets,
  }
}
