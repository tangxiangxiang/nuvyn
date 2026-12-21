<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ChevronLeft, ChevronRight } from '@vicons/tabler'
import type { HomeActivityYear } from '../../../shared/homeActivity'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { DiaryLifeApiError, diaryLifeApi } from '../../lib/diary-life-api'
import { activityCalendar, activityLevel } from './activityCalendar'

const props = defineProps<{ today: string }>()
const emit = defineEmits<{ locate: [date: string] }>()
const diary = inject(DiaryAccessContextKey)
const auth = useAuth()
const { t, locale } = useI18n()
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const locked = computed(() => diary?.session.statusResolved.value && diary.session.state.value === 'LOCKED')
const currentYear = computed(() => Number(props.today.slice(0, 4)))
const year = ref(currentYear.value)
const today = computed(() => result.value?.today ?? props.today)
const focusDate = ref(props.today)
const result = shallowRef<HomeActivityYear | null>(null)
const totals = computed(() => new Map((unlocked.value ? result.value?.days : undefined)?.map(day => [day.date, day])))
const calendar = computed(() => activityCalendar(year.value))
const panel = ref<HTMLElement>()
const scroller = ref<HTMLElement>()
const tooltip = ref<{ date: string; x: number; y: number; above: boolean }>()
const loading = ref(false)
const failed = ref(false)
let request: AbortController | undefined

function clear() {
  request?.abort()
  request = undefined
  result.value = null
  tooltip.value = undefined
  loading.value = false
  failed.value = false
}

async function load() {
  clear()
  if (!unlocked.value || auth.state.value !== 'authenticated') return
  const active = new AbortController()
  const epoch = diary?.session.epoch.value
  request = active
  loading.value = true
  const current = () => request === active && !active.signal.aborted && unlocked.value
    && diary?.session.epoch.value === epoch && auth.state.value === 'authenticated'
  try {
    const data = await diaryLifeApi.homeActivityYear(String(year.value).padStart(4, '0'), active.signal)
    if (current()) result.value = data
  } catch (error) {
    if (current() && (!(error instanceof DiaryLifeApiError) || error.status !== 423)) failed.value = true
  } finally {
    if (current()) loading.value = false
  }
}

const stopTeardown = subscribeDiaryTeardown(clear)
watch([year, unlocked, () => diary?.session.epoch.value, () => auth.state.value], load, { flush: 'sync' })
watch(currentYear, (value, previous) => { if (year.value === previous) changeYear(value) })
onMounted(() => { void load(); void positionMonth() })
onBeforeUnmount(() => { stopTeardown(); clear() })

function monthLabel(date: string) {
  return Temporal.PlainDate.from(date).toLocaleString(language.value, { month: 'short' })
}

const dateLabels = computed(() => {
  const format = new Intl.DateTimeFormat(language.value, { timeZone: 'UTC', dateStyle: 'full' })
  return new Map(calendar.value.rows.flatMap(row => row.flatMap(date =>
    date ? [[date, format.format(new Date(`${date}T00:00:00Z`))] as const] : [])))
})
const dateLabel = (date: string) => dateLabels.value.get(date) ?? date

function count(date: string) {
  const row = totals.value.get(date)
  return row ? row.diary + row.event + row.task : 0
}

function detail(date: string) {
  if (date > today.value) return t('home.activity_future')
  if (!unlocked.value || !result.value) return ''
  const row = totals.value.get(date)
  return t('home.activity_counts', { diary: row?.diary ?? 0, events: row?.event ?? 0, tasks: row?.task ?? 0 })
}

function show(event: Event, date: string) {
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const host = panel.value?.getBoundingClientRect()
  if (!host) return
  const above = host.bottom - bounds.bottom < 54
  tooltip.value = {
    date, above,
    x: Math.max(0, Math.min(host.width, bounds.left + bounds.width / 2 - host.left)),
    y: (above ? bounds.top - 7 : bounds.bottom + 7) - host.top,
  }
}

function hide() { tooltip.value = undefined }

async function positionMonth() {
  await nextTick()
  if (!scroller.value) return
  const month = scroller.value.querySelector<HTMLElement>(`[data-month="${today.value.slice(5, 7)}"]`)
  const viewport = scroller.value.getBoundingClientRect()
  if (month) scroller.value.scrollLeft += month.getBoundingClientRect().left - viewport.left - viewport.width / 2
}

function changeYear(value: number) {
  if (value < 1 || value > currentYear.value) return
  focusDate.value = value === currentYear.value ? props.today : `${String(value).padStart(4, '0')}-01-01`
  year.value = value
  if (value === currentYear.value) void positionMonth()
  else if (scroller.value) scroller.value.scrollLeft = 0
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

function activate(event: MouseEvent, date: string) {
  show(event, date)
  if (date <= today.value) emit('locate', date)
}
</script>

<template>
  <section ref="panel" class="home-panel activity-panel" aria-labelledby="home-activity-title" :aria-busy="loading">
    <header class="home-panel-heading">
      <h2 id="home-activity-title">{{ t('home.activity') }}<small v-if="locale === 'zh'" aria-hidden="true">ACTIVITY</small></h2>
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
          <span v-for="month in calendar.months" :key="month.date" :data-month="month.date.slice(5, 7)"
            :style="{ gridColumn: month.column }">{{ monthLabel(month.date) }}</span>
        </div>
        <div role="grid" :aria-label="`${t('home.activity')} ${year}`" class="activity-grid">
          <div v-for="(row, index) in calendar.rows" :key="index" class="activity-track" role="row">
            <div v-for="(date, column) in row" :key="column" role="gridcell" :aria-hidden="!date || undefined">
              <button v-if="date" type="button" class="activity-cell" :data-activity-date="date"
                :data-level="activityLevel(count(date))" :data-future="date > today"
                :tabindex="date === focusDate ? 0 : -1" :aria-current="date === today ? 'date' : undefined"
                :aria-label="[dateLabel(date), detail(date)].filter(Boolean).join(' · ')"
                @focus="focusDate = date; show($event, date)" @blur="hide"
                @mouseenter="show($event, date)" @mouseleave="hide"
                @keydown="keydown($event, date)" @click="activate($event, date)"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
    <div v-if="tooltip" class="activity-tooltip" :class="{ 'is-above': tooltip.above }" role="tooltip"
      :style="{ '--x': tooltip.x + 'px', '--y': tooltip.y + 'px' }">
      <strong>{{ dateLabel(tooltip.date) }}</strong>
      <span v-if="detail(tooltip.date)">{{ detail(tooltip.date) }}</span>
    </div>
    <NButton v-if="locked" class="activity-status" text size="small" @click="diary?.requestAccess()">{{ t('home.activity_unlock') }}</NButton>
    <NButton v-else-if="failed" class="activity-status" text size="small" @click="load">{{ t('home.retry') }}</NButton>
  </section>
</template>

<style scoped>
.activity-panel { position: relative; }
.activity-years { display: flex; align-items: center; gap: 5px; color: var(--text); font-size: .79rem; font-variant-numeric: tabular-nums; }
.activity-years button { width: 25px; height: 28px; }
.activity-scroll { overflow-x: auto; scrollbar-width: none; }
.activity-scroll::-webkit-scrollbar { display: none; }
.activity-calendar { min-width: calc(var(--weeks) * 16px); }
.activity-track { display: grid; grid-template-columns: repeat(var(--weeks), minmax(0, 1fr)); gap: 3px; }
.activity-months { height: 21px; color: var(--text); font-size: .68rem; white-space: nowrap; }
.activity-grid { display: grid; gap: 3px; padding-bottom: 2px; }
.activity-cell {
  display: block; box-sizing: border-box; width: 100%; aspect-ratio: 1; padding: 0; border: 1px solid transparent;
  border-radius: 2px; background: color-mix(in srgb, var(--text) 13%, var(--home-panel-surface));
}
.activity-cell[data-future='true'] { background: color-mix(in srgb, var(--text) 6%, var(--home-panel-surface)); }
.activity-cell[data-level='1'] { background: color-mix(in srgb, var(--ledger-income) 32%, var(--home-panel-surface)); }
.activity-cell[data-level='2'] { background: color-mix(in srgb, var(--ledger-income) 53%, var(--home-panel-surface)); }
.activity-cell[data-level='3'] { background: color-mix(in srgb, var(--ledger-income) 74%, var(--home-panel-surface)); }
.activity-cell[data-level='4'] { background: color-mix(in srgb, var(--ledger-income) 94%, var(--home-panel-surface)); }
.activity-cell[aria-current='date'] { border-color: var(--text); }
.activity-cell:focus-visible, .activity-cell:hover { outline: 1px solid var(--text-h); outline-offset: -1px; }
.activity-cell:not([data-level='0']) { cursor: pointer; }
.activity-tooltip {
  position: absolute; z-index: 3; inset-block-start: var(--y); inset-inline-start: clamp(7.5rem, var(--x), calc(100% - 7.5rem));
  transform: translateX(-50%); width: max-content; max-width: min(15rem, 90%); padding: 6px 9px;
  border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--text-h);
  display: grid; gap: 2px; font-size: .72rem; pointer-events: none;
}
.activity-tooltip.is-above { transform: translate(-50%, -100%); }
.activity-status { margin-top: 7px; }
</style>
