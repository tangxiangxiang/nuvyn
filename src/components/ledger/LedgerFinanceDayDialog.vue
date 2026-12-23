<script setup lang="ts">
import { ledgerTransactionName, ledgerTransferAccountFlow } from '../../../shared/ledgerTransactionText'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NIcon, NModal } from 'naive-ui'
import { ArrowUpRight } from '@vicons/tabler'
import type { LedgerFinanceCalendarDayDto, LedgerTransactionDto } from '../../../shared/ledgerProtocol'
import { listLedgerTransactions } from '../../features/ledger/api'
import { formatLedgerMoney } from '../../features/ledger/money'
import { ledgerTransactionDisplayMinor, ledgerTransactionPresentationKind } from '../../features/ledger/presentation'
import { instantFromLedgerDate, formatLedgerDateTime } from '../../features/ledger/time'
import { useLedgerStore } from '../../features/ledger/ledgerStore'
import { ledgerErrorMessage } from '../../features/ledger/ledgerErrors'
import { useI18n } from '../../composables/useI18n'

const props = defineProps<{
  open: boolean
  date: string | null
  summary: LedgerFinanceCalendarDayDto | null
  currency: string
  timezone: string
}>()
const emit = defineEmits<{
  close: []
  afterLeave: []
  inspect: [transaction: LedgerTransactionDto]
  viewInLedger: []
}>()

const store = useLedgerStore()
const { locale, t } = useI18n()
const transactions = ref<LedgerTransactionDto[]>([])
// A charge row is a presentation of the original logical repayment, not a transaction.
const rows = computed(() => transactions.value.flatMap((transaction): {
  transaction: LedgerTransactionDto
  chargeMinor?: number
  excluded?: boolean
}[] => {
  const bundle = transaction.type === 'transfer' && transaction.transferKind === 'repayment'
    ? transaction.bundle
    : undefined
  return bundle?.chargeMinor
    ? [{ transaction }, { transaction, chargeMinor: bundle.chargeMinor, excluded: !!bundle.chargeExcludedFromStatistics }]
    : [{ transaction }]
}))
const loading = ref(false)
const loadError = ref('')
let request: AbortController | null = null
let requestSerial = 0

const heading = computed(() => {
  if (!props.date) return ''
  const [year, month, day] = props.date.split('-').map(Number)
  return new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
  }).format(new Date(Date.UTC(year!, month! - 1, day!)))
})

function abortCurrentLoad(): void {
  request?.abort()
  request = null
  requestSerial += 1
}

async function loadTransactions(): Promise<void> {
  abortCurrentLoad()
  transactions.value = []
  loadError.value = ''
  const date = props.date
  if (!props.open || !date || !props.timezone) return

  const controller = new AbortController()
  request = controller
  const serial = requestSerial
  loading.value = true
  try {
    const from = instantFromLedgerDate(date, props.timezone, 'start')
    const to = instantFromLedgerDate(date, props.timezone, 'end')
    const rows: LedgerTransactionDto[] = []
    const limit = 200
    let revision: number | undefined
    let restarted = false
    let offset = 0
    let total = Number.POSITIVE_INFINITY
    while (rows.length < total) {
      const page = await listLedgerTransactions({ from, to, limit, offset, sortBy: 'occurredAt', sortDirection: 'asc' }, controller.signal)
      if (requestSerial !== serial || controller.signal.aborted) return
      if (offset && page.page.revision !== revision) {
        if (restarted) throw new Error('Ledger changed during pagination')
        restarted = true
        rows.length = 0
        offset = 0
        continue
      }
      revision = page.page.revision
      rows.push(...page.transactions)
      offset += page.transactions.length
      total = page.page.total ?? offset
      if (page.transactions.length === 0) break
    }
    if (requestSerial === serial && !controller.signal.aborted) transactions.value = rows
  } catch (error) {
    if (requestSerial === serial && !controller.signal.aborted) {
      loadError.value = ledgerErrorMessage(error, t('ledger.finance_calendar.day_error'))
    }
  } finally {
    if (requestSerial === serial) {
      loading.value = false
      request = null
    }
  }
}

watch(() => [props.open, props.date, props.timezone] as const, () => { void loadTransactions() }, { immediate: true })
onBeforeUnmount(abortCurrentLoad)

function transactionTypeLabel(transaction: LedgerTransactionDto): string {
  if (transaction.type === 'income') return t('ledger.finance_calendar.income')
  if (transaction.type === 'expense') return t('ledger.finance_calendar.expense')
  if (transaction.type === 'adjustment') return t('ledger.finance_calendar.adjustment')
  if (transaction.transferKind === 'repayment') return t('ledger.finance_calendar.repayment')
  return transaction.transferKind === 'withdrawal'
    ? t('ledger.finance_calendar.withdrawal')
    : t('ledger.finance_calendar.transfer')
}

function transactionTitle(transaction: LedgerTransactionDto): string {
  return ledgerTransactionName(transaction.type, transaction.type === 'adjustment' ? undefined : transaction.payee,
    transaction.type === 'income' || transaction.type === 'expense'
      ? store.categories.value.find((category) => category.id === transaction.categoryId)?.name || transactionTypeLabel(transaction) : '',
    transaction.type === 'transfer' ? transaction.transferKind : undefined, transactionTypeLabel(transaction))
}

function transactionDetail(transaction: LedgerTransactionDto, chargeOnly = false): string {
  if (transaction.type === 'income' || transaction.type === 'expense') {
    const account = store.accounts.value.find((item) => item.id === transaction.accountId)?.name
    const category = store.categories.value.find((item) => item.id === transaction.categoryId)?.name
    return [category, account, formatLedgerDateTime(transaction.occurredAt, props.timezone)].filter(Boolean).join(' · ')
  }
  if (transaction.type === 'transfer') {
    const from = store.accounts.value.find((item) => item.id === transaction.fromAccountId)?.name
    const to = store.accounts.value.find((item) => item.id === transaction.toAccountId)?.name
    return [chargeOnly ? from : (from && to ? ledgerTransferAccountFlow(from, to) : null), formatLedgerDateTime(transaction.occurredAt, props.timezone)].filter(Boolean).join(' · ')
  }
  const account = store.accounts.value.find((item) => item.id === transaction.accountId)?.name
  return [account, formatLedgerDateTime(transaction.occurredAt, props.timezone)].filter(Boolean).join(' · ')
}

function transactionAmount(transaction: LedgerTransactionDto): string {
  const amount = transaction.type === 'transfer'
    ? (transaction.transferKind === 'repayment' ? transaction.amountMinor : ledgerTransactionDisplayMinor(transaction))
    : transaction.amountMinor
  const sign = transaction.type === 'income' ? '+' : transaction.type === 'expense' ? '−' : ''
  return `${sign}${formatLedgerMoney(amount, props.currency)}`
}

function inspect(transaction: LedgerTransactionDto): void {
  emit('inspect', transaction)
}
</script>

<template>
  <NModal
    :show="open"
    preset="card"
    class="ledger-finance-day-dialog ledger-scroll-area"
    data-testid="ledger-finance-day-dialog"
    :title="heading"
    :style="{ width: 'min(560px, calc(100vw - 24px))' }"
    :bordered="false"
    :mask-closable="true"
    :close-on-esc="true"
    :auto-focus="true"
    :trap-focus="true"
    :aria-label="heading"
    @update:show="visible => !visible && emit('close')"
    @after-leave="emit('afterLeave')"
  >
    <div class="ledger-finance-day-content">
      <div v-if="summary" class="ledger-finance-day-summary" data-testid="ledger-finance-day-summary">
        <div class="is-income"><span>{{ t('ledger.finance_calendar.income') }}</span><strong>{{ formatLedgerMoney(summary.incomeMinor, currency) }}</strong></div>
        <div class="is-expense"><span>{{ t('ledger.finance_calendar.expense') }}</span><strong>{{ formatLedgerMoney(summary.expenseMinor, currency) }}</strong></div>
        <div class="is-repayment"><span>{{ t('ledger.finance_calendar.repayment') }}</span><strong>{{ formatLedgerMoney(summary.repaymentMinor, currency) }}</strong></div>
      </div>

      <div class="ledger-finance-day-list-heading">
        <h3>{{ t('ledger.finance_calendar.transactions') }}</h3>
        <span v-if="!loading && !loadError">{{ rows.length }}</span>
      </div>
      <div v-if="loading" class="ledger-finance-day-state" role="status">{{ t('ledger.finance_calendar.loading') }}</div>
      <div v-else-if="loadError" class="ledger-finance-day-state is-error" role="alert">{{ loadError }}</div>
      <div v-else-if="rows.length" class="ledger-finance-day-transactions">
        <button
          v-for="{ transaction, chargeMinor, excluded } in rows"
          :key="chargeMinor === undefined ? transaction.id : `${transaction.id}:repayment-charge`"
          type="button"
          class="ledger-finance-day-transaction"
          :class="{ 'is-statistics-excluded': excluded ?? transaction.excludedFromStatistics }"
          :data-transaction-id="transaction.id"
          :data-repayment-charge="chargeMinor === undefined ? undefined : 'true'"
          @click="inspect(transaction)"
        >
          <span class="ledger-finance-day-transaction-copy">
            <strong>{{ chargeMinor === undefined
              ? transactionTitle(transaction)
              : t(chargeMinor > 0 ? 'ledger.finance_calendar.repayment_interest' : 'ledger.finance_calendar.repayment_discount') }}</strong>
            <small>{{ transaction.type === 'transfer' && transaction.transferKind === 'repayment' && chargeMinor === undefined ? t('ledger.finance_calendar.repayment_principal') : transactionTypeLabel(transaction) }} · {{ transactionDetail(transaction, chargeMinor !== undefined) }}</small>
          </span>
          <span class="ledger-finance-day-transaction-amount" :class="chargeMinor === undefined ? `is-${ledgerTransactionPresentationKind(transaction)}` : 'is-expense'">{{
            chargeMinor === undefined
              ? transactionAmount(transaction)
              : `${chargeMinor > 0 ? '−' : '+'}${formatLedgerMoney(Math.abs(chargeMinor), currency)}`
          }}</span>
        </button>
      </div>
      <div v-else class="ledger-finance-day-state">{{ t('ledger.finance_calendar.empty_day') }}</div>

      <NButton class="ledger-finance-day-link" attr-type="button" text @click="emit('viewInLedger')">
        {{ t('ledger.finance_calendar.view_transactions') }}
        <template #icon><NIcon aria-hidden="true"><ArrowUpRight /></NIcon></template>
      </NButton>
    </div>
  </NModal>
</template>

<style scoped>
.ledger-finance-day-content { display: grid; gap: 18px; min-width: 0; }
.ledger-finance-day-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.ledger-finance-day-summary > div { display: grid; gap: 4px; min-width: 0; }
.ledger-finance-day-summary span { color: var(--text-muted); font-size: .76rem; }
.ledger-finance-day-summary strong { min-width: 0; color: var(--text-h); font-size: .9rem; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; white-space: normal; }
.ledger-finance-day-summary .is-income strong { color: var(--ledger-income); }
.ledger-finance-day-summary .is-expense strong { color: var(--ledger-expense); }
.ledger-finance-day-summary .is-repayment strong,
.ledger-finance-day-transaction-amount.is-repayment { color: var(--ledger-repayment); }
.ledger-finance-day-list-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding-top: 15px; border-top: 1px solid var(--border); }
.ledger-finance-day-list-heading h3 { margin: 0; color: var(--text-h); font-size: .9rem; font-weight: 650; }
.ledger-finance-day-list-heading span { color: var(--text-muted); font-size: .76rem; }
.ledger-finance-day-transactions { display: grid; max-height: min(45vh, 440px); overflow-y: auto; scrollbar-width: none; }
.ledger-finance-day-transactions::-webkit-scrollbar { display: none; }
.ledger-finance-day-transaction { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 2px; border: 0; border-bottom: 1px solid var(--border); background: transparent; color: inherit; text-align: left; cursor: pointer; }
.ledger-finance-day-transaction:hover { background: var(--bg-soft); }
.ledger-finance-day-transaction-copy { display: grid; min-width: 0; gap: 4px; }
.ledger-finance-day-transaction-copy strong { overflow: hidden; color: var(--text-h); font-size: .86rem; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.ledger-finance-day-transaction-copy small { overflow: hidden; color: var(--text-muted); font-size: .73rem; text-overflow: ellipsis; white-space: nowrap; }
.ledger-finance-day-transaction-amount { flex: 0 1 auto; min-width: 0; max-width: 48%; color: var(--text-h); font-size: .84rem; font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; text-align: right; white-space: normal; }
.ledger-finance-day-transaction-amount.is-income { color: var(--ledger-income); }
.ledger-finance-day-transaction-amount.is-expense { color: var(--ledger-expense); }
.ledger-finance-day-transaction-amount.is-repayment { color: var(--ledger-repayment); }
.ledger-finance-day-transaction-amount.is-transfer { color: var(--ledger-transfer); }
.ledger-finance-day-transaction-amount.is-adjustment { color: var(--text-muted); }
.ledger-finance-day-transaction.is-statistics-excluded .ledger-finance-day-transaction-copy strong,
.ledger-finance-day-transaction.is-statistics-excluded .ledger-finance-day-transaction-copy small { color: var(--text-muted); }
.ledger-finance-day-transaction.is-statistics-excluded .ledger-finance-day-transaction-amount { opacity: .58; }
.ledger-finance-day-state { padding: 22px 4px; color: var(--text-muted); font-size: .84rem; text-align: center; }
.ledger-finance-day-state.is-error { color: var(--text-muted); }
.ledger-finance-day-link { justify-self: start; color: var(--accent); }
@media (max-width: 430px) {
  .ledger-finance-day-summary { gap: 6px; }
  .ledger-finance-day-summary strong { font-size: .78rem; }
  .ledger-finance-day-transaction { gap: 8px; }
  .ledger-finance-day-transaction-copy small { max-width: 58vw; }
}
</style>
