<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NResult, NSpin } from 'naive-ui'
import { useRouter } from 'vue-router'
import type { LedgerFinanceCalendarDto, LedgerTransactionDto } from '../../shared/ledgerProtocol'
import SharedMonthCalendar from '../components/calendar/SharedMonthCalendar.vue'
import LedgerFinanceDayDialog from '../components/ledger/LedgerFinanceDayDialog.vue'
import LedgerTransactionDetailSheet from '../components/ledger/LedgerTransactionDetailSheet.vue'
import LedgerTransactionSheet from '../components/ledger/LedgerTransactionSheet.vue'
import { AppShellContextKey } from '../composables/appShellContext'
import { useAuth } from '../composables/useAuth'
import { useI18n } from '../composables/useI18n'
import { ledgerErrorMessage } from '../features/ledger/ledgerErrors'
import { getLedgerFinanceCalendar } from '../features/ledger/api'
import { formatLedgerCalendarAmountCandidates, formatLedgerMoney } from '../features/ledger/money'
import { ledgerPresentationOutflowMinor } from '../features/ledger/presentation'
import { openingDateInputFromInstant } from '../features/ledger/time'
import { useLedgerStore } from '../features/ledger/ledgerStore'
import { useLedgerTransactionSheets } from '../features/ledger/useLedgerTransactionSheets'
import { registerFinanceCalendarNavigationGuard } from '../features/ledger/registerFinanceCalendarNavigationGuard'

const auth = useAuth()
const router = useRouter()
const store = useLedgerStore()
const appShell = inject(AppShellContextKey, null)
const { locale, t } = useI18n()
const retainedMonth = appShell?.ledgerFinanceCalendarMonth ?? ref<string | null>(null)
const calendar = ref<LedgerFinanceCalendarDto | null>(null)
const loading = ref(false)
const loadError = ref('')
const workspaceReady = ref(false)
const selectedDate = ref<string | null>(null)
const pendingDateOpen = ref<string | null>(null)
const dayDialogOpen = ref(false)
const pendingInspection = ref<LedgerTransactionDto | null>(null)
const pendingDayReopen = ref(false)
const calendarHost = ref<HTMLElement | null>(null)
const dayMarkerWidth = ref(0)
let amountMeasureContext: CanvasRenderingContext2D | null = null
const transactionDetail = ref<InstanceType<typeof LedgerTransactionDetailSheet> | null>(null)
const transactionEntry = ref<InstanceType<typeof LedgerTransactionSheet> | null>(null)
let leavingViaNavigation = false
let calendarRequest: AbortController | null = null
let requestSerial = 0
let ownerSerial = 0

const {
  transactionSheetOpen,
  detailOpen,
  selectedTransaction,
  prefill,
  handoffPending,
  closeTransactionSheet,
  inspectTransaction,
  repeatTransaction,
  finishTransactionHandoff,
  resetTransactionSheets,
} = useLedgerTransactionSheets()

const currentMonth = computed(() => {
  const timezone = store.settings.value?.timezone
  return retainedMonth.value ?? (timezone
    ? openingDateInputFromInstant(Date.now(), timezone).slice(0, 7)
    : openingDateInputFromInstant(Date.now(), 'UTC').slice(0, 7))
})
const calendarMonth = computed(() => `${currentMonth.value}-01`)
const today = computed(() => openingDateInputFromInstant(
  Date.now(),
  store.settings.value?.timezone ?? 'UTC',
))
const selectedDaySummary = computed(() => calendar.value?.days.find(day => day.date === selectedDate.value) ?? null)
function abortCalendarRequest(): void {
  calendarRequest?.abort()
  calendarRequest = null
  requestSerial += 1
}

async function loadCalendar(month: string): Promise<void> {
  abortCalendarRequest()
  const settings = store.settings.value
  if (!workspaceReady.value || !settings) return
  if (calendar.value?.month !== month) calendar.value = null

  const controller = new AbortController()
  calendarRequest = controller
  const serial = requestSerial
  const owner = ownerSerial
  loading.value = true
  loadError.value = ''
  try {
    const result = await getLedgerFinanceCalendar(month, controller.signal)
    if (serial !== requestSerial || owner !== ownerSerial || controller.signal.aborted) return
    calendar.value = result
    if (pendingDateOpen.value?.slice(0, 7) === result.month) {
      selectedDate.value = pendingDateOpen.value
      pendingDateOpen.value = null
      dayDialogOpen.value = true
    }
  } catch (error) {
    if (serial === requestSerial && owner === ownerSerial && !controller.signal.aborted) {
      calendar.value = null
      loadError.value = ledgerErrorMessage(error, '财务日历暂时无法加载。')
    }
  } finally {
    if (serial === requestSerial && owner === ownerSerial) {
      loading.value = false
      calendarRequest = null
    }
  }
}

watch([() => auth.user.value?.id ?? null, () => auth.user.value?.username ?? null], async ([userId, username]) => {
  const owner = ++ownerSerial
  abortCalendarRequest()
  workspaceReady.value = false
  calendar.value = null
  selectedDate.value = null
  pendingDateOpen.value = null
  pendingInspection.value = null
  pendingDayReopen.value = false
  dayDialogOpen.value = false
  leavingViaNavigation = false
  resetTransactionSheets()
  loadError.value = ''
  store.setOwnerIdentity(username)
  if (!userId || !username) return

  try {
    await store.bootstrap()
    if (owner !== ownerSerial) return
    const timezone = store.settings.value?.timezone
    if (timezone && !retainedMonth.value) {
      retainedMonth.value = openingDateInputFromInstant(Date.now(), timezone).slice(0, 7)
    }
    workspaceReady.value = true
  } catch (error) {
    if (owner === ownerSerial) {
      loadError.value = ledgerErrorMessage(error, '账本暂时无法加载。')
      workspaceReady.value = true
    }
  }
}, { immediate: true })

watch([retainedMonth, workspaceReady], ([month, ready]) => {
  if (ready && month) void loadCalendar(month)
})

let calendarResizeObserver: ResizeObserver | null = null
async function measureDayMarkerWidth(): Promise<void> {
  await nextTick()
  const marker = calendarHost.value?.querySelector<HTMLElement>('.life-marker-slot')
  if (marker) dayMarkerWidth.value = marker.getBoundingClientRect().width
}

function dayAmountWidth(day: LedgerFinanceCalendarDto['days'][number]): number {
  const hasIncome = day.incomeMinor !== 0
  const hasOutflow = ledgerPresentationOutflowMinor(day) !== 0
  return hasIncome && hasOutflow ? Math.max(0, (dayMarkerWidth.value - 2) / 2) : dayMarkerWidth.value
}

const dayAmountLabels = computed(() => Object.fromEntries((calendar.value?.days ?? []).map(day => {
  const width = dayAmountWidth(day)
  return [day.date, {
    width,
    income: amountLabel(day.incomeMinor, calendar.value!.currency, width, 'income'),
    outflow: amountLabel(ledgerPresentationOutflowMinor(day), calendar.value!.currency, width, 'outflow'),
  }]
})))

watch([calendar, calendarMonth], () => { void measureDayMarkerWidth() }, { flush: 'post' })
watch(calendarHost, host => {
  calendarResizeObserver?.disconnect()
  calendarResizeObserver = null
  if (host && typeof ResizeObserver !== 'undefined') {
    calendarResizeObserver = new ResizeObserver(() => { void measureDayMarkerWidth() })
    calendarResizeObserver.observe(host)
  }
  void measureDayMarkerWidth()
}, { flush: 'post' })

onBeforeUnmount(() => {
  leavingViaNavigation = false
  workspaceReady.value = false
  calendarResizeObserver?.disconnect()
  calendarResizeObserver = null
  abortCalendarRequest()
  selectedDate.value = null
  pendingDateOpen.value = null
  pendingInspection.value = null
  pendingDayReopen.value = false
  dayDialogOpen.value = false
  calendar.value = null
})

function changeMonth(firstDate: string): void {
  const month = firstDate.slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(month)) return
  if (pendingDateOpen.value && pendingDateOpen.value.slice(0, 7) !== month) pendingDateOpen.value = null
  if (month !== retainedMonth.value) retainedMonth.value = month
}

function selectDate(date: string): void {
  if (date.slice(0, 7) !== calendar.value?.month) {
    selectedDate.value = date
    pendingDateOpen.value = date
    retainedMonth.value = date.slice(0, 7)
    return
  }
  selectedDate.value = date
  dayDialogOpen.value = true
}

function dayDialogAfterLeave(): void {
  if (pendingInspection.value) {
    const transaction = pendingInspection.value
    pendingInspection.value = null
    inspectTransaction(transaction)
    return
  }
  if (pendingDayReopen.value && selectedDate.value) {
    pendingDayReopen.value = false
    dayDialogOpen.value = true
  }
}

function inspectDayTransaction(transaction: LedgerTransactionDto): void {
  if (store.recoveryGateVisible.value || store.hasUnresolvedCreate.value) return
  pendingInspection.value = transaction
  dayDialogOpen.value = false
}

function onTransactionUpdated(transaction: LedgerTransactionDto): void {
  selectedTransaction.value = transaction
  if (retainedMonth.value) void loadCalendar(retainedMonth.value)
}

function onTransactionDeleted(): void {
  pendingDayReopen.value = true
  if (retainedMonth.value) void loadCalendar(retainedMonth.value)
}

function closeTransactionDetail(): void {
  detailOpen.value = false
  pendingDayReopen.value = true
}

function transactionDetailAfterLeave(): void {
  const wasHandoff = handoffPending.value
  finishTransactionHandoff()
  if (leavingViaNavigation) return
  if (wasHandoff) {
    pendingDayReopen.value = true
    return
  }
  if (!handoffPending.value && pendingDayReopen.value && selectedDate.value) {
    pendingDayReopen.value = false
    dayDialogOpen.value = true
  }
}

function transactionEntryClosed(): void {
  closeTransactionSheet()
  pendingDayReopen.value = true
}

function transactionEntryAfterLeave(): void {
  if (leavingViaNavigation) return
  if (pendingDayReopen.value && selectedDate.value && !transactionSheetOpen.value) {
    pendingDayReopen.value = false
    dayDialogOpen.value = true
  }
}

function transactionEntrySaved(): void {
  if (retainedMonth.value) void loadCalendar(retainedMonth.value)
}

async function allowFinanceCalendarNavigation(): Promise<boolean> {
  leavingViaNavigation = true
  pendingDayReopen.value = false
  pendingInspection.value = null
  dayDialogOpen.value = false
  if (transactionSheetOpen.value) {
    await transactionEntry.value?.requestClose()
    if (transactionSheetOpen.value) {
      leavingViaNavigation = false
      return false
    }
  }
  if (detailOpen.value) {
    await transactionDetail.value?.requestClose()
    if (detailOpen.value) {
      leavingViaNavigation = false
      return false
    }
  }
  pendingDayReopen.value = false
  pendingDateOpen.value = null
  pendingInspection.value = null
  selectedDate.value = null
  return true
}

registerFinanceCalendarNavigationGuard(allowFinanceCalendarNavigation)

function viewTransactions(): void {
  const date = selectedDate.value
  dayDialogOpen.value = false
  void router.push({ name: 'ledger-transactions', query: date ? { from: date, to: date } : {} })
}

function amountLabel(value: number, currency: string, width: number, signed: 'income' | 'outflow'): string {
  if (value === 0) return ''
  const minor = signed === 'income' ? value : -value
  const prefix = minor > 0 ? '+' : ''
  const candidates = formatLedgerCalendarAmountCandidates(
    minor,
    currency,
    locale.value === 'zh' ? 'zh-CN' : 'en-US',
  ).map(value => `${prefix}${value}`)
  const host = calendarHost.value
  const style = host ? getComputedStyle(host) : null
  const fontSize = Number.parseFloat(style?.getPropertyValue('--finance-calendar-amount-font-size') ?? '') || 10
  if (!amountMeasureContext && typeof document !== 'undefined') {
    amountMeasureContext = document.createElement('canvas').getContext('2d')
  }
  const context = amountMeasureContext
  if (context) context.font = `${fontSize}px ${style?.fontFamily || 'system-ui'}`
  const letterSpacing = Number.parseFloat(style?.getPropertyValue('--finance-calendar-amount-letter-spacing') ?? '') || 0
  const fits = (candidate: string) => {
    // Canvas does not apply the tabular-number feature used by the rendered
    // labels, so keep a small safety margin against their actual glyph width.
    if (!context) return candidate.length * fontSize * 0.56 + 2 <= width
    return context.measureText(candidate).width + Math.max(0, candidate.length - 1) * letterSpacing + 2 <= width
  }
  return candidates.find(fits) ?? candidates.at(-1) ?? ''
}

function fullDayLabel(day: LedgerFinanceCalendarDto['days'][number]): string {
  const currency = calendar.value?.currency ?? store.settings.value?.baseCurrency ?? 'CNY'
  const outflow = ledgerPresentationOutflowMinor(day)
  return [
    day.date,
    `${t('ledger.finance_calendar.income')} ${formatLedgerMoney(day.incomeMinor, currency)}`,
    `${t('ledger.finance_calendar.expense')} ${formatLedgerMoney(day.expenseMinor, currency)}`,
    `${t('ledger.finance_calendar.repayment')} ${formatLedgerMoney(day.repaymentMinor, currency)}`,
    `${t('ledger.finance_calendar.outflow')} ${formatLedgerMoney(-outflow, currency)}`,
  ].join('，')
}

function dateLabels(): Record<string, string> {
  return Object.fromEntries((calendar.value?.days ?? []).map(day => [day.date, fullDayLabel(day)]))
}

async function retryWorkspace(): Promise<void> {
  loadError.value = ''
  await store.bootstrap()
  if (store.settings.value) {
    workspaceReady.value = true
    if (!retainedMonth.value) {
      retainedMonth.value = openingDateInputFromInstant(Date.now(), store.settings.value.timezone).slice(0, 7)
    }
  } else {
    loadError.value = store.workspaceError.value
      ? ledgerErrorMessage(store.workspaceError.value, t('ledger.finance_calendar.workspace_error'))
      : t('ledger.finance_calendar.unavailable_description')
  }
}
</script>

<template>
  <main class="ledger-page ledger-finance-calendar-page" data-testid="ledger-finance-calendar-page">
    <div v-if="store.workspaceState.value === 'BOOTSTRAPPING' || !workspaceReady" class="ledger-finance-calendar-state" data-testid="ledger-finance-calendar-loading" role="status">
      <NSpin size="medium" :description="t('ledger.finance_calendar.loading_month')" />
    </div>
    <section v-else-if="store.workspaceState.value === 'RECOVERABLE_ERROR'" class="ledger-finance-calendar-error" role="alert">
      <span>{{ loadError || t('ledger.finance_calendar.workspace_error') }}</span>
      <button type="button" @click="retryWorkspace">{{ t('ledger.finance_calendar.retry') }}</button>
    </section>
    <section v-else-if="!store.settings.value" class="ledger-finance-calendar-state" data-testid="ledger-finance-calendar-unavailable">
      <NResult status="info" :title="t('ledger.finance_calendar.unavailable_title')" :description="t('ledger.finance_calendar.unavailable_description')" />
    </section>
    <section v-else class="ledger-finance-calendar-content" :aria-busy="loading ? 'true' : undefined">
      <div v-if="loadError" class="ledger-finance-calendar-error" role="alert">
        <span>{{ loadError }}</span>
        <button type="button" @click="loadCalendar(currentMonth)">{{ t('ledger.finance_calendar.retry') }}</button>
      </div>
      <div v-else-if="loading && !calendar" class="ledger-finance-calendar-loading" role="status">
        <NSpin size="small" :description="t('ledger.finance_calendar.loading_month')" />
      </div>
      <div v-else-if="calendar" ref="calendarHost" class="ledger-finance-calendar-host">
        <SharedMonthCalendar
          calendar-class="ledger-finance-month-calendar"
          modal-id="ledger-finance-lunar-calendar-modal"
          :today="today"
          :timezone="calendar.timezone"
          :selected-date="null"
          :month="calendarMonth"
          :revision="0"
          :date-labels="dateLabels()"
          @month="changeMonth"
          @select="selectDate"
        >
          <template #day-marker="{ date }">
            <span v-if="dayAmountLabels[date]" class="ledger-finance-calendar-day-values" aria-hidden="true">
              <span
                v-if="dayAmountLabels[date]!.income"
                class="is-income"
                :style="{ maxWidth: `${dayAmountLabels[date]!.width}px` }"
              >{{ dayAmountLabels[date]!.income }}</span>
              <span
                v-if="dayAmountLabels[date]!.outflow"
                class="is-outflow"
                :style="{ maxWidth: `${dayAmountLabels[date]!.width}px` }"
              >{{ dayAmountLabels[date]!.outflow }}</span>
            </span>
          </template>
        </SharedMonthCalendar>
      </div>
    </section>

    <LedgerFinanceDayDialog
      :open="dayDialogOpen"
      :date="selectedDate"
      :summary="selectedDaySummary"
      :currency="calendar?.currency ?? store.settings.value?.baseCurrency ?? 'CNY'"
      :timezone="calendar?.timezone ?? store.settings.value?.timezone ?? 'UTC'"
      @close="dayDialogOpen = false"
      @after-leave="dayDialogAfterLeave"
      @inspect="inspectDayTransaction"
      @view-in-ledger="viewTransactions"
    />

    <LedgerTransactionSheet
      ref="transactionEntry"
      :open="transactionSheetOpen"
      :prefill="prefill"
      @close="transactionEntryClosed"
      @saved="transactionEntrySaved"
      @after-leave="transactionEntryAfterLeave"
    />
    <LedgerTransactionDetailSheet
      v-if="selectedTransaction && (detailOpen || pendingDayReopen || handoffPending)"
      ref="transactionDetail"
      :open="detailOpen"
      :transaction="selectedTransaction"
      :leaving-for-repeat="handoffPending"
      @close="closeTransactionDetail"
      @repeat="repeatTransaction"
      @after-leave="transactionDetailAfterLeave"
      @updated="onTransactionUpdated"
      @deleted="onTransactionDeleted"
    />
  </main>
</template>

<style scoped>
.ledger-page { min-height: calc(100vh - var(--navbar-h, 52px)); box-sizing: border-box; background: var(--bg); }
.ledger-finance-calendar-page {
  width: min(100%, 920px);
  margin: 0 auto;
  padding: 28px 24px 52px;
}
.ledger-finance-calendar-content { min-width: 0; }
.ledger-finance-calendar-host { width: 100%; min-width: 0; }
.ledger-finance-calendar-day-values { position: absolute; inset: 0; display: block; pointer-events: none; }
.ledger-finance-calendar-day-values > span { position: absolute; bottom: 1px; overflow: visible; font-size: var(--finance-calendar-amount-font-size, 10px); font-variant-numeric: tabular-nums; line-height: 14px; white-space: nowrap; }
.ledger-finance-calendar-day-values .is-income { left: 0; color: var(--ledger-income); }
.ledger-finance-calendar-day-values .is-outflow { right: 0; color: var(--ledger-expense); }
.ledger-finance-calendar-state { display: grid; min-height: min(70vh, 620px); place-items: center; color: var(--text-muted); }
.ledger-finance-calendar-loading { display: grid; min-height: 440px; place-items: center; }
.ledger-finance-calendar-error { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 120px; color: var(--text-muted); font-size: .84rem; }
.ledger-finance-calendar-error button { padding: 0; border: 0; background: none; color: var(--accent); font: inherit; cursor: pointer; }
.ledger-finance-month-calendar { --ledger-income: var(--nuvyn-positive); --ledger-expense: var(--nuvyn-negative); }
.ledger-finance-calendar-page { --ledger-income: var(--nuvyn-positive); --ledger-expense: var(--nuvyn-negative); --ledger-transfer: var(--nuvyn-info); }
@media (max-width: 600px) {
  .ledger-finance-calendar-page { padding: 20px 10px 32px; }
  .ledger-finance-calendar-host { --finance-calendar-amount-font-size: 8px; }
  .ledger-finance-calendar-day-values > span { line-height: 12px; }
}
</style>
