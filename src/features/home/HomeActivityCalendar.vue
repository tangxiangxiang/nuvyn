<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ChevronLeft, ChevronRight } from '@vicons/tabler'
import { homeActivityTotal, emptyHomeActivityCounts, type HomeActivityCounts, type HomeActivityDay, type HomeActivityYear } from '../../../shared/homeActivity'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { captureAuthSessionGeneration } from '../../lib/auth-session'
import { homeActivityApi } from './activityApi'
import HomeDailyActivityDialog from './HomeDailyActivityDialog.vue'
import { activityCalendar, activityLevel } from './activityCalendar'

const props = defineProps<{ today: string }>()
const diary = inject(DiaryAccessContextKey)
const auth = useAuth()
const { t, locale } = useI18n()
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const resolved = computed(() => !diary || diary.session.statusResolved.value)
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const locked = computed(() => diary?.session.statusResolved.value && diary.session.state.value === 'LOCKED')
const result = shallowRef<HomeActivityYear | null>(null)
const today = ref(props.today)
const currentYear = computed(() => Number(today.value.slice(0, 4)))
const year = ref(currentYear.value)
const focusDate = ref(props.today)
const totals = computed(() => new Map(result.value?.days.map(day => [day.date, day])))
const selectedDate = ref<string | null>(null)

function publicOnly(data: HomeActivityYear): HomeActivityYear {
  return { today: data.today, days: data.days.filter(day => day.note || day.board || day.ledger)
    .map(({ date, note, board, ledger }) => ({ ...emptyHomeActivityCounts(), date, note, board, ledger })) }
}
const calendar = computed(() => activityCalendar(year.value))
const panel = ref<HTMLElement>()
const scroller = ref<HTMLElement>()
const tooltip = ref<{ date: string; x: number; y: number; above: boolean }>()
const loading = ref(false)
const failed = ref(false)
let request: AbortController | undefined
const pendingDays = new Map<string, HomeActivityDay>()
let ledgerDeadline: number | undefined
let ledgerTimer: number | undefined

function syncLedgerDay() {
  window.clearTimeout(ledgerTimer)
  if (ledgerDeadline === undefined || document.hidden) return
  const remaining = ledgerDeadline - Date.now()
  if (remaining > 0) ledgerTimer = window.setTimeout(syncLedgerDay, remaining)
  else void load()
}

function clear(keepPublic = false) {
  window.clearTimeout(ledgerTimer)
  ledgerDeadline = undefined
  request?.abort()
  request = undefined
  pendingDays.clear()
  result.value = keepPublic && result.value ? publicOnly(result.value) : null
  tooltip.value = undefined
  loading.value = false
  failed.value = false
}

async function load(keepPublic = false) {
  const access = unlocked.value
  // On first load keep the browser year visible. Only a displayed calendar can roll forward.
  const followingCurrentYear = result.value !== null && year.value === currentYear.value
  clear(keepPublic && auth.state.value === 'authenticated')
  if (auth.state.value !== 'authenticated' || !resolved.value) return
  const active = new AbortController()
  const epoch = diary?.session.epoch.value
  const authEpoch = captureAuthSessionGeneration()
  const selectedYear = year.value
  const startedAt = Date.now()
  request = active
  loading.value = true
  const current = () => request === active && !active.signal.aborted && access === unlocked.value
    && diary?.session.epoch.value === epoch && auth.state.value === 'authenticated'
    && captureAuthSessionGeneration() === authEpoch && year.value === selectedYear
  try {
    const data = await homeActivityApi.year(String(selectedYear).padStart(4, '0'), active.signal)
    if (!current()) return
    today.value = data.today
    if (followingCurrentYear && selectedYear !== currentYear.value) {
      changeYear(currentYear.value)
      return
    }
    // Refresh if midnight passed in flight, but never retry a deadline already past at request start.
    if (data.ledgerDayEnd && data.ledgerDayEnd > startedAt) {
      ledgerDeadline = data.ledgerDayEnd
      syncLedgerDay()
      if (!current()) return
    }
    // Each recap may be newer than this annual snapshot. Preserve the latest
    // update for every visited date, including a date whose count became zero.
    const days = new Map(data.days.map(day => [day.date, day]))
    for (const row of pendingDays.values()) {
      if (homeActivityTotal(row)) days.set(row.date, row)
      else days.delete(row.date)
    }
    const merged = { ...data, days: [...days.values()] }
    result.value = access ? merged : publicOnly(merged)
  } catch {
    if (current()) failed.value = true
  } finally {
    if (current()) {
      pendingDays.clear()
      loading.value = false
    }
  }
}

const stopTeardown = subscribeDiaryTeardown(({ reason }) =>
  clear(reason !== 'logout' && reason !== 'reset' && auth.state.value === 'authenticated'))
// Coalesce a change of access and epoch into a single reload. Teardown above
// discards private counts immediately, keeping the same year's public counts.
watch([year, unlocked, resolved, () => diary?.session.epoch.value, () => auth.state.value],
  ([selectedYear], [previousYear]) => void load(selectedYear === previousYear))
watch(() => props.today, (value, old) => {
  const followingCurrentYear = year.value === currentYear.value
  today.value = value
  if (followingCurrentYear && year.value !== currentYear.value) changeYear(currentYear.value)
  else {
    if (focusDate.value === old) focusDate.value = value
    void load()
  }
})
watch(currentYear, value => { if (year.value > value) changeYear(value) })
onMounted(() => {
  void load()
  window.addEventListener('focus', syncLedgerDay)
  document.addEventListener('visibilitychange', syncLedgerDay)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', syncLedgerDay)
  document.removeEventListener('visibilitychange', syncLedgerDay)
  stopTeardown()
  clear()
})

function monthLabel(date: string) {
  return Temporal.PlainDate.from(date).toLocaleString(language.value, { month: 'short' })
}

const dateLabels = computed(() => {
  const format = new Intl.DateTimeFormat(language.value, { timeZone: 'UTC', dateStyle: 'full' })
  return new Map(calendar.value.rows.flatMap(row => row.flatMap(date =>
    date ? [[date, format.format(new Date(`${date}T00:00:00Z`))] as const] : [])))
})
const weekdays = computed(() => {
  const format = new Intl.DateTimeFormat(language.value, { weekday: 'short', timeZone: 'UTC' })
  return calendar.value.rows.map((_, index) => format.format(Date.UTC(2021, 0, 4 + index)))
})
const dateLabel = (date: string) => dateLabels.value.get(date) ?? date

function count(row: HomeActivityDay | undefined) { return row ? homeActivityTotal(row) : 0 }
function detail(date: string): string[] {
  if (date > today.value) return [t('home.activity_future')]
  if (!result.value) return []
  const total = count(totals.value.get(date))
  return [t(total === 1 ? 'home.activity_total_one' : 'home.activity_total', { count: total })]
}
function updateCounts(date: string, counts: HomeActivityCounts) {
  if (!date.startsWith(String(year.value).padStart(4, '0'))) return
  const row = { date, ...counts }
  if (loading.value) pendingDays.set(date, row)
  const days = result.value?.days.filter(value => value.date !== date) ?? []
  if (homeActivityTotal(row)) days.push(row)
  result.value = { today: today.value, days }
}
const tooltipLines = computed(() => tooltip.value ? detail(tooltip.value.date) : [])

function show(event: Event, date: string) {
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const host = panel.value?.getBoundingClientRect()
  if (!host) return
  const above = host.bottom - bounds.bottom < 98
  tooltip.value = {
    date, above,
    x: Math.max(0, Math.min(host.width, bounds.left + bounds.width / 2 - host.left)),
    y: (above ? bounds.top - 7 : bounds.bottom + 7) - host.top,
  }
}

function hide() { tooltip.value = undefined }

function changeYear(value: number) {
  if (value < 1 || value > currentYear.value) return
  focusDate.value = value === currentYear.value ? today.value : `${String(value).padStart(4, '0')}-01-01`
  year.value = value
  if (scroller.value) scroller.value.scrollLeft = 0
}

async function keydown(event: KeyboardEvent, date: string) {
  const deltas: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }
  if (event.key === 'Escape') { hide(); return }
  const delta = deltas[event.key]
  if (delta === undefined) return
  event.preventDefault()
  const target = Temporal.PlainDate.from(date).add({ days: delta })
  if (target.year !== year.value) return
  focusDate.value = target.toString()
  await nextTick()
  scroller.value?.querySelector<HTMLElement>(`[data-activity-date="${focusDate.value}"]`)?.focus()
}

function activate(date: string) {
  if (date <= today.value) { hide(); selectedDate.value = date }
}
</script>

<template>
  <section ref="panel" class="home-panel activity-panel" aria-labelledby="home-activity-title" :aria-busy="loading">
    <header class="home-panel-heading">
      <h2 id="home-activity-title">{{ t('home.activity') }}</h2>
      <div class="activity-years">
        <NButton text size="small" :disabled="year <= 1" :aria-label="t('home.activity_previous_year')" @click="changeYear(year - 1)">
          <NIcon :component="ChevronLeft" :size="15" aria-hidden="true" />
        </NButton>
        <span aria-live="polite">{{ year }}</span>
        <NButton text size="small" :disabled="year >= currentYear" :aria-label="t('home.activity_next_year')" @click="changeYear(year + 1)">
          <NIcon :component="ChevronRight" :size="15" aria-hidden="true" />
        </NButton>
      </div>
    </header>
    <div ref="scroller" class="activity-scroll" @scroll="hide">
      <div class="activity-calendar" :style="{ '--weeks': calendar.weeks }">
        <div class="activity-track activity-months" aria-hidden="true">
          <span aria-hidden="true"></span>
          <span v-for="month in calendar.months" :key="month.date" :data-month="month.date.slice(5, 7)"
            :style="{ gridColumn: month.column + 1 }">{{ monthLabel(month.date) }}</span>
        </div>
        <div role="grid" :aria-label="`${t('home.activity')} ${year}`" class="activity-grid">
          <div v-for="(row, index) in calendar.rows" :key="index" class="activity-track" role="row">
            <span class="activity-weekday" role="rowheader">{{ weekdays[index] }}</span>
            <div v-for="(date, column) in row" :key="column" role="gridcell" :aria-hidden="!date || undefined">
              <button v-if="date" type="button" class="activity-cell" :data-activity-date="date"
                :data-level="activityLevel(count(totals.get(date)))" :data-future="date > today"
                :aria-disabled="date > today || undefined"
                :tabindex="date === focusDate ? 0 : -1" :aria-current="date === props.today ? 'date' : undefined"
                :aria-label="[dateLabel(date), ...detail(date)].join(' · ')"
                @focus="focusDate = date; show($event, date)" @blur="hide"
                @mouseenter="show($event, date)" @mouseleave="hide"
                @keydown="keydown($event, date)" @click="activate(date)"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
    <div v-if="tooltip" class="activity-tooltip" :class="{ 'is-above': tooltip.above }" role="tooltip"
      :style="{ '--x': tooltip.x + 'px', '--y': tooltip.y + 'px' }">
      <strong>{{ dateLabel(tooltip.date) }}</strong>
      <strong v-if="tooltipLines[0]">{{ tooltipLines[0] }}</strong>
      <span v-for="line in tooltipLines.slice(1)" :key="line">{{ line }}</span>
    </div>
    <NButton v-if="locked" class="activity-status" text size="small" @click="diary?.requestAccess()">{{ t('home.activity_unlock') }}</NButton>
    <NButton v-if="failed" class="activity-status" text size="small" @click="load(true)">{{ t('home.retry') }}</NButton>
    <HomeDailyActivityDialog :date="selectedDate" :today="today" @close="selectedDate = null" @date="selectedDate = $event" @counts="updateCounts" @changed="load()" />
  </section>
</template>

<style scoped>
.activity-panel { position: relative; }
.activity-years { display: flex; align-items: center; gap: 5px; color: var(--text); font-size: .79rem; font-variant-numeric: tabular-nums; }
.activity-years button { width: 25px; height: 28px; }
.activity-scroll { overflow-x: auto; scrollbar-width: none; }
.activity-scroll::-webkit-scrollbar { display: none; }
.activity-calendar { min-width: calc(var(--weeks) * 9px + 34px); }
.activity-track { display: grid; grid-template-columns: 31px repeat(var(--weeks), minmax(0, 1fr)); align-items: center; gap: 3px; }
.activity-months, .activity-weekday { color: var(--text-muted); font-size: .7rem; white-space: nowrap; }
.activity-months { align-items: start; height: 22px; }
.activity-weekday { align-self: center; }
.activity-grid { display: grid; gap: 3px; padding-bottom: 2px; }
.activity-cell {
  display: block; box-sizing: border-box; width: 100%; aspect-ratio: 1; padding: 0; border: 1px solid transparent;
  border-radius: 3px; background: color-mix(in srgb, var(--text) 16%, var(--home-panel-surface));
}
.activity-cell[data-future='true'] { background: color-mix(in srgb, var(--text) 6%, var(--home-panel-surface)); }
.activity-cell[data-level='1'] { background: color-mix(in srgb, var(--ledger-income) 32%, var(--home-panel-surface)); }
.activity-cell[data-level='2'] { background: color-mix(in srgb, var(--ledger-income) 53%, var(--home-panel-surface)); }
.activity-cell[data-level='3'] { background: color-mix(in srgb, var(--ledger-income) 74%, var(--home-panel-surface)); }
.activity-cell[data-level='4'] { background: color-mix(in srgb, var(--ledger-income) 94%, var(--home-panel-surface)); }
.activity-cell[aria-current='date'] { border-color: var(--text-muted); }
.activity-cell:focus-visible, .activity-cell:hover { outline: 1px solid var(--text-h); outline-offset: -1px; }
.activity-cell:not([aria-disabled='true']) { cursor: pointer; }
.activity-tooltip {
  position: absolute; z-index: 3; inset-block-start: var(--y); inset-inline-start: clamp(7.5rem, var(--x), calc(100% - 7.5rem));
  transform: translateX(-50%); width: max-content; max-width: min(15rem, 90%); padding: 6px 9px;
  border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--text-h);
  display: grid; gap: 2px; font-size: .72rem; pointer-events: none;
}
.activity-tooltip.is-above { transform: translate(-50%, -100%); }
.activity-status { margin-top: 7px; }
</style>
