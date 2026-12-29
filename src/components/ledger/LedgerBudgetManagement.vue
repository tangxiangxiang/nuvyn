<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { NButton, NInput, NSelect } from 'naive-ui'
import { Temporal } from '@js-temporal/polyfill'
import { useConfirm, type CancellableConfirm } from '../../composables/useConfirm'
import { useToast } from '../../composables/useToast'
import { useI18n } from '../../composables/useI18n'
import { getLedgerBudget, previewLedgerBudgetStartDay, saveLedgerBudget } from '../../features/ledger/api'
import { LedgerApiError } from '../../features/ledger/ledgerErrors'
import { ledgerDecimalFromMinor, parseLedgerMoney } from '../../features/ledger/money'
import type { LedgerBudget, LedgerBudgetChange, LedgerBudgetCycle, LedgerBudgetCyclePreview } from '../../../shared/ledgerBudget'
import LedgerBudgetSummary from './LedgerBudgetSummary.vue'

defineProps<{ settingsHosted?: boolean }>()
const emit = defineEmits<{ saved: []; navigate: [] }>()
const id = useId()
const { t } = useI18n()
const toast = useToast()
const { confirmCancellable } = useConfirm()
let conflictConfirmation: CancellableConfirm | undefined
let disposed = false
const result = shallowRef<LedgerBudget | null>()
const preview = shallowRef<LedgerBudgetCyclePreview>()
const loading = ref(false)
const saving = ref(false)
defineExpose({ saving })
const failed = ref(false)
const cycleChanged = ref(false)
const previewFailed = ref(false)
const previewLoading = ref(false)
const amount = ref('')
const defaultAmount = ref('')
const startDay = ref(1)
let active: AbortController | undefined
let previewRequest: AbortController | undefined

const dayOptions = computed(() => Array.from({ length: 31 }, (_, i) => ({
  value: i + 1, label: t('ledger.budget.day_option', { day: i + 1 }),
})))
const dayDirty = computed(() => result.value != null && startDay.value !== result.value.startDay)
const busy = computed(() => loading.value || saving.value)
// Display cycle intervals as [start, next start), while retaining the
// API's inclusive end date for saves, conflict tokens and transaction filters.
function range({ start, end }: LedgerBudgetCycle, nextStart?: string | null) {
  if (nextStart === undefined) {
    const following = Temporal.PlainDate.from(end).add({ days: 1 })
    nextStart = following.year <= 9999 ? following.toString() : null
  }
  return `${start.replaceAll('-', '.')} — ${(nextStart ?? end).replaceAll('-', '.')}`
}

function apply(value: LedgerBudget | null, preserveDay: boolean) {
  result.value = value
  if (!value) return
  amount.value = decimal(value.budgetMinor)
  defaultAmount.value = decimal(value.currentDefaultMinor)
  if (!preserveDay) startDay.value = value.startDay
}

function decimal(value: number | null) {
  return value === null || !result.value ? '' : ledgerDecimalFromMinor(value, result.value.currency)
}

function parse(value: string) {
  if (!value.trim()) return null
  try {
    const parsed = parseLedgerMoney(value, result.value!.currency)
    return parsed >= 0 ? parsed : undefined
  } catch { return undefined }
}

const parsedDefault = computed(() => parse(defaultAmount.value))
const parsedAmount = computed(() => parse(amount.value))
const defaultDirty = computed(() => parsedDefault.value !== result.value?.currentDefaultMinor)
const amountDirty = computed(() => parsedAmount.value !== result.value?.budgetMinor)
const amountText = computed(() => result.value?.source === 'cycle' ? 'ledger.budget.override' : 'ledger.budget.inherited')

async function load(next?: string, preserveDay = dayDirty.value) {
  active?.abort()
  const request = active = new AbortController()
  loading.value = true
  failed.value = cycleChanged.value = false
  try {
    const value = await getLedgerBudget(next, request.signal)
    if (!request.signal.aborted) apply(value, preserveDay)
  } catch (error) {
    if (!request.signal.aborted) {
      cycleChanged.value = error instanceof LedgerApiError && error.code === 'ledger-budget-cycle-changed'
      failed.value = !cycleChanged.value
    }
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}

async function updatePreview() {
  previewRequest?.abort()
  preview.value = undefined
  previewFailed.value = previewLoading.value = false
  if (!dayDirty.value) return
  const request = previewRequest = new AbortController()
  previewLoading.value = true
  try {
    const value = await previewLedgerBudgetStartDay(startDay.value, request.signal)
    if (!request.signal.aborted) preview.value = value
  } catch {
    if (!request.signal.aborted) previewFailed.value = true
  } finally {
    if (!request.signal.aborted) previewLoading.value = false
  }
}

watch([startDay, result], () => { void updatePreview() })

async function save(kind: LedgerBudgetChange['kind'], clear = false, keep?: string) {
  const value = result.value
  if (!value || busy.value) return
  let change: LedgerBudgetChange
  if (kind === 'start-day') {
    const planned = preview.value
    if (!dayDirty.value || !planned || planned.conflicts.length) return
    change = { kind, startDay: startDay.value, previewToken: planned.previewToken }
  } else if (kind === 'resolve-conflict') {
    if (!value.overrideConflict || !keep || conflictConfirmation) return
    const confirmation = conflictConfirmation = confirmCancellable(t('ledger.budget.resolve_title'), t('ledger.budget.resolve_detail'), { destructive: true })
    const confirmed = await confirmation.promise
    if (conflictConfirmation === confirmation) conflictConfirmation = undefined
    if (!confirmed || disposed || result.value !== value || busy.value) return
    change = { kind, cycleStart: value.cycle.start, cycleEnd: value.cycle.end, keep, conflictToken: value.overrideConflict.token }
  } else if (kind === 'inherit') {
    change = { kind, cycleStart: value.cycle.start, cycleEnd: value.cycle.end }
  } else {
    const parsed = clear ? null : kind === 'default' ? parsedDefault.value : parsedAmount.value
    if (parsed === undefined) return
    change = kind === 'default'
      ? { kind, amountMinor: parsed }
      : { kind, cycleStart: value.cycle.start, cycleEnd: value.cycle.end, amountMinor: parsed }
  }
  active?.abort()
  const request = active = new AbortController()
  saving.value = true
  failed.value = cycleChanged.value = false
  try {
    const updated = await saveLedgerBudget(change, request.signal)
    if (request.signal.aborted) return
    emit('saved')
    if (value.cycle.start === updated.cycle.start || kind === 'start-day') apply(updated, kind !== 'start-day' && dayDirty.value)
    else await load(value.cycle.start)
    if (!failed.value && !cycleChanged.value) toast.success(t('ledger.budget.saved'))
  } catch (error) {
    if (request.signal.aborted) return
    if (error instanceof LedgerApiError && error.code === 'ledger-budget-override-conflict') await updatePreview()
    else if (error instanceof LedgerApiError && error.code === 'ledger-budget-cycle-changed') {
      cycleChanged.value = true
      preview.value = undefined
    } else failed.value = true
  } finally { saving.value = false }
}

onMounted(() => void load())
onBeforeUnmount(() => { disposed = true; active?.abort(); previewRequest?.abort(); conflictConfirmation?.cancel() })
</script>

<template>
  <section class="budget-manager" :aria-labelledby="`${id}-title`" :aria-busy="busy">
    <header class="budget-header">
      <h2 :id="`${id}-title`">{{ t('ledger.budget.manage') }}</h2>
      <nav v-if="result" class="cycle-nav" :aria-label="t('ledger.budget.period')">
        <NButton size="small" quaternary :aria-label="t('ledger.budget.prev')" :disabled="saving || !result.previousStart"
          @click="load(result.previousStart ?? undefined)">‹</NButton>
        <span aria-live="polite" :title="result.nextStart ? t('ledger.budget.range_end_exclusive') : undefined">{{ range(result.cycle, result.nextStart) }}</span>
        <NButton size="small" quaternary :aria-label="t('ledger.budget.next')" :disabled="saving || !result.nextStart"
          @click="load(result.nextStart ?? undefined)">›</NButton>
      </nav>
    </header>
    <p v-if="failed || cycleChanged" role="alert" class="budget-error">
      {{ t(cycleChanged ? 'ledger.budget.period_changed' : 'ledger.budget.failed') }}
      <NButton v-if="!result || cycleChanged" text @click="load()">{{ t('home.retry') }}</NButton>
    </p>
    <p v-if="result === null">{{ t('ledger.budget.uninitialized') }}</p>
    <template v-if="result">
      <LedgerBudgetSummary :budget="result" @navigate="emit('navigate')" />
      <div v-if="result.unresolvedCycles.length" class="budget-error" role="alert">
        {{ t('ledger.budget.unresolved') }}
        <NButton v-for="cycle in result.unresolvedCycles" :key="cycle.start" text size="small" :disabled="busy" @click="load(cycle.start)">{{ range(cycle) }}</NButton>
      </div>
      <div class="budget-settings">
        <form class="budget-row" @submit.prevent="save('start-day')">
          <div>
            <span class="budget-label">{{ t('ledger.budget.start_day') }}</span>
            <p class="budget-source">{{ t('ledger.budget.immediate') }}</p>
            <p v-if="preview && dayDirty" class="budget-source">{{ t('ledger.budget.history_recalc') }}</p>
            <p v-if="preview?.moved && dayDirty" class="budget-source">{{ t('ledger.budget.moved', { count: preview.moved }) }}</p>
            <p v-if="preview && dayDirty" class="budget-source">{{ t('ledger.budget.recalculated_period', { range: range(preview.current) }) }}</p>
            <p v-if="previewFailed" class="budget-error" role="alert">
              {{ t('ledger.budget.preview_failed') }}
              <NButton text @click="updatePreview">{{ t('home.retry') }}</NButton>
            </p>
            <div v-if="preview?.conflicts.length" class="budget-source">
              <p class="budget-error" role="alert">{{ t('ledger.budget.conflicts') }}</p>
              <ul class="budget-conflicts">
                <li v-for="conflict in preview.conflicts" :key="conflict.start">
                  <NButton text :disabled="busy" @click="load(conflict.start)">{{ range(conflict) }}</NButton>
                </li>
              </ul>
            </div>
          </div>
          <div class="budget-controls">
            <NSelect v-model:value="startDay" size="small" :options="dayOptions" :virtual-scroll="false" :disabled="busy"
              :to="settingsHosted ? '.settings-backdrop' : undefined"
              :aria-label="t('ledger.budget.start_day')" />
            <NButton size="small" attr-type="submit" type="primary" :loading="previewLoading"
              :disabled="busy || !dayDirty || !preview || !!preview.conflicts.length">
              {{ t('projects.save') }}
            </NButton>
          </div>
        </form>
        <form class="budget-row" @submit.prevent="save('default')">
          <div>
            <label :for="`${id}-default`">{{ t('ledger.budget.default') }}</label>
            <p class="budget-source">{{ t('ledger.budget.default_hint') }}</p>
            <p v-if="parsedDefault === undefined" class="budget-error" role="alert">{{ t('ledger.budget.invalid') }}</p>
          </div>
          <div class="budget-controls">
            <NInput v-model:value="defaultAmount" size="small" :status="parsedDefault === undefined ? 'error' : undefined"
              :input-props="{ id: `${id}-default`, inputmode: 'decimal' }" :disabled="busy" />
            <NButton size="small" attr-type="submit" type="primary" :disabled="busy || !defaultDirty || parsedDefault === undefined">{{ t('projects.save') }}</NButton>
          </div>
        </form>
        <div v-if="result.overrideConflict" class="budget-row">
          <div>
            <span class="budget-label">{{ t('ledger.budget.resolve_title') }}</span>
            <p class="budget-source">{{ t('ledger.budget.resolve_hint') }}</p>
            <ul class="budget-conflicts">
              <li v-for="entry in result.overrideConflict.entries" :key="entry.cycleStart">
                {{ entry.cycleStart.replaceAll('-', '.') }} · {{ entry.amountMinor === null ? t('ledger.budget.unset') : decimal(entry.amountMinor) + ' ' + result.currency }}
                <NButton text size="small" :disabled="busy" @click="save('resolve-conflict', false, entry.cycleStart)">{{ t('ledger.budget.keep') }}</NButton>
              </li>
            </ul>
          </div>
        </div>
        <form v-else class="budget-row" @submit.prevent="save('cycle')">
          <div>
            <label :for="`${id}-cycle`">{{ t('ledger.budget.cycle_amount') }}</label>
            <p class="budget-source">
              {{ t(amountText) }}
              <NButton v-if="result.source === 'cycle'" text size="tiny" :disabled="busy" @click="save('inherit')">{{ t('ledger.budget.inherit') }}</NButton>
              <NButton v-else-if="result.budgetMinor !== null && !amountDirty" text size="tiny" :disabled="busy" @click="save('cycle', true)">{{ t('ledger.budget.disable_cycle') }}</NButton>
            </p>
            <p v-if="parsedAmount === undefined" class="budget-error" role="alert">{{ t('ledger.budget.invalid') }}</p>
          </div>
          <div class="budget-controls">
            <NInput v-model:value="amount" size="small" :status="parsedAmount === undefined ? 'error' : undefined"
              :input-props="{ id: `${id}-cycle`, inputmode: 'decimal' }" :disabled="busy" />
            <NButton size="small" attr-type="submit" type="primary" :disabled="busy || !amountDirty || parsedAmount === undefined">{{ t('projects.save') }}</NButton>
          </div>
        </form>
      </div>
    </template>
  </section>
</template>

<style scoped>
.budget-manager { --budget-section-gap: 14px; display: grid; gap: var(--budget-section-gap); min-width: 0; }
.budget-manager h2, .budget-manager p { margin: 0; }
.budget-manager h2 { color: var(--text-h); font-size: 1.05rem; }
.budget-header { display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap; }
.cycle-nav, .budget-controls { display: flex; align-items: center; gap: 6px; }
.cycle-nav { color: var(--text); font-size: .8rem; white-space: nowrap; font-variant-numeric: tabular-nums; }
.cycle-nav :deep(.n-button) { font-size: 1.15rem; }
.budget-settings { display: grid; }
.budget-row { display: flex; align-items: center; justify-content: space-between; gap: 6px 16px; flex-wrap: wrap; padding: 12px 0; border-top: 1px solid var(--border); }
.budget-row label, .budget-label { color: var(--text-h); font-size: .88rem; font-weight: 550; }
.budget-row > div:first-child { flex: 1 1 13rem; min-width: 0; }
.budget-controls { margin-inline-start: auto; }
.budget-controls :deep(.n-input), .budget-controls :deep(.n-select) { width: 8rem; }
.budget-source, .budget-error { padding-top: 3px; color: var(--text-muted); font-size: .78rem; }
.budget-source :deep(.n-button) { margin-inline-start: 5px; }
.budget-error { color: var(--ledger-expense); }
.budget-conflicts { margin: 4px 0 0; padding-inline-start: 16px; }
</style>
