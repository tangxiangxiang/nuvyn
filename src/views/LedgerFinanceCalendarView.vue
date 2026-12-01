<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NResult, NSpin } from 'naive-ui'
import { useRouter } from 'vue-router'
import type { LedgerFinanceCalendarDto, LedgerTransactionDto } from '../../shared/ledgerProtocol'
import { calendarVisibleDates } from '../components/calendar/calendarAdapter'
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
  finishTransactionDetailLeave,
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

async function loadCalendar(month: string, visibleStartDate: string, visibleEndDate: string): Promise<void> {
  abortCalendarRequest()
  const settings = store.settings.value
  if (!workspaceReady.value || !settings) return
  if (calendar.value?.month !== month
    || calendar.value.visibleStartDate !== visibleStartDate
    || calendar.value.visibleEndDate !== visibleEndDate) calendar.value = null

  const controller = new AbortController()
  calendarRequest = controller
  const serial = requestSerial
  const owner = ownerSerial
  loading.value = true
  loadError.value = ''
  try {
    const result = await getLedgerFinanceCalendar(month, visibleStartDate, visibleEndDate, controller.signal)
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

function reloadCalendar(month = currentMonth.value): void {
  const dates = calendarVisibleDates(`${month}-01`, locale.value)
  if (dates.length === 42) void loadCalendar(month, dates[0]!, dates[41]!)
}

watch([currentMonth, workspaceReady, locale], ([month, ready]) => {
  if (ready && month) reloadCalendar(month)
})

let calendarResizeObserver: ResizeObserver | null = null
async function measureDayMarkerWidth(): Promise<void> {
  await nextTick()
  const markers = calendarHost.value?.querySelectorAll<HTMLElement>('.life-marker-slot')
  dayMarkerWidth.value = markers?.length
    ? Math.min(...Array.from(markers, marker => marker.getBoundingClientRect().width))
    : 0
}

const dayAmountLabels = computed(() => {
  const data = calendar.value
  const host = calendarHost.value
  const width = dayMarkerWidth.value
  if (!data || !host || width <= 0) return {}

  const style = getComputedStyle(host)
  const fontSize = Number.parseFloat(style.getPropertyValue('--finance-calendar-amount-font-size')) || 10
  amountMeasureContext ??= document.createElement('canvas').getContext('2d')
  const context = amountMeasureContext
  if (context) context.font = `${fontSize}px ${style.fontFamily}`
  const { currency } = data
  const numberLocale = locale.value === 'zh' ? 'zh-CN' : 'en-US'
  const widths = new Map<string, number>()

  function candidates(minor: number) {
    return formatLedgerCalendarAmountCandidates(minor, currency, numberLocale).map(amount => {
      const label = minor > 0 ? `+${amount}` : amount
      let width = widths.get(label)
      if (width === undefined) {
        // Allow for differences between canvas glyphs and the rendered tabular digits.
        width = (context?.measureText(label).width ?? label.length * fontSize * 0.7) + 1
        widths.set(label, width)
      }
      return { label, width }
    })
  }

  return Object.fromEntries(data.days.map(day => {
    const outflowMinor = -ledgerPresentationOutflowMinor(day)
    const income = candidates(day.incomeMinor)
    const outflow = candidates(outflowMinor)
    const gap = 2
    const shortestOutflow = Math.min(...outflow.map(candidate => candidate.width))
    const pairedIncome = income.find(candidate => candidate.width + gap + shortestOutflow <= width)
    const pairedOutflow = pairedIncome && outflow.find(candidate => pairedIncome.width + gap + candidate.width <= width)
    if (pairedIncome && pairedOutflow) {
      return [day.date, { income: pairedIncome.label, outflow: pairedOutflow.label }]
    }

    // If only one side can fit, keep the larger movement when possible.
    // Both exact values are still accessible in the day label and detail.
    const singleIncome = income.find(candidate => candidate.width <= width)
    const singleOutflow = outflow.find(candidate => candidate.width <= width)
    const showIncome = singleIncome && (!singleOutflow || Math.abs(day.incomeMinor) >= Math.abs(outflowMinor))
    return [day.date, {
      income: showIncome ? singleIncome.label : '',
      outflow: showIncome ? '' : singleOutflow?.label ?? '',
    }]
  }))
})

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
  if (retainedMonth.value) reloadCalendar(retainedMonth.value)
}

function onTransactionDeleted(): void {
  pendingDayReopen.value = true
  if (retainedMonth.value) reloadCalendar(retainedMonth.value)
}

function closeTransactionDetail(): void {
  detailOpen.value = false
  pendingDayReopen.value = true
}

function transactionDetailAfterLeave(): void {
  const wasHandoff = handoffPending.value
  finishTransactionDetailLeave()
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

async function transactionEntryClosed(): Promise<void> {
  closeTransactionSheet()
  // The entry sheet unmounts on close. Let it release focus before reopening the day.
  await nextTick()
  if (leavingViaNavigation) return
  if (pendingDayReopen.value && selectedDate.value && !transactionSheetOpen.value) {
    pendingDayReopen.value = false
    dayDialogOpen.value = true
  }
}

function transactionEntrySaved(): void {
  if (retainedMonth.value) reloadCalendar(retainedMonth.value)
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
        <button type="button" @click="reloadCalendar(currentMonth)">{{ t('ledger.finance_calendar.retry') }}</button>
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
            <span
              v-if="dayAmountLabels[date]"
              class="ledger-finance-calendar-day-values"
              :class="{ 'is-adjacent-month': date.slice(0, 7) !== calendar.month }"
              aria-hidden="true"
            >
              <span
                v-if="dayAmountLabels[date]!.income"
                class="is-income"
              >{{ dayAmountLabels[date]!.income }}</span>
              <span
                v-if="dayAmountLabels[date]!.outflow"
                class="is-outflow"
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
    />
    <LedgerTransactionDetailSheet
      v-if="selectedTransaction"
      ref="transactionDetail"
      :open="detailOpen"
      :transaction="selectedTransaction"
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
.ledger-finance-calendar-day-values.is-adjacent-month > span { opacity: .58; }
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
