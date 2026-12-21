<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NCheckbox, NCheckboxGroup, NIcon, NPopover, NTooltip } from 'naive-ui'
import { Book, Filter } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import type { DiaryHomeActivity } from '../../../shared/homeActivity'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useI18n } from '../../composables/useI18n'
import { eventEmojiSource } from '../diary/eventEmoji'
import { PARTY_POPPER_ASSET } from '../diary/deadlineReminderAssets'
import { formatLedgerCompactMoney, formatLedgerMoney, formatLedgerSignedMoney } from '../ledger/money'
import { homeActivityKey, type HomeLedgerActivity } from './activity'
import {
  dayPosition, positionDay, rangeMonths, timelineDate, timelineDay, timelineFirstDay,
  timelinePadding, timelineRange, timelineScale, type TimelineRange, type TimelineScale,
} from './timelineGeometry'
import { useTimelineRecords } from './useTimelineRecords'

const props = defineProps<{ today: string }>()
const emit = defineEmits<{ open: [row: DiaryHomeActivity] }>()
const { t, locale } = useI18n()
const diary = inject(DiaryAccessContextKey)
const locked = computed(() => diary?.session.statusResolved.value && diary.session.state.value === 'LOCKED')
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const kinds = ['diary', 'event', 'task', 'ledger'] as const
const filters = ref<string[]>([...kinds])
const scroller = ref<HTMLElement>()
const dragging = ref(false)
const focus = ref<number>()
const scale = ref<TimelineScale>('week')
const today = computed(() => timelineDay(props.today))
const origin = ref(Math.max(timelineFirstDay, today.value - 730))
const limit = ref(today.value + 730)
const left = ref(0)
const width = ref(0)
const openDay = ref<string>()
const monthRange = computed(() => {
  const dates = rangeMonths(visible.value.first, visible.value.last)
  const first = dates[0]?.replace('-', '.')
  const last = dates.at(-1)?.replace('-', '.')
  return first === last ? first : `${first} – ${last}`
})
const ledgerToday = ref<string | null>(null)
const maxDate = computed(() => ledgerToday.value && ledgerToday.value > props.today ? ledgerToday.value : props.today)
const end = computed(() => Math.min(limit.value, timelineDay(maxDate.value)))
function viewportRange(previous: TimelineRange | undefined, buffer = 0) {
  const next = timelineRange(left.value, width.value, origin.value, end.value, scale.value, buffer)
  return previous?.first === next.first && previous.last === next.last ? previous : next
}
const visible = computed<TimelineRange>(previous => viewportRange(previous))
const buffered = computed<TimelineRange>(previous => viewportRange(previous, scale.value === 'month' ? 35 : 5))
// Keep the loaded records during a mouse drag. Only its final viewport can request another window.
const dataRange = computed<TimelineRange>(previous => dragging.value && previous ? previous : buffered.value)
const { agenda, finance, failed, unlocked, retry } = useTimelineRecords(dataRange, diary, ledgerToday)
const accessKinds = computed(() => unlocked.value ? kinds : ['ledger'] as const)
const railWidth = computed(() => Math.max(width.value, x(end.value) + timelinePadding))
const recentre = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const agendaByDay = computed(() => {
  const map = new Map<string, DiaryHomeActivity[]>()
  if (!unlocked.value) return map
  for (const row of agenda.value) {
    if (!filters.value.includes(row.kind)) continue
    const group = map.get(row.date)
    if (group) group.push(row)
    else map.set(row.date, [row])
  }
  return map
})
const financeByDay = computed(() => new Map(filters.value.includes('ledger') ? finance.value.map(row => [row.date, row]) : []))
const ticks = computed(() => {
  const result: { day: number; date: string; label: string; major: boolean }[] = []
  if (scale.value === 'month') {
    for (const month of rangeMonths(buffered.value.first, buffered.value.last)) {
      const date = `${month}-01`
      const day = timelineDay(date)
      if (day < buffered.value.first) continue
      result.push({ day, date, major: true, label: Temporal.PlainDate.from(date).toLocaleString(language.value, { month: 'short' }) })
    }
  } else {
    for (let day = buffered.value.first; day <= buffered.value.last; day++) {
      const date = timelineDate(day)
      const month = date.endsWith('-01')
      result.push({ day, date, major: month || Temporal.PlainDate.from(date).dayOfWeek === 1, label: month ? date.slice(5).replace('-', '/') : date.slice(-2) })
    }
  }
  return result
})
const daily = computed(() => scale.value === 'month' ? [] : ticks.value.map(tick => ({
  ...tick,
  entries: agendaByDay.value.get(tick.date) ?? [],
  finance: financeByDay.value.get(tick.date),
})).filter(row => (row.entries.length || row.finance) && insideTrack(row.day)))
const monthly = computed(() => {
  if (scale.value !== 'month') return []
  const agendaMonths = monthGroups(agendaByDay.value.keys())
  const ledgerMonths = monthGroups(financeByDay.value.keys())
  return rangeMonths(buffered.value.first, buffered.value.last).flatMap(month => {
    const diaryDay = agendaMonths.get(month)
    const ledgerDay = ledgerMonths.get(month)
    if (diaryDay === undefined && ledgerDay === undefined) return []
    const first = timelineDay(`${month}-01`)
    const last = Math.min(end.value, first + Temporal.PlainDate.from(`${month}-01`).daysInMonth - 1)
    const day = (first + last) / 2
    return insideTrack(day, 15) ? [{ month, day, diaryDay, ledgerDay }] : []
  })
})
const maxIcons = computed(() => scale.value === 'day' ? 4 : 2)
const financeKinds = ['income', 'expense', 'repayment'] as const

function monthGroups(dates: Iterable<string>) {
  const months = new Map<string, number>()
  for (const date of dates) {
    const day = timelineDay(date)
    if (day < buffered.value.first || day > buffered.value.last) continue
    const key = date.slice(0, 7)
    const current = months.get(key)
    if (current === undefined || day < current) months.set(key, day)
  }
  return months
}

function insideTrack(day: number, inset = timelineScale[scale.value] / 2) {
  const position = x(day) - left.value
  return position >= inset - 1 && position <= width.value - inset + 1
}
function x(day: number) { return dayPosition(day, origin.value, scale.value) }
function dateLabel(date: string) { return Temporal.PlainDate.from(date).toLocaleString(language.value, { dateStyle: 'full' }) }
function activityLabel(row: DiaryHomeActivity) {
  return `${row.kind === 'diary' ? t('home.diary_entry') : row.title} · ${dateLabel(row.date)}`
}
function activityIcon(row: DiaryHomeActivity): string | undefined {
  return row.kind === 'task' ? PARTY_POPPER_ASSET : row.kind === 'event' ? eventEmojiSource(row.emoji) : undefined
}
function amounts(row: HomeLedgerActivity) {
  return financeKinds.flatMap(kind => {
    const minor = row[`${kind}Minor`]
    if (!minor) return []
    const signed = kind === 'expense' ? -minor : minor
    const value = kind === 'repayment' ? formatLedgerMoney(minor, row.currency, language.value)
      : formatLedgerSignedMoney(signed, row.currency, language.value).replace(/^-/, '−')
    const display = scale.value === 'day' || value.length <= 9 ? value
      : (kind === 'income' ? '+' : '') + formatLedgerCompactMoney(signed, row.currency).replace(/^-/, '−')
    return [{ kind, label: t(`home.${kind}`), value, display }]
  })
}

function financeLabel(row: HomeLedgerActivity) {
  return [t('home.ledger'), ...amounts(row).map(item => `${item.label} ${item.value}`), dateLabel(row.date)].join(' · ')
}

let frame = 0
let initialFrame = 0
let settle: ReturnType<typeof setTimeout> | undefined
let observer: ResizeObserver | undefined
let moveId = 0
let drag: { id: number; x: number; left: number; active: boolean } | undefined
let ignoreClick = false
let manualScroll = false
let viewAnchor: number | undefined
let pinnedToToday = true

function setBand(day: number) {
  origin.value = Math.max(timelineFirstDay, day - 730)
  limit.value = day + 730
}

function onScroll() {
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0
    if (scroller.value) {
      left.value = scroller.value.scrollLeft
      if (manualScroll) {
        viewAnchor = positionDay(left.value + width.value / 2, origin.value, scale.value)
        pinnedToToday = left.value + width.value >= railWidth.value - 2 && end.value >= today.value
      }
      if (!manualScroll && focus.value === undefined && left.value === 0 && x(today.value) > width.value) goToday()
    }
  })
  clearTimeout(settle)
  settle = setTimeout(async () => {
    const view = scroller.value
    if (!view || drag || !manualScroll || origin.value === timelineFirstDay && end.value === timelineDay(maxDate.value)) return
    const oldLeft = view.scrollLeft
    const oldOrigin = origin.value
    const nearOlder = oldLeft < width.value && oldOrigin > timelineFirstDay
    const nearNewer = railWidth.value - oldLeft - width.value < width.value && end.value < timelineDay(maxDate.value)
    if (!nearOlder && !nearNewer) return
    const operation = ++moveId
    const day = positionDay(oldLeft + width.value / 2, oldOrigin, scale.value)
    setBand(day)
    await nextTick()
    if (operation !== moveId || scroller.value !== view) return
    view.scrollLeft = oldLeft + (oldOrigin - origin.value) * timelineScale[scale.value]
    left.value = view.scrollLeft
  }, 165)
}

async function place(day: number, offset: number, animate = false) {
  clearTimeout(settle)
  const view = scroller.value
  if (!view) return
  manualScroll = false
  viewAnchor = day
  pinnedToToday = day === today.value && offset >= width.value - timelinePadding - 2
  const operation = ++moveId
  const rebased = day < origin.value + 180 || day > end.value
  if (rebased) setBand(day)
  await nextTick()
  if (operation !== moveId || view !== scroller.value) return
  if (animate && !rebased && !recentre()) view.scrollTo({ left: x(day) - offset, behavior: 'smooth' })
  else {
    view.scrollTo({ left: x(day) - offset, behavior: 'instant' })
    left.value = view.scrollLeft
  }
}

function select(day: number) { focus.value = day; openDay.value = undefined }
async function locate(date: string) {
  if (date > maxDate.value) return
  const requested = timelineDay(date)
  select(requested)
  await place(requested, width.value / 2)
  if (focus.value !== requested) return
  const target = scroller.value?.querySelector<HTMLElement>(`[data-tick="${date}"]`)
  const focusTarget = target ?? scroller.value
  focusTarget?.focus({ preventScroll: true })
  scroller.value?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: recentre() ? 'instant' : 'smooth' })
}
defineExpose({ locate })

function changeScale(next: TimelineScale) {
  if (next === scale.value) return
  const oldLeft = scroller.value?.scrollLeft ?? left.value
  const usableFocus = focus.value !== undefined && focus.value >= visible.value.first && focus.value <= visible.value.last
    ? focus.value : undefined
  const anchor = usableFocus ?? (pinnedToToday ? today.value
    : Math.min(end.value, Math.max(origin.value, positionDay(oldLeft + width.value / 2, origin.value, scale.value))))
  const offset = Math.max(0, Math.min(width.value, x(anchor) - oldLeft))
  scale.value = next
  openDay.value = undefined
  void place(anchor, offset)
}
function expand(day: number) {
  const offset = x(day) - left.value
  select(day)
  scale.value = 'week'
  void place(day, Math.max(width.value / 4, Math.min(width.value * .75, offset)))
}
function goToday() {
  focus.value = undefined
  openDay.value = undefined
  void place(today.value, Math.max(0, width.value - timelinePadding), true)
}

function pointerDown(event: PointerEvent) {
  if (event.pointerType !== 'mouse' || event.button !== 0 || !event.isPrimary) return
  ignoreClick = false
  const view = scroller.value
  if (view) drag = { id: event.pointerId, x: event.clientX, left: view.scrollLeft, active: false }
}
function pointerMove(event: PointerEvent) {
  const view = scroller.value
  if (!drag || drag.id !== event.pointerId || !view) return
  const delta = event.clientX - drag.x
  if (!drag.active && Math.abs(delta) < 6) return
  if (!drag.active) {
    drag.active = true
    ++moveId
    manualScroll = true
    view.setPointerCapture(event.pointerId)
    dragging.value = true
    openDay.value = undefined
  }
  view.scrollLeft = drag.left - delta
}
function pointerEnd(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.id) return
  ignoreClick = drag.active
  drag = undefined
  if (scroller.value) left.value = scroller.value.scrollLeft
  dragging.value = false
  if (scroller.value?.hasPointerCapture(event.pointerId)) scroller.value.releasePointerCapture(event.pointerId)
  if (ignoreClick) onScroll()
}
function registerWheel(event: WheelEvent) {
  if (!event.ctrlKey && (event.deltaX || event.shiftKey && event.deltaY)) manualScroll = true
}
function forgetUncapturedDrag() { if (drag && !drag.active) drag = undefined }
function clickCapture(event: MouseEvent) {
  if (!ignoreClick || !event.detail) return
  ignoreClick = false
  event.preventDefault()
  event.stopPropagation()
}

function keydown(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey) return
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, PageUp: -7, PageDown: 7 }
  const delta = steps[event.key]
  if (event.key === 'End') { event.preventDefault(); goToday(); return }
  if (delta === undefined) return
  event.preventDefault()
  const value = focus.value ?? positionDay(left.value + width.value / 2, origin.value, scale.value)
  const next = Math.max(timelineFirstDay, Math.min(timelineDay(maxDate.value), value + delta * (scale.value === 'month' ? 7 : 1)))
  select(next)
  if (next < visible.value.first + 1 || next > visible.value.last - 1) void place(next, width.value / 2)
}
function resize() {
  const view = scroller.value
  if (!view) return
  const oldWidth = width.value
  if (view.clientWidth === oldWidth || !view.clientWidth) return
  const anchor = focus.value !== undefined && focus.value >= visible.value.first && focus.value <= visible.value.last
    ? focus.value : viewAnchor ?? today.value
  width.value = view.clientWidth
  if (!oldWidth || pinnedToToday) goToday()
  else void place(anchor, width.value / 2)
}
const stopTeardown = subscribeDiaryTeardown(() => { openDay.value = undefined })
watch(unlocked, value => { if (!value) openDay.value = undefined }, { flush: 'sync' })
onMounted(() => {
  resize()
  // SPA/popstate restoration can run after mount. Set the initial horizontal
  // position again on the first painted frame without touching page scroll.
  initialFrame = requestAnimationFrame(() => {
    if (scroller.value && !manualScroll && focus.value === undefined) goToday()
  })
  observer = new ResizeObserver(resize)
  if (scroller.value) observer.observe(scroller.value)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(frame)
  cancelAnimationFrame(initialFrame)
  clearTimeout(settle)
  ++moveId
  stopTeardown()
})
</script>

<template>
  <section class="home-panel timeline-panel" aria-labelledby="home-timeline-title" :data-scale="scale">
    <header class="home-panel-heading">
      <h2 id="home-timeline-title">{{ t('home.timeline') }}<small v-if="locale === 'zh'" aria-hidden="true">TIMELINE</small></h2>
      <div class="timeline-actions">
        <span class="timeline-range" :title="monthRange">{{ monthRange }}</span>
        <div class="timeline-scales" role="group" :aria-label="t('home.timeline_scale')">
          <button v-for="item in (['day', 'week', 'month'] as const)" :key="item" :aria-pressed="scale === item"
            type="button" @click="changeScale(item)">{{ t(`home.timeline_${item}`) }}</button>
        </div>
        <NButton text size="small" @click="goToday">{{ t('home.today') }}</NButton>
        <NPopover trigger="click" placement="bottom-end">
          <template #trigger>
            <NButton text size="small" :aria-label="t('home.filter')" :aria-pressed="accessKinds.some(kind => !filters.includes(kind))">
              <NIcon :component="Filter" :size="17" aria-hidden="true" />
            </NButton>
          </template>
          <NCheckboxGroup v-model:value="filters" class="timeline-filters" :aria-label="t('home.filter')">
            <NCheckbox v-for="kind in accessKinds" :key="kind" :value="kind" :label="t(`home.${kind}`)" />
          </NCheckboxGroup>
        </NPopover>
      </div>
    </header>
    <div ref="scroller" class="timeline-scroll" :class="{ 'is-dragging': dragging }" tabindex="0"
      :aria-label="t('home.timeline_controls')" @scroll.passive="onScroll" @pointerdown="pointerDown" @pointermove="pointerMove"
      @pointerup="pointerEnd" @pointercancel="pointerEnd" @lostpointercapture="pointerEnd" @pointerleave="forgetUncapturedDrag"
      @click.capture="clickCapture" @wheel.passive="registerWheel" @keydown.self="keydown" @pointerdown.capture="ignoreClick = false">
      <div class="timeline-rail" :style="{ width: railWidth + 'px', '--day-width': timelineScale[scale] + 'px' }">
        <div class="timeline-axis" aria-hidden="true" />
        <div v-if="today >= buffered.first && today <= buffered.last" class="timeline-today" :style="{ left: x(today) + 'px' }" aria-hidden="true">
          <span>{{ t('home.today') }}</span>
        </div>
        <div v-if="focus !== undefined && focus >= buffered.first && focus <= buffered.last" class="timeline-selection"
          :data-selected-date="timelineDate(focus)" :style="{ left: x(focus) + 'px' }" aria-hidden="true">
          <span v-if="scale === 'month'">{{ timelineDate(focus).slice(5).replace('-', '/') }}</span>
        </div>
        <button v-for="tick in ticks" :key="tick.date" type="button" class="timeline-tick"
          :style="{ left: x(tick.day) + 'px' }" :data-tick="tick.date" :data-major="tick.major" tabindex="-1"
          :aria-label="dateLabel(tick.date)" :aria-current="tick.day === today ? 'date' : undefined" :aria-pressed="tick.day === focus"
          @click="select(tick.day)" @keydown="keydown">{{ tick.label }}</button>
        <template v-for="day in daily" :key="day.date">
          <div v-if="day.entries.length" :data-date="day.date" class="timeline-agenda" :style="{ left: x(day.day) + 'px' }">
            <NTooltip v-for="row in day.entries.slice(0, day.entries.length > maxIcons ? maxIcons - 1 : maxIcons)"
              :key="homeActivityKey(row)" :keep-alive-on-hover="false">
              <template #trigger>
                <button class="timeline-icon" type="button" :aria-label="activityLabel(row)" @click="emit('open', row)">
                  <img v-if="activityIcon(row)" :src="activityIcon(row)" width="18" height="18" alt="" draggable="false" />
                  <span v-else-if="row.kind === 'event'" aria-hidden="true">{{ row.emoji }}</span>
                  <NIcon v-else :component="Book" :size="17" aria-hidden="true" />
                </button>
              </template>
              {{ activityLabel(row) }}
            </NTooltip>
            <NPopover v-if="day.entries.length > maxIcons" trigger="click" :show="openDay === day.date"
              @update:show="openDay = $event ? day.date : undefined">
              <template #trigger>
                <button class="timeline-icon timeline-overflow" type="button" :aria-label="t('home.timeline_all_day', { date: dateLabel(day.date) })">
                  +{{ day.entries.length - maxIcons + 1 }}
                </button>
              </template>
              <ul class="timeline-day-list">
                <li v-for="row in day.entries" :key="homeActivityKey(row)">
                  <NButton text size="small" @click="openDay = undefined; emit('open', row)">{{ activityLabel(row) }}</NButton>
                </li>
              </ul>
            </NPopover>
          </div>
          <NTooltip v-if="day.finance" :keep-alive-on-hover="false">
            <template #trigger>
              <RouterLink :data-finance-date="day.date" class="timeline-finance" :style="{ left: x(day.day) + 'px' }"
                :to="{ name: 'ledger-transactions', query: { from: day.date, to: day.date } }" :aria-label="financeLabel(day.finance)">
                <span v-for="item in amounts(day.finance)" :key="item.kind" :class="`is-${item.kind}`">
                  {{ item.display }}
                </span>
              </RouterLink>
            </template>
            {{ financeLabel(day.finance) }}
          </NTooltip>
          <div class="timeline-node" :style="{ left: x(day.day) + 'px' }" aria-hidden="true" />
        </template>
        <template v-for="month in monthly" :key="month.month">
          <button v-if="month.diaryDay !== undefined" class="timeline-month-node month-agenda" type="button"
            :style="{ left: x(month.day) + 'px' }" :aria-label="`${t('home.timeline_zoom_month')} · ${t('home.diary')} · ${month.month}`"
            @click="expand(month.diaryDay)"><NIcon :component="Book" :size="16" aria-hidden="true" /></button>
          <button v-if="month.ledgerDay !== undefined" class="timeline-month-node month-finance" type="button"
            :style="{ left: x(month.day) + 'px' }" :aria-label="`${t('home.timeline_zoom_month')} · ${t('home.ledger')} · ${month.month}`"
            @click="expand(month.ledgerDay)"><span aria-hidden="true">●</span></button>
        </template>
      </div>
    </div>
    <span class="sr-only" aria-live="polite">{{ focus === undefined ? '' : dateLabel(timelineDate(focus)) }}</span>
    <footer class="timeline-status">
      <NButton v-if="locked" text size="small" @click="diary?.requestAccess()">{{ t('home.unlock_timeline') }}</NButton>
      <template v-if="failed"><span role="status">{{ t('home.load_error') }}</span><NButton text size="small" @click="retry">{{ t('home.retry') }}</NButton></template>
    </footer>
  </section>
</template>

<style scoped>
.timeline-actions, .timeline-scales { display: flex; align-items: center; gap: 8px; }
.timeline-actions { flex-wrap: wrap; justify-content: end; font-size: .75rem; color: var(--text); font-variant-numeric: tabular-nums; }
.timeline-range { white-space: nowrap; }
.timeline-scales { gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 6px; }
.timeline-scales button { min-width: 27px; height: 22px; padding: 0 4px; border: 0; border-radius: 4px; background: transparent; color: inherit; cursor: pointer; }
.timeline-scales button[aria-pressed='true'] { background: var(--home-hover); color: var(--text-h); font-weight: 650; }
.timeline-filters { display: grid; gap: 5px; }
.timeline-scroll { min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; overflow-anchor: none; cursor: grab; user-select: none; }
.timeline-scroll::-webkit-scrollbar { display: none; }
.timeline-scroll.is-dragging { cursor: grabbing; }
.timeline-rail { position: relative; height: 150px; --axis: 59px; }
.timeline-axis { position: absolute; inset: var(--axis) 0 auto; height: 1px; background: var(--border); }
.timeline-today, .timeline-selection {
  position: absolute; inset-block: 0 3px; width: 1px; background: var(--border); pointer-events: none;
}
.timeline-today span, .timeline-selection span {
  position: absolute; left: 0; transform: translateX(-50%); padding-inline: 4px;
  background: var(--home-panel-surface); color: var(--text-h); font-size: .67rem;
  font-variant-numeric: tabular-nums; white-space: nowrap;
}
.timeline-selection { inset-block: 19px 3px; width: 28px; transform: translateX(-50%); border-radius: 5px; background: var(--home-hover); }
.timeline-selection span { left: 50%; }
[data-scale='month'] .timeline-selection { width: 1px; background: var(--text); }
[data-scale='month'] .timeline-selection span { top: -7px; line-height: 1; }
.timeline-tick { position: absolute; top: calc(var(--axis) + 1px); transform: translateX(-50%); height: 26px; padding: 4px 5px 0; border: 0; background: transparent; color: var(--text); font-variant-numeric: tabular-nums; font-size: .72rem; cursor: pointer; }
.timeline-tick::before { content: ''; position: absolute; inset: 0 auto auto 50%; height: 3px; width: 1px; background: var(--border); }
.timeline-tick[data-major='true']::before { height: 6px; background: var(--text-muted); }
.timeline-tick[data-major='true'] { color: var(--text-h); }
.timeline-tick[aria-current='date'], .timeline-tick[aria-pressed='true'] { color: var(--text-h); font-weight: 700; }
.timeline-node { position: absolute; top: var(--axis); transform: translate(-50%, -40%); width: 5px; height: 5px; border-radius: 50%; background: var(--text); pointer-events: none; }
.timeline-agenda, .timeline-finance, .timeline-month-node { position: absolute; transform: translateX(-50%); }
.timeline-agenda { top: calc(var(--axis) - 35px); display: flex; gap: 2px; align-items: center; justify-content: center; }
.timeline-icon, .timeline-month-node {
  display: inline-grid; place-items: center; box-sizing: border-box; min-width: 28px; height: 28px; padding: 0 3px; border: 0;
  border-radius: 5px; color: var(--text-h); background: transparent; cursor: pointer;
}
.timeline-icon:hover, .timeline-month-node:hover, .timeline-finance:hover { background: var(--home-hover); }
.timeline-overflow { color: var(--text); font-size: .73rem; }
.timeline-finance { top: calc(var(--axis) + 28px); display: grid; justify-items: center; gap: 2px; text-decoration: none; font-size: .72rem; border-radius: 5px; padding: 3px; font-variant-numeric: tabular-nums; min-width: 27px; max-width: calc(var(--day-width) - 6px); white-space: nowrap; }
.timeline-finance span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.is-income { color: var(--ledger-income); } .is-expense { color: var(--ledger-expense); } .is-repayment { color: var(--ledger-repayment); }
.month-agenda { top: calc(var(--axis) - 35px); } .month-finance { top: calc(var(--axis) + 28px); color: var(--text); font-size: .65rem; }
.timeline-status:empty { display: none; }
.timeline-status { display: flex; gap: 8px; align-items: center; color: var(--text); font-size: .78rem; }
.timeline-day-list { list-style: none; max-height: 220px; max-width: min(320px, 75vw); overflow-y: auto; scrollbar-width: none; padding: 0; margin: 0; }
.timeline-day-list li + li { margin-top: 5px; }
.timeline-day-list :deep(button) { max-width: 100%; height: auto; white-space: normal; text-align: start; }
</style>
