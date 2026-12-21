<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NPopover, NCheckboxGroup, NCheckbox, NTooltip } from 'naive-ui'
import { ArrowUpRight, Book, CalendarEvent, Filter, ListCheck, Notebook, LayoutBoard } from '@vicons/tabler'
import { useMediaQuery } from '@vueuse/core'
import { RouterLink, useRouter } from 'vue-router'
import { addDays } from '../../shared/diaryLife'
import type { LedgerBudget } from '../../shared/ledgerBudget'
import type { DiaryHomeActivity, HomeRecentItem, HomeUpcomingItem } from '../../shared/homeActivity'
import { DiaryAccessContextKey } from '../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../composables/diary/useDiaryAccessSession'
import {
  requestDiaryEventSearchOpen, requestDiarySearchOpen, requestDiaryTaskSearchOpen,
} from '../composables/diary/useDiarySearchNavigation'
import { useI18n } from '../composables/useI18n'
import { useAuth } from '../composables/useAuth'
import { groupHomeActivity, homeActivityKey, homeActivityWindow, readHomeLedgerActivity, type HomeLedgerActivity } from '../features/home/activity'
import { getCurrentLedgerBudget, getLedgerSettings } from '../features/ledger/api'
import { formatLedgerMoney, formatLedgerSignedMoney } from '../features/ledger/money'
import { eventEmojiSource } from '../features/diary/eventEmoji'
import { PARTY_POPPER_ASSET } from '../features/diary/deadlineReminderAssets'
import HomeBudgetRing from '../features/home/HomeBudgetRing.vue'
import HomeActivityCalendar from '../features/home/HomeActivityCalendar.vue'
import HomeProjects from '../features/projects/HomeProjects.vue'
import HomeCat from '../features/home/HomeCat.vue'
import { readHomeRecent } from '../features/home/recent'
import { isWorkspaceNavigationAvailable, workspaceCompactNavigationQuery } from '../lib/workspace'
import '../features/home/homePanels.css'
import { DiaryLifeApiError, diaryLifeApi } from '../lib/diary-life-api'

const diary = inject(DiaryAccessContextKey)
const router = useRouter()
const { t, locale } = useI18n()
const auth = useAuth()
const budget = shallowRef<LedgerBudget | null>(null)
const ledger = shallowRef<HomeLedgerActivity[]>([])
const privateRows = shallowRef<DiaryHomeActivity[]>([])
const upcoming = shallowRef<HomeUpcomingItem[]>([])
const recent = shallowRef<HomeRecentItem[]>([])
const compact = useMediaQuery(workspaceCompactNavigationQuery)
const visibleRecent = computed(() => recent.value.filter(item =>
  isWorkspaceNavigationAvailable(item.kind, compact.value ? 'compact' : 'desktop')))
const kinds = ['diary', 'event', 'task', 'ledger'] as const
const icons = { task: ListCheck, event: CalendarEvent, diary: Book, note: Notebook, board: LayoutBoard }
const filters = ref<string[]>([...kinds])
const accessibleKinds = computed(() => diaryUnlocked.value ? kinds : ['ledger'] as const)
const days = computed(() => groupHomeActivity([
  ...ledger.value, ...(diaryUnlocked.value ? privateRows.value : []),
].filter(row => filters.value.includes(row.kind))).map(day => ({
  date: day.date,
  diary: day.entries.filter((entry): entry is DiaryHomeActivity => entry.kind !== 'ledger'),
  finance: day.entries.find((entry): entry is HomeLedgerActivity => entry.kind === 'ledger'),
})))
const today = ref(Temporal.Now.plainDateISO().toString())
const upcomingToday = ref(today.value)
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const monthLabel = computed(() => today.value.slice(0, 7).replace('-', '.'))
const pageDate = computed(() => today.value.replaceAll('-', '.') + ' '
  + Temporal.PlainDate.from(today.value).toLocaleString('en', { weekday: 'short' }).toUpperCase())
const upcomingLoading = ref(false)
const upcomingFailed = ref(false)
const recentLoading = ref(false)
const recentFailed = ref(false)
let nextEnd: string | undefined
const loading = ref(false)
const publicFailed = ref(false)
const privateFailed = ref(false)
const failed = computed(() => publicFailed.value || (diaryUnlocked.value && privateFailed.value))
const diaryUnlocked = computed(() => diary?.session.isUnlocked.value === true)
const locked = computed(() => diary?.session.statusResolved.value && diary.session.state.value === 'LOCKED')
let request: AbortController | undefined
let budgetRequest: AbortController | undefined
let diaryRequest: AbortController | undefined
let upcomingRequest: AbortController | undefined
let recentRequest: AbortController | undefined
let mounted = false
let timelineJump: AbortController | undefined
const timeline = ref<HTMLElement>()
const jumpFailed = ref(false)

function clearDiary(): void {
  timelineJump?.abort()
  timelineJump = undefined
  jumpFailed.value = false
  diaryRequest?.abort()
  diaryRequest = undefined
  privateRows.value = []
  privateFailed.value = false
  upcomingRequest?.abort()
  upcomingRequest = undefined
  upcoming.value = []
  upcomingLoading.value = false
  upcomingFailed.value = false
}

async function loadUpcoming(): Promise<void> {
  if (!mounted || !diaryUnlocked.value || auth.state.value !== 'authenticated') return
  upcomingRequest?.abort()
  const active = new AbortController()
  const epoch = diary?.session.epoch.value
  upcomingRequest = active
  upcomingLoading.value = true
  upcomingFailed.value = false
  const current = () => upcomingRequest === active && !active.signal.aborted
    && diaryUnlocked.value && diary?.session.epoch.value === epoch
  try {
    const result = await diaryLifeApi.homeUpcoming(active.signal)
    if (current()) {
      upcomingToday.value = result.today
      upcoming.value = result.items
    }
  } catch (error) {
    if (current() && (!(error instanceof DiaryLifeApiError) || error.status !== 423)) upcomingFailed.value = true
  } finally {
    if (current()) upcomingLoading.value = false
  }
}

async function loadRecent(): Promise<void> {
  if (!mounted || auth.state.value !== 'authenticated') return
  recentRequest?.abort()
  const active = new AbortController()
  recentRequest = active
  recentLoading.value = true
  recentFailed.value = false
  try {
    const items = await readHomeRecent(active.signal)
    if (!active.signal.aborted) recent.value = items
  } catch {
    if (!active.signal.aborted) recentFailed.value = true
  } finally {
    if (!active.signal.aborted) recentLoading.value = false
  }
}

const stopDiaryTeardown = subscribeDiaryTeardown(clearDiary)

async function loadWindow(): Promise<void> {
  if (!mounted || auth.state.value !== 'authenticated') return
  request?.abort()
  const active = new AbortController()
  request = active
  loading.value = true
  publicFailed.value = false
  privateFailed.value = false
  // Home shows each module's business dates, even when its configured day
  // differs from the browser's day around midnight.
  let ledgerToday: string | undefined
  try {
    const settings = await getLedgerSettings(active.signal)
    if (settings) ledgerToday = Temporal.Now.plainDateISO(settings.timezone).toString()
  } catch {
    if (active.signal.aborted) return
    publicFailed.value = true
  }
  if (!mounted || active.signal.aborted) return
  const browserToday = Temporal.Now.plainDateISO().toString()
  today.value = browserToday
  const window = homeActivityWindow(nextEnd ?? (ledgerToday && ledgerToday > browserToday ? ledgerToday : browserToday))
  const protectedRequest = diaryUnlocked.value ? new AbortController() : undefined
  diaryRequest?.abort()
  diaryRequest = protectedRequest
  const diaryEpoch = diary?.session.epoch.value
  const [publicResult, privateResult] = await Promise.allSettled([
    ledgerToday ? readHomeLedgerActivity(window.start, window.end, ledgerToday, active.signal) : Promise.resolve([]),
    protectedRequest
      ? diaryLifeApi.homeActivity(window.start, window.end, protectedRequest.signal)
      : Promise.resolve(undefined),
  ])
  if (active.signal.aborted || request !== active || auth.state.value !== 'authenticated') return
  if (publicResult.status === 'fulfilled') {
    ledger.value = [...ledger.value.filter(row => row.date < window.start || row.date > window.end), ...publicResult.value]
  } else {
    publicFailed.value = true
  }
  if (protectedRequest && diaryRequest === protectedRequest && !protectedRequest.signal.aborted && diaryUnlocked.value && diary?.session.epoch.value === diaryEpoch) {
    if (privateResult.status === 'fulfilled') {
      privateRows.value = [...privateRows.value.filter(row => row.date < window.start || row.date > window.end), ...(privateResult.value?.items ?? [])]
    } else if (!(privateResult.reason instanceof DiaryLifeApiError) || privateResult.reason.status !== 423) {
      privateFailed.value = true
    }
  }
  if (!failed.value) nextEnd = addDays(window.start, -1)
  loading.value = false
}

/** A heatmap jump requests at most one civil day; it never advances the
 * history cursor or fetches intermediate pages. */
async function locateTimelineDate(date: string): Promise<void> {
  if (!mounted || !diaryUnlocked.value || auth.state.value !== 'authenticated') return
  timelineJump?.abort()
  const active = new AbortController()
  const epoch = diary?.session.epoch.value
  timelineJump = active
  jumpFailed.value = false
  const current = () => timelineJump === active && !active.signal.aborted && diaryUnlocked.value
    && diary?.session.epoch.value === epoch && auth.state.value === 'authenticated'
  function focusDay() {
    const row = timeline.value?.querySelector<HTMLElement>(`[data-date="${date}"] h3`)
    if (!row) return false
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'center', behavior: 'instant' })
    return true
  }

  try {
    // Restore only the filters needed for the selected date's protected records.
    const result = privateRows.value.some(row => row.date === date)
      ? { items: privateRows.value.filter(row => row.date === date) }
      : await diaryLifeApi.homeActivity(date, date, active.signal)
    if (!current()) return
    if (!result.items.length) throw new Error('The selected day no longer has activity')
    filters.value = [...new Set([...filters.value, ...result.items.map(row => row.kind)])]
    privateRows.value = [...privateRows.value.filter(row => row.date !== date), ...result.items]
    await nextTick()
    if (current() && !focusDay()) jumpFailed.value = true
  } catch (error) {
    if (current() && (!(error instanceof DiaryLifeApiError) || error.status !== 423)) jumpFailed.value = true
  }
  if (current() && jumpFailed.value) {
    await nextTick()
    if (current()) timeline.value?.querySelector<HTMLElement>('[role="status"]')?.focus()
  }
}

async function loadBudget(): Promise<void> {
  if (!mounted || auth.state.value !== 'authenticated') return
  budgetRequest?.abort()
  const active = new AbortController()
  budgetRequest = active
  try {
    const result = await getCurrentLedgerBudget(active.signal)
    if (!active.signal.aborted && budgetRequest === active && auth.state.value === 'authenticated') budget.value = result
  } catch {
    if (!active.signal.aborted && budgetRequest === active) budget.value = null
  }
}

function reload(): void {
  clearDiary()
  ledger.value = []
  nextEnd = undefined
  void loadWindow()
  void loadUpcoming()
}

watch([diaryUnlocked, () => diary?.session.epoch.value], ([unlocked]) => {
  if (unlocked) reload()
  else clearDiary()
})
watch(() => auth.state.value, (state) => {
  if (state === 'authenticated') { reload(); void loadRecent(); void loadBudget() }
  else {
    request?.abort()
    budgetRequest?.abort()
    ledger.value = []
    budget.value = null
    clearDiary()
    recentRequest?.abort()
    recent.value = []
  }
}, { flush: 'sync' })
onMounted(() => { mounted = true; reload(); void loadRecent(); void loadBudget() })
onBeforeUnmount(() => {
  mounted = false
  request?.abort()
  budgetRequest?.abort()
  recentRequest?.abort()
  clearDiary()
  stopDiaryTeardown()
})

function dayLabel(date: string): string {
  return Temporal.PlainDate.from(date).toLocaleString(language.value, { dateStyle: 'full' })
}
function shortDate(date: string): string {
  return Temporal.PlainDate.from(date).toLocaleString(language.value, { month: 'short', day: 'numeric' })
}
function weekday(date: string): string {
  return Temporal.PlainDate.from(date).toLocaleString(language.value, { weekday: 'short' })
}
function recentTime(value: number): string {
  const date = Temporal.Instant.fromEpochMilliseconds(value).toZonedDateTimeISO(Temporal.Now.timeZoneId()).toPlainDate().toString()
  return date === today.value
    ? `${t('home.today')} ${new Intl.DateTimeFormat(language.value, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(value)}`
    : shortDate(date)
}
const ledgerKinds = ['income', 'expense', 'repayment'] as const
function ledgerAmounts(row: HomeLedgerActivity) {
  return ledgerKinds.flatMap(kind => {
    const minor = row[`${kind}Minor`]
    if (minor === 0) return []
    const amount = kind === 'repayment' ? formatLedgerMoney(minor, row.currency, language.value)
      : formatLedgerSignedMoney(kind === 'expense' ? -minor : minor, row.currency, language.value).replace(/^-/, '−')
    return [{ kind, amount, label: t(`home.${kind}`) }]
  })
}
function activityIcon(row: DiaryHomeActivity): string | undefined {
  if (row.kind === 'task') return PARTY_POPPER_ASSET
  if (row.kind === 'event') return eventEmojiSource(row.emoji)
  return undefined
}
function activityLabel(row: DiaryHomeActivity): string {
  return row.kind === 'diary' ? t('home.diary_entry') : row.title
}

async function enterDiary(open: () => void): Promise<void> {
  if (!diaryUnlocked.value) return
  const epoch = diary?.session.epoch.value
  if (await router.push({ name: 'diary' }).catch(() => true)) return
  await nextTick()
  if (router.currentRoute.value.name === 'diary' && diaryUnlocked.value && diary?.session.epoch.value === epoch) open()
}

function openUpcoming(item: HomeUpcomingItem): void {
  void enterDiary(() => {
    if (item.kind === 'event') requestDiaryEventSearchOpen({ eventId: item.id, date: item.date, occurrenceDate: item.occurrenceDate })
    else if (item.occurrenceDate) requestDiaryTaskSearchOpen({ seriesId: item.id, date: item.date, occurrenceDate: item.occurrenceDate })
    else requestDiaryTaskSearchOpen({ taskId: item.id, date: null })
  })
}

function openDiary(row: DiaryHomeActivity): void {
  void enterDiary(() => {
    if (row.kind === 'diary') requestDiarySearchOpen({ date: row.date })
    else if (row.kind === 'event') requestDiaryEventSearchOpen({ eventId: row.eventId, date: row.date, occurrenceDate: row.date })
    else if ('seriesId' in row) requestDiaryTaskSearchOpen({ seriesId: row.seriesId, date: row.date, occurrenceDate: row.occurrenceDate })
    else requestDiaryTaskSearchOpen({ taskId: row.taskId, date: null })
  })
}
</script>

<template>
  <article class="home-page" aria-labelledby="home-title">
    <header class="home-page-heading">
      <h1 id="home-title" class="sr-only">HOME</h1>
      <HomeCat />
      <time :datetime="today">{{ pageDate }}</time>
    </header>

    <HomeProjects />
    <HomeActivityCalendar :today="today" @locate="locateTimelineDate" />

    <div class="home-overview">
      <section class="home-panel" aria-labelledby="home-upcoming-title">
        <header class="home-panel-heading">
          <h2 id="home-upcoming-title">
            {{ t('home.upcoming') }}<small v-if="locale === 'zh'" aria-hidden="true">UPCOMING</small>
          </h2>
        </header>
        <ul v-if="diaryUnlocked && upcoming.length" class="home-overview-list">
          <li v-for="item in upcoming" :key="`${item.kind}:${item.id}:${item.occurrenceDate ?? ''}`">
            <button class="home-overview-row" type="button" @click="openUpcoming(item)">
              <NIcon :component="icons[item.kind]" :size="17" aria-hidden="true" />
              <span class="home-overview-name">{{ item.title }}</span>
              <time :datetime="item.date">{{ item.date === upcomingToday ? t('home.today') : shortDate(item.date) }}</time>
            </button>
          </li>
        </ul>
        <p v-else-if="!upcomingLoading && !upcomingFailed && !locked" class="home-state">{{ t('home.upcoming_empty') }}</p>
        <NButton v-if="upcomingFailed" text size="small" @click="loadUpcoming">{{ t('home.retry') }}</NButton>
        <NButton v-if="locked" text size="small" @click="diary?.requestAccess()">{{ t('home.unlock_diary') }}</NButton>
      </section>

      <section class="home-panel" aria-labelledby="home-recent-title">
        <header class="home-panel-heading">
          <h2 id="home-recent-title">
            {{ t('home.recent') }}<small v-if="locale === 'zh'" aria-hidden="true">RECENT</small>
          </h2>
        </header>
        <ul v-if="visibleRecent.length" class="home-overview-list">
          <li v-for="item in visibleRecent" :key="`${item.kind}:${item.id}`">
            <RouterLink
              class="home-overview-row"
              :to="item.kind === 'note' ? { name: 'note-editor', params: { noteId: item.id } } : { name: 'board-editor', params: { boardId: item.id } }"
            >
              <NIcon :component="icons[item.kind]" :size="17" aria-hidden="true" />
              <span class="home-recent-kind">{{ t(`home.${item.kind}`) }}</span>
              <span class="home-overview-name">{{ item.title }}</span>
              <time :datetime="new Date(item.openedAt).toISOString()">{{ recentTime(item.openedAt) }}</time>
            </RouterLink>
          </li>
        </ul>
        <p v-else-if="!recentLoading && !recentFailed" class="home-state">{{ t('home.recent_empty') }}</p>
        <NButton v-if="recentFailed" text size="small" @click="loadRecent">{{ t('home.retry') }}</NButton>
      </section>
    </div>

    <section v-if="budget?.budgetMinor != null" class="home-panel" aria-labelledby="home-budget-title">
      <header class="home-panel-heading">
        <h2 id="home-budget-title">BUDGET</h2>
        <div class="home-timeline-actions">
          <span>{{ budget.month.replace('-', '.') }}</span>
          <RouterLink :to="{ name: 'ledger-budget' }" custom v-slot="{ href, navigate }">
            <NButton tag="a" text size="small" :href="href" :aria-label="t('ledger.budget.manage')" @click="navigate">
              <NIcon :component="ArrowUpRight" :size="17" aria-hidden="true" />
            </NButton>
          </RouterLink>
        </div>
      </header>
      <HomeBudgetRing :budget="budget" />
    </section>

    <section ref="timeline" class="home-panel home-timeline" aria-labelledby="home-timeline-title">
      <header class="home-panel-heading">
        <h2 id="home-timeline-title">
          {{ t('home.timeline') }}<small v-if="locale === 'zh'" aria-hidden="true">TIMELINE</small>
        </h2>
        <div class="home-timeline-actions">
          <span>{{ monthLabel }}</span>
          <NPopover trigger="click" placement="bottom-end">
            <template #trigger>
              <NButton text size="small" :aria-label="t('home.filter')" :aria-pressed="accessibleKinds.some(kind => !filters.includes(kind))">
                <NIcon :component="Filter" :size="17" aria-hidden="true" />
              </NButton>
            </template>
            <NCheckboxGroup v-model:value="filters" class="home-filters" :aria-label="t('home.filter')">
              <NCheckbox v-for="kind in accessibleKinds" :key="kind" :value="kind" :label="t(`home.${kind}`)" />
            </NCheckboxGroup>
          </NPopover>
        </div>
      </header>

      <div class="home-timeline-viewport" :aria-busy="loading">
        <p v-if="jumpFailed" role="status" tabindex="-1" class="home-state">{{ t('home.load_error') }}</p>
        <NButton v-if="locked" text size="small" @click="diary?.requestAccess()">{{ t('home.unlock_timeline') }}</NButton>
        <p v-else-if="!days.length && !loading && !failed" class="home-state">{{ t('home.empty') }}</p>
        <div v-for="(day, index) in days" :key="day.date" class="home-day" :data-date="day.date">
          <div
            v-if="day.date.slice(0, 7) !== (index === 0 ? today.slice(0, 7) : days[index - 1]?.date.slice(0, 7))"
            class="home-month-divider"
          >{{ day.date.slice(0, 7).replace('-', '.') }}</div>
          <div class="home-day-columns">
            <h3 tabindex="-1">
              <time :datetime="day.date" :aria-label="dayLabel(day.date)">
                <strong>{{ day.date.slice(-2) }}</strong>
                <span>{{ weekday(day.date) }}</span>
              </time>
            </h3>
            <div class="home-day-agenda">
              <NTooltip v-for="row in day.diary" :key="homeActivityKey(row)" :keep-alive-on-hover="false">
                <template #trigger>
                  <button type="button" class="home-day-icon" :aria-label="activityLabel(row)" @click="openDiary(row)">
                    <img v-if="activityIcon(row)" :src="activityIcon(row)" width="19" height="19" alt="" />
                    <span v-else-if="row.kind === 'event'" aria-hidden="true">{{ row.emoji }}</span>
                    <NIcon v-else :component="Book" :size="18" aria-hidden="true" />
                  </button>
                </template>
                {{ activityLabel(row) }}
              </NTooltip>
            </div>
            <div class="home-day-finance">
              <RouterLink
                v-if="day.finance" class="home-day-money"
                :to="{ name: 'ledger-transactions', query: { from: day.date, to: day.date } }"
                :aria-label="`${t('home.ledger')} · ${ledgerAmounts(day.finance).map(entry => `${entry.label} ${entry.amount}`).join(' · ')}`"
              >
                <NTooltip v-for="entry in ledgerAmounts(day.finance)" :key="entry.kind" :keep-alive-on-hover="false">
                  <template #trigger><span :class="`is-${entry.kind}`">{{ entry.amount }}</span></template>
                  {{ entry.label }}
                </NTooltip>
              </RouterLink>
            </div>
          </div>
        </div>
        <footer class="home-pagination">
          <p v-if="failed" role="status" class="home-state">{{ t('home.load_error') }}</p>
          <NButton text :loading="loading" :disabled="loading" @click="loadWindow">
            {{ t(failed ? 'home.retry' : 'home.load_earlier') }}
          </NButton>
        </footer>
      </div>
    </section>
  </article>
</template>

<style scoped>
.home-page {
  display: grid;
  gap: var(--home-panel-gap);
  width: min(100%, 1240px);
  box-sizing: border-box;
  margin: 0 auto;
  padding: 26px 28px 24px;
}
.home-page-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 2px;
}
.home-page-heading time { flex: none; }
.home-page-heading time, .home-timeline-actions { color: var(--text); font-size: .79rem; font-variant-numeric: tabular-nums; }
.home-overview {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: stretch;
  gap: var(--home-panel-gap);
}
.home-overview-list { margin: 0; padding: 0; list-style: none; }
.home-overview-list li + li { border-top: 1px solid var(--home-divider); }
.home-overview-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  min-height: 35px;
  padding: 5px 4px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text);
  text-align: start;
  text-decoration: none;
  font: inherit;
  font-size: .85rem;
  cursor: pointer;
}
.home-overview-row:hover { background: var(--home-hover); color: var(--text-h); }
.home-overview-row > :first-child { flex: none; color: var(--text); }
.home-overview-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-recent-kind, .home-overview-row time { flex: none; color: var(--text); font-size: .73rem; }
.home-timeline { display: flex; min-height: 0; flex-direction: column; }
.home-timeline-actions { display: flex; align-items: center; gap: 12px; }
.home-timeline-actions :deep(button) { min-width: 26px; min-height: 26px; }
.home-timeline-actions :deep([aria-pressed='true']) { color: var(--accent); }
.home-filters { display: grid; gap: 8px; padding: 4px; }
.home-timeline-viewport { min-height: 0; }
.home-day { padding: 5px 0; border-top: 1px solid var(--home-divider); }
.home-day-columns {
  display: grid;
  grid-template-columns: 54px repeat(2, minmax(0, 1fr));
  align-items: center;
  column-gap: 10px;
  min-height: 37px;
}
.home-month-divider { margin: 1px 0 4px; color: var(--text); font-size: .73rem; }
.home-day h3 { margin: 0; font-size: inherit; }
.home-day time { display: grid; justify-items: start; line-height: 1.18; }
.home-day time strong { color: var(--text-h); font-size: 1rem; font-variant-numeric: tabular-nums; }
.home-day time span { color: var(--text); font-size: .67rem; font-weight: 400; }
.home-day-agenda, .home-day-money { display: flex; flex-wrap: wrap; align-items: center; min-width: 0; }
.home-day-agenda { gap: 2px 5px; }
.home-day-icon {
  display: grid;
  place-items: center;
  flex: 0 0 30px;
  height: 30px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.home-day-icon img { display: block; object-fit: contain; }
.home-day-money {
  gap: 1px 11px;
  border-radius: 5px;
  width: fit-content;
  max-width: 100%;
  padding: 4px 3px;
  font-size: .79rem;
  font-variant-numeric: tabular-nums;
  text-decoration: none;
}
.home-day-money > span { min-width: 0; overflow-wrap: anywhere; }
.home-day-icon:hover, .home-day-money:hover { background: var(--home-hover); }
.home-day-money .is-income { color: var(--ledger-income); }
.home-day-money .is-expense { color: var(--ledger-expense); }
.home-day-money .is-repayment { color: var(--ledger-repayment); }
.home-state { margin: 0; padding: 6px 0; }
.home-pagination { padding-top: 10px; }
@media (max-width: 700px) {
  .home-overview { grid-template-columns: minmax(0, 1fr); }
  .home-page { padding: 26px 16px 24px; }
  .home-day-columns { grid-template-columns: 35px repeat(2, minmax(0, 1fr)); column-gap: 8px; }
  .home-day-money { gap: 1px 8px; }
}
@media (max-width: 340px) {
  .home-day-columns { grid-template-columns: 35px minmax(0, 1fr); grid-template-rows: auto auto; }
  .home-day-columns > h3 { grid-row: 1 / 3; }
  .home-day-agenda, .home-day-finance { grid-column: 2; }
}
</style>
