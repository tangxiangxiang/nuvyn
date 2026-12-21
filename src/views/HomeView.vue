<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NPopover, NCheckboxGroup, NCheckbox } from 'naive-ui'
import { Book, CalendarEvent, Filter, ListCheck, Notebook, Receipt, LayoutBoard } from '@vicons/tabler'
import { useMediaQuery } from '@vueuse/core'
import { RouterLink, useRouter } from 'vue-router'
import { addDays } from '../../shared/diaryLife'
import type { DiaryHomeActivity, HomeRecentItem, HomeUpcomingItem } from '../../shared/homeActivity'
import { DiaryAccessContextKey } from '../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../composables/diary/useDiaryAccessSession'
import {
  requestDiaryEventSearchOpen, requestDiarySearchOpen, requestDiaryTaskSearchOpen,
} from '../composables/diary/useDiarySearchNavigation'
import { useI18n } from '../composables/useI18n'
import { useAuth } from '../composables/useAuth'
import { groupHomeActivity, homeActivityKey, homeActivityWindow, readHomeLedgerActivity, type HomeLedgerActivity } from '../features/home/activity'
import { getLedgerSettings } from '../features/ledger/api'
import HomeProjects from '../features/projects/HomeProjects.vue'
import HomeCat from '../features/home/HomeCat.vue'
import { readHomeRecent } from '../features/home/recent'
import { isWorkspaceNavigationAvailable, workspaceCompactNavigationQuery } from '../lib/workspace'
import '../features/home/homePanels.css'
import { formatLedgerMoney } from '../features/ledger/money'
import { DiaryLifeApiError, diaryLifeApi } from '../lib/diary-life-api'

const diary = inject(DiaryAccessContextKey)
const router = useRouter()
const { t, locale } = useI18n()
const auth = useAuth()
const ledger = shallowRef<HomeLedgerActivity[]>([])
const privateRows = shallowRef<DiaryHomeActivity[]>([])
const upcoming = shallowRef<HomeUpcomingItem[]>([])
const recent = shallowRef<HomeRecentItem[]>([])
const compact = useMediaQuery(workspaceCompactNavigationQuery)
const visibleRecent = computed(() => recent.value.filter(item =>
  isWorkspaceNavigationAvailable(item.kind, compact.value ? 'compact' : 'desktop')))
const kinds = ['diary', 'event', 'task', 'ledger'] as const
const icons = { task: ListCheck, event: CalendarEvent, diary: Book, ledger: Receipt, note: Notebook, board: LayoutBoard }
const filters = ref<string[]>([...kinds])
const accessibleKinds = computed(() => diaryUnlocked.value ? kinds : ['ledger'] as const)
const days = computed(() => groupHomeActivity([
  ...ledger.value, ...(diaryUnlocked.value ? privateRows.value : []),
].filter(row => filters.value.includes(row.kind))))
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
let diaryRequest: AbortController | undefined
let upcomingRequest: AbortController | undefined
let recentRequest: AbortController | undefined
let mounted = false

function clearDiary(): void {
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
  if (state === 'authenticated') { reload(); void loadRecent() }
  else {
    request?.abort()
    clearDiary()
    ledger.value = []
    recentRequest?.abort()
    recent.value = []
  }
}, { flush: 'sync' })
onMounted(() => { mounted = true; reload(); void loadRecent() })
onBeforeUnmount(() => {
  mounted = false
  request?.abort()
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
  return ledgerKinds.filter(kind => row[`${kind}Minor`] !== 0).map(kind => ({
    kind, amount: formatLedgerMoney(row[`${kind}Minor`], row.currency, language.value),
  }))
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

    <section class="home-panel home-timeline" aria-labelledby="home-timeline-title">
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
        <p v-if="!days.length && !loading && !failed" class="home-state">{{ t('home.empty') }}</p>
        <div v-for="(day, index) in days" :key="day.date" class="home-day" :data-date="day.date">
          <div
            v-if="day.date.slice(0, 7) !== (index === 0 ? today.slice(0, 7) : days[index - 1]?.date.slice(0, 7))"
            class="home-month-divider"
          >{{ day.date.slice(0, 7).replace('-', '.') }}</div>
          <h3>
            <time :datetime="day.date" :aria-label="dayLabel(day.date)">
              <strong>{{ day.date.slice(-2) }}</strong>
              <span>{{ weekday(day.date) }}</span>
            </time>
          </h3>
          <ul class="home-rows">
            <li v-for="row in day.entries" :key="homeActivityKey(row)">
              <RouterLink
                v-if="row.kind === 'ledger'" class="home-row home-ledger-row"
                :to="{ name: 'ledger-transactions', query: { from: row.date, to: row.date } }"
              >
                <NIcon :component="icons.ledger" :size="17" aria-hidden="true" />
                <span>{{ t('home.ledger') }}</span>
                <span class="home-ledger-summary">
                  <span v-for="entry in ledgerAmounts(row)" :key="entry.kind" class="home-ledger-metric">
                    {{ t(`home.${entry.kind}`) }}
                    <strong :class="`is-${entry.kind}`">{{ entry.amount }}</strong>
                  </span>
                </span>
              </RouterLink>
              <button v-else type="button" class="home-row" @click="openDiary(row)">
                <NIcon :component="icons[row.kind]" :size="17" aria-hidden="true" />
                <span>{{ row.kind === 'diary' ? t('home.diary_entry') : row.title }}</span>
                <span class="home-row-kind" aria-hidden="true">{{ t(`home.${row.kind}`) }}</span>
              </button>
            </li>
          </ul>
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
.home-page-heading time, .home-timeline-actions { color: var(--text); font-size: .79rem; font-variant-numeric: tabular-nums; }
.home-overview {
  display: grid;
  grid-template-columns: minmax(0, 41fr) minmax(0, 59fr);
  align-items: stretch;
  gap: var(--home-panel-gap);
}
.home-overview-list, .home-rows { margin: 0; padding: 0; list-style: none; }
.home-overview-list li + li { border-top: 1px solid var(--home-divider); }
.home-overview-row, .home-row {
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
.home-overview-row:hover, .home-row:hover { background: var(--home-hover); color: var(--text-h); }
.home-overview-row > :first-child, .home-row > :first-child { flex: none; color: var(--text); }
.home-overview-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-recent-kind, .home-row-kind, .home-overview-row time { flex: none; color: var(--text); font-size: .73rem; }
.home-timeline { display: flex; min-height: 0; flex-direction: column; }
.home-timeline-actions { display: flex; align-items: center; gap: 12px; }
.home-timeline-actions :deep(button) { min-width: 26px; min-height: 26px; }
.home-timeline-actions :deep([aria-pressed='true']) { color: var(--accent); }
.home-filters { display: grid; gap: 8px; padding: 4px; }
.home-timeline-viewport { min-height: 0; }
.home-day { display: grid; grid-template-columns: 68px minmax(0, 1fr); padding: 10px 0; border-top: 1px solid var(--home-divider); }
.home-month-divider { grid-column: 1 / -1; margin-bottom: 5px; color: var(--text); font-size: .73rem; }
.home-day h3 { margin: 0; padding-top: 5px; font-size: inherit; }
.home-day time { display: grid; justify-items: start; line-height: 1.28; }
.home-day time strong { color: var(--text-h); font-size: 1.05rem; font-variant-numeric: tabular-nums; }
.home-day time span { color: var(--text); font-size: .67rem; font-weight: 400; }
.home-row > :nth-child(2) { min-width: 0; overflow-wrap: anywhere; }
.home-row-kind { margin-inline-start: auto; }
.home-ledger-row, .home-ledger-summary, .home-state { color: var(--text); font-size: .78rem; }
.home-ledger-row { max-width: 540px; }
.home-ledger-row > :nth-child(2) { flex: none; }
.home-ledger-summary { display: flex; flex-wrap: wrap; gap: 3px 14px; min-width: 0; font-variant-numeric: tabular-nums; }
.home-ledger-metric strong { margin-inline-start: .2em; overflow-wrap: anywhere; font-weight: 650; }
.home-ledger-metric .is-income { color: var(--ledger-income); }
.home-ledger-metric .is-expense { color: var(--ledger-expense); }
.home-ledger-metric .is-repayment { color: var(--ledger-repayment); }
.home-state { margin: 0; padding: 6px 0; }
.home-pagination { padding-top: 10px; }
@media (max-width: 700px) {
  .home-overview { grid-template-columns: minmax(0, 1fr); }
  .home-page { padding: 26px 16px 24px; }
  .home-day { grid-template-columns: 48px minmax(0, 1fr); }
  .home-row { gap: 6px; }
  .home-row-kind { display: none; }
}
</style>
