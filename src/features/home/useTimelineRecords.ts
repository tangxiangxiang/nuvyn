import { Temporal } from '@js-temporal/polyfill'
import { computed, onBeforeUnmount, onMounted, ref, shallowReactive, watch, type Ref } from 'vue'
import { HOME_ACTIVITY_WINDOW_DAYS, type DiaryHomeActivity } from '../../../shared/homeActivity'
import type { DiaryAccessContext } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useAuth } from '../../composables/useAuth'
import { DiaryLifeApiError, diaryLifeApi } from '../../lib/diary-life-api'
import { getLedgerSettings } from '../ledger/api'
import { readHomeLedgerMonth, type HomeLedgerActivity } from './activity'
import { rangeMonths, timelineDate, timelineFirstDay, timelineLastDay, type TimelineRange } from './timelineGeometry'

type CacheEntry<T> = { controller: AbortController; rows?: T[]; failed?: boolean }

export function useTimelineRecords(range: Readonly<Ref<TimelineRange>>, diary: DiaryAccessContext | undefined, ledgerToday: Ref<string | null>) {
  const auth = useAuth()
  const unlocked = computed(() => diary?.session.isUnlocked.value === true)
  const agenda = shallowReactive(new Map<number, CacheEntry<DiaryHomeActivity>>())
  const ledger = shallowReactive(new Map<string, CacheEntry<HomeLedgerActivity>>())
  const settingsFailed = ref(false)
  let settings: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let mounted = false
  const agendaKeys = computed(() => {
    const step = HOME_ACTIVITY_WINDOW_DAYS
    const keys = []
    for (let day = Math.floor(range.value.first / step) * step; day <= range.value.last; day += step) keys.push(day)
    return keys
  })
  const monthKeys = computed(() => rangeMonths(range.value.first, range.value.last))
  const authenticated = () => mounted && auth.state.value === 'authenticated'

  function clear<Key, Row>(cache: Map<Key, CacheEntry<Row>>) {
    for (const value of cache.values()) value.controller.abort()
    cache.clear()
  }

  function read<Key, Row>(cache: Map<Key, CacheEntry<Row>>, keys: Key[], fetch: (key: Key, signal: AbortSignal) => Promise<Row[]>, allowed: () => boolean) {
    if (!allowed()) return
    const active = new Set(keys)
    for (const [key, entry] of cache) {
      if (active.has(key) || (cache.size <= 18 && entry.rows)) continue
      entry.controller.abort()
      cache.delete(key)
    }
    for (const key of keys) {
      if (cache.has(key)) continue
      const controller = new AbortController()
      cache.set(key, { controller })
      const current = () => allowed() && cache.get(key)?.controller === controller && !controller.signal.aborted
      void fetch(key, controller.signal).then(rows => {
        if (current()) cache.set(key, { controller, rows })
      }, (error: unknown) => {
        if (current() && (!(error instanceof DiaryLifeApiError) || error.status !== 423)) {
          cache.set(key, { controller, failed: true })
        }
      })
    }
  }

  function refresh() {
    if (!authenticated()) return
    const epoch = diary?.session.epoch.value
    read(agenda, agendaKeys.value, async (key, signal) =>
      (await diaryLifeApi.homeActivity(timelineDate(Math.max(key, timelineFirstDay)),
        timelineDate(Math.min(key + HOME_ACTIVITY_WINDOW_DAYS - 1, timelineLastDay)), signal)).items,
    () => authenticated() && unlocked.value && diary?.session.epoch.value === epoch)
    const today = ledgerToday.value
    if (today) read(ledger, monthKeys.value, (month, signal) => readHomeLedgerMonth(month, today, signal),
      () => authenticated() && ledgerToday.value === today)
  }

  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(refresh, 145)
  }

  async function loadSettings() {
    settings?.abort()
    if (!authenticated()) return
    const request = new AbortController()
    settings = request
    settingsFailed.value = false
    try {
      const options = await getLedgerSettings(request.signal)
      if (authenticated() && !request.signal.aborted) {
        ledgerToday.value = options ? Temporal.Now.plainDateISO(options.timezone).toString() : null
        refresh()
      }
    } catch {
      if (authenticated() && !request.signal.aborted) settingsFailed.value = true
    }
  }

  const stopTeardown = subscribeDiaryTeardown(() => clear(agenda))
  watch([unlocked, () => diary?.session.epoch.value], () => {
    clear(agenda)
    if (unlocked.value) schedule()
  }, { flush: 'sync' })
  watch(() => auth.state.value, () => {
    clear(agenda)
    clear(ledger)
    ledgerToday.value = null
    settings?.abort()
    if (authenticated()) { refresh(); void loadSettings() }
  }, { flush: 'sync' })
  watch([() => agendaKeys.value.join(','), () => monthKeys.value.join(',')], schedule)

  function refreshVisible() {
    if (!document.hidden && authenticated()) {
      clear(agenda)
      clear(ledger)
      refresh()
      void loadSettings()
    }
  }

  function retry() {
    for (const [key, block] of agenda) if (block.failed) agenda.delete(key)
    for (const [key, block] of ledger) if (block.failed) ledger.delete(key)
    if (settingsFailed.value) void loadSettings()
    refresh()
  }

  onMounted(() => {
    mounted = true
    schedule()
    void loadSettings()
    document.addEventListener('visibilitychange', refreshVisible)
  })
  onBeforeUnmount(() => {
    mounted = false
    clearTimeout(timer)
    settings?.abort()
    clear(agenda)
    clear(ledger)
    stopTeardown()
    document.removeEventListener('visibilitychange', refreshVisible)
  })

  return {
    ledgerToday, unlocked, retry,
    agenda: computed(() => unlocked.value ? agendaKeys.value.flatMap(key => agenda.get(key)?.rows ?? []) : []),
    finance: computed(() => monthKeys.value.flatMap(key => ledger.get(key)?.rows ?? [])),
    failed: computed(() => settingsFailed.value || (unlocked.value && agendaKeys.value.some(key => agenda.get(key)?.failed))
      || monthKeys.value.some(key => ledger.get(key)?.failed)),
  }
}
