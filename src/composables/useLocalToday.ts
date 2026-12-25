import { Temporal } from '@js-temporal/polyfill'
import { ref, watchEffect } from 'vue'

// Check the wall clock on resume and at local midnight, including short and long DST days.
export function useLocalToday(enabled: () => boolean) {
  const today = ref(Temporal.Now.plainDateISO().toString())
  watchEffect(onCleanup => {
    if (!enabled()) return
    let timer: number | undefined
    function sync() {
      window.clearTimeout(timer)
      if (document.hidden) return
      const now = Temporal.Now.zonedDateTimeISO()
      today.value = now.toPlainDate().toString()
      const midnight = now.add({ days: 1 }).startOfDay()
      timer = window.setTimeout(sync, Math.min(60_000, midnight.epochMilliseconds - now.epochMilliseconds))
    }
    sync()
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    onCleanup(() => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    })
  })
  return today
}
