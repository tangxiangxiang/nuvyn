import { inject, onBeforeUnmount } from 'vue'
import { AppShellContextKey } from '../../composables/appShellContext'

export function registerFinanceCalendarNavigationGuard(guard: () => Promise<boolean>): void {
  const target = inject(AppShellContextKey, null)?.ledgerFinanceCalendarNavigationGuard
  if (!target) return
  target.value = guard
  onBeforeUnmount(() => {
    if (target.value === guard) target.value = null
  })
}
