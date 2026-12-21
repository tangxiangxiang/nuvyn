<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton } from 'naive-ui'
import { RouterLink, useRouter } from 'vue-router'
import { addDays } from '../../shared/diaryLife'
import type { DiaryHomeActivity } from '../../shared/homeActivity'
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
import { formatLedgerMoney } from '../features/ledger/money'
import { DiaryLifeApiError, diaryLifeApi } from '../lib/diary-life-api'

const diary = inject(DiaryAccessContextKey)
const router = useRouter()
const { t, locale } = useI18n()
const auth = useAuth()
const ledger = shallowRef<HomeLedgerActivity[]>([])
const privateRows = shallowRef<DiaryHomeActivity[]>([])
const days = computed(() => groupHomeActivity([...ledger.value, ...privateRows.value]))
let nextEnd: string | undefined
const loading = ref(false)
const failed = ref(false)
const diaryUnlocked = computed(() => diary?.session.isUnlocked.value === true)
const locked = computed(() => diary?.session.statusResolved.value && diary.session.state.value === 'LOCKED')
let request: AbortController | undefined
let diaryRequest: AbortController | undefined
let mounted = false

function clearDiary(): void {
  diaryRequest?.abort()
  diaryRequest = undefined
  privateRows.value = []
}

const stopDiaryTeardown = subscribeDiaryTeardown(clearDiary)

async function loadWindow(): Promise<void> {
  if (!mounted || auth.state.value !== 'authenticated') return
  request?.abort()
  const active = new AbortController()
  request = active
  loading.value = true
  failed.value = false
  // Home shows each module's business dates, even when its configured day
  // differs from the browser's day around midnight.
  let ledgerToday: string | undefined
  try {
    const settings = await getLedgerSettings(active.signal)
    if (settings) ledgerToday = Temporal.Now.plainDateISO(settings.timezone).toString()
  } catch {
    if (active.signal.aborted) return
    failed.value = true
  }
  if (!mounted || active.signal.aborted) return
  const browserToday = Temporal.Now.plainDateISO().toString()
  const window = homeActivityWindow(nextEnd ?? (ledgerToday && ledgerToday > browserToday ? ledgerToday : browserToday))
  const protectedRequest = diaryUnlocked.value ? new AbortController() : undefined
  diaryRequest?.abort()
  diaryRequest = protectedRequest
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
    failed.value = true
  }
  if (protectedRequest && diaryRequest === protectedRequest && !protectedRequest.signal.aborted && diaryUnlocked.value) {
    if (privateResult.status === 'fulfilled') {
      privateRows.value = [...privateRows.value.filter(row => row.date < window.start || row.date > window.end), ...(privateResult.value?.items ?? [])]
    } else if (!(privateResult.reason instanceof DiaryLifeApiError) || privateResult.reason.status !== 423) {
      failed.value = true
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
}

watch([diaryUnlocked, () => diary?.session.epoch.value], ([unlocked]) => {
  if (unlocked) reload()
  else clearDiary()
})
watch(() => auth.state.value, (state) => {
  if (state === 'authenticated') reload()
  else {
    request?.abort()
    clearDiary()
    ledger.value = []
  }
}, { flush: 'sync' })
onMounted(() => { mounted = true; void loadWindow() })
onBeforeUnmount(() => {
  mounted = false
  request?.abort()
  clearDiary()
  stopDiaryTeardown()
})

function dayLabel(date: string): string {
  return new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en', {
    year: date.slice(0, 4) !== Temporal.Now.plainDateISO().toString().slice(0, 4) ? 'numeric' : undefined,
    month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`))
}

function ledgerSummary(row: HomeLedgerActivity): string {
  return (['income', 'expense', 'repayment'] as const).filter(kind => row[`${kind}Minor`] !== 0)
    .map(kind => `${t(`home.${kind}`)} ${formatLedgerMoney(row[`${kind}Minor`], row.currency, locale.value === 'zh' ? 'zh-CN' : 'en')}`)
    .join(' · ')
}

async function openDiary(row: DiaryHomeActivity): Promise<void> {
  if (!diaryUnlocked.value) return
  const epoch = diary?.session.epoch.value
  // The existing search-open watcher only receives intents after Diary mounts.
  if (await router.push({ name: 'diary' }).catch(() => true)) return
  await nextTick()
  if (router.currentRoute.value.name !== 'diary' || !diaryUnlocked.value || diary?.session.epoch.value !== epoch) return
  if (row.kind === 'diary') requestDiarySearchOpen({ date: row.date })
  else if (row.kind === 'event') {
    requestDiaryEventSearchOpen({ eventId: row.eventId, date: row.date, occurrenceDate: row.date })
  } else if ('seriesId' in row) {
    requestDiaryTaskSearchOpen({ seriesId: row.seriesId, date: row.date, occurrenceDate: row.occurrenceDate })
  } else {
    requestDiaryTaskSearchOpen({ taskId: row.taskId, date: null })
  }
}
</script>

<template>
  <article class="home-page" aria-labelledby="home-title">
    <h1 id="home-title">{{ t('home.title') }}</h1>
    <HomeProjects />
    <section aria-labelledby="home-timeline-title">
      <header class="home-timeline-heading">
        <h2 id="home-timeline-title">{{ t('home.timeline') }}</h2>
        <NButton v-if="locked" text size="small" @click="diary?.requestAccess()">{{ t('home.unlock_diary') }}</NButton>
      </header>
      <p v-if="!days.length && !loading && !failed" class="home-state">{{ t('home.empty') }}</p>
      <div v-for="day in days" :key="day.date" class="home-day" :data-date="day.date">
        <h3><time :datetime="day.date">{{ dayLabel(day.date) }}</time></h3>
        <ul class="home-rows">
          <li v-for="row in day.entries" :key="homeActivityKey(row)">
            <RouterLink
              v-if="row.kind === 'ledger'"
              class="home-row"
              :to="{ name: 'ledger-transactions', query: { from: row.date, to: row.date } }"
            >
              <span class="home-kind">{{ t('home.ledger') }}</span>
              <span>{{ ledgerSummary(row) }}</span>
            </RouterLink>
            <button v-else type="button" class="home-row" @click="openDiary(row)">
              <span class="home-kind">{{ t(`home.${row.kind}`) }}</span>
              <span>{{ row.kind === 'diary' ? t('home.diary_entry') : row.title }}</span>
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
    </section>
  </article>
</template>

<style scoped>
.home-page {
  max-width: 800px;
  margin-inline: auto;
  padding: clamp(28px, 6vw, 64px) clamp(16px, 4vw, 32px);
}
.home-page h1 {
  margin: 0 0 28px;
  color: var(--text-h);
  font-size: clamp(1.65rem, 3.5vw, 2rem);
  line-height: 1.2;
}
.home-timeline-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}
.home-timeline-heading h2 { margin: 0; font-size: 1.02rem; color: var(--text-h); }
.home-day { padding: 18px 0; border-top: 1px solid var(--border); }
.home-day h3 { margin: 0 0 8px; color: var(--text-h); font-size: .94rem; }
.home-rows { margin: 0; padding: 0; list-style: none; }
.home-row {
  display: grid;
  grid-template-columns: 5rem minmax(0, 1fr);
  align-items: baseline;
  gap: 8px;
  width: 100%;
  padding: 5px 0;
  color: var(--text);
  background: none;
  border: 0;
  text-align: start;
  text-decoration: none;
  font: inherit;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.home-row:hover > :last-child { color: var(--accent); }
.home-kind, .home-state { color: var(--text-muted); }
.home-pagination { padding-top: 16px; }
.home-pagination p { margin: 0 0 8px; }
</style>
