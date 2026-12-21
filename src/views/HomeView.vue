<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ArrowUpRight, CalendarEvent, ListCheck, Notebook, LayoutBoard } from '@vicons/tabler'
import { useMediaQuery } from '@vueuse/core'
import { RouterLink, useRouter } from 'vue-router'
import type { LedgerBudget } from '../../shared/ledgerBudget'
import type { DiaryHomeActivity, HomeRecentItem, HomeUpcomingItem } from '../../shared/homeActivity'
import { DiaryAccessContextKey } from '../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../composables/diary/useDiaryAccessSession'
import {
  requestDiaryEventSearchOpen, requestDiarySearchOpen, requestDiaryTaskSearchOpen,
} from '../composables/diary/useDiarySearchNavigation'
import { useI18n } from '../composables/useI18n'
import { useAuth } from '../composables/useAuth'
import { getCurrentLedgerBudget } from '../features/ledger/api'
import HomeBudgetRing from '../features/home/HomeBudgetRing.vue'
import HomeTimeline from '../features/home/HomeTimeline.vue'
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
const upcoming = shallowRef<HomeUpcomingItem[]>([])
const recent = shallowRef<HomeRecentItem[]>([])
const compact = useMediaQuery(workspaceCompactNavigationQuery)
const visibleRecent = computed(() => recent.value.filter(item =>
  isWorkspaceNavigationAvailable(item.kind, compact.value ? 'compact' : 'desktop')))
const icons = { task: ListCheck, event: CalendarEvent, note: Notebook, board: LayoutBoard }
const timeline = ref<InstanceType<typeof HomeTimeline>>()
const today = ref(Temporal.Now.plainDateISO().toString())
const upcomingToday = ref(today.value)
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const pageDate = computed(() => today.value.replaceAll('-', '.') + ' '
  + Temporal.PlainDate.from(today.value).toLocaleString('en', { weekday: 'short' }).toUpperCase())
const upcomingLoading = ref(false)
const upcomingFailed = ref(false)
const recentLoading = ref(false)
const recentFailed = ref(false)
const diaryUnlocked = computed(() => diary?.session.isUnlocked.value === true)
const locked = computed(() => diary?.session.statusResolved.value && diary.session.state.value === 'LOCKED')
let budgetRequest: AbortController | undefined
let upcomingRequest: AbortController | undefined
let recentRequest: AbortController | undefined
let mounted = false

function clearDiary(): void {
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

watch([diaryUnlocked, () => diary?.session.epoch.value], ([unlocked]) => {
  if (unlocked) void loadUpcoming()
  else clearDiary()
})
watch(() => auth.state.value, (state) => {
  if (state === 'authenticated') { void loadUpcoming(); void loadRecent(); void loadBudget() }
  else {
    budgetRequest?.abort()
    budget.value = null
    clearDiary()
    recentRequest?.abort()
    recent.value = []
  }
}, { flush: 'sync' })
onMounted(() => { mounted = true; void loadUpcoming(); void loadRecent(); void loadBudget() })
onBeforeUnmount(() => {
  mounted = false
  budgetRequest?.abort()
  recentRequest?.abort()
  clearDiary()
  stopDiaryTeardown()
})

function shortDate(date: string): string {
  return Temporal.PlainDate.from(date).toLocaleString(language.value, { month: 'short', day: 'numeric' })
}
function recentTime(value: number): string {
  const date = Temporal.Instant.fromEpochMilliseconds(value).toZonedDateTimeISO(Temporal.Now.timeZoneId()).toPlainDate().toString()
  return date === today.value
    ? `${t('home.today')} ${new Intl.DateTimeFormat(language.value, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(value)}`
    : shortDate(date)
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
    <HomeActivityCalendar :today="today" @locate="timeline?.locate($event)" />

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
        <div class="home-budget-actions">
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

    <HomeTimeline ref="timeline" :today="today" @open="openDiary" />
  </article>
</template>

<style scoped>
.home-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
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
.home-page-heading time, .home-budget-actions { color: var(--text); font-size: .79rem; font-variant-numeric: tabular-nums; }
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
.home-budget-actions { display: flex; align-items: center; gap: 12px; }
.home-budget-actions :deep(button) { min-width: 26px; min-height: 26px; }
.home-state { margin: 0; padding: 6px 0; }
@media (max-width: 700px) {
  .home-overview { grid-template-columns: minmax(0, 1fr); }
  .home-page { padding: 26px 16px 24px; }
}
</style>
