import {
  NUVYN_INSTANCE_GENERATION_HEADER, NUVYN_INSTANCE_GENERATION_META,
  NUVYN_INSTANCE_GENERATION_PATTERN, NUVYN_LEGACY_INSTANCE_GENERATION,
} from '../../shared/technicalNamespace'

// This module is also reachable from server-side shared contract imports.
// Only the browser entry point installs these narrow, optional hooks.
const platform = globalThis as typeof globalThis & {
  document?: {
    querySelector(selector: string): { getAttribute(name: string): string | null } | null
    visibilityState: string
    addEventListener(type: string, listener: () => void): void
  }
  window?: {
    localStorage: { setItem(key: string, value: string): void }
    location: { origin: string; reload(): void }
    addEventListener(type: string, listener: (event: { key?: string | null }) => void): void
  }
}
const initial = platform.document?.querySelector(`meta[name="${NUVYN_INSTANCE_GENERATION_META}"]`)?.getAttribute('content')

// A tab keeps the identity of its original HTML until reload. It must not
// adopt the identity of another tab or trust a localStorage value.
export const instanceGeneration = initial && NUVYN_INSTANCE_GENERATION_PATTERN.test(initial)
  ? initial : NUVYN_LEGACY_INSTANCE_GENERATION
const namespace = instanceGeneration === NUVYN_LEGACY_INSTANCE_GENERATION ? '' : `nuvyn:instance:${instanceGeneration}:`
const signalKey = 'nuvyn:active-instance-generation'
let leaving = false

export function instanceStorageName(name: string): string { return namespace + name }

export function isInstanceApiRequest(input: string | URL | Request): boolean {
  const url = input instanceof Request ? input.url : String(input)
  if (url.startsWith('/api/')) return true
  const origin = platform.window?.location?.origin
  if (!origin) return false
  try {
    const target = new URL(url, origin)
    return target.origin === origin && target.pathname.startsWith('/api/')
  } catch { return false }
}

export function attachInstanceGeneration(headers: Headers) {
  if (instanceGeneration !== NUVYN_LEGACY_INSTANCE_GENERATION) headers.set(NUVYN_INSTANCE_GENERATION_HEADER, instanceGeneration)
}

export function observeInstanceGeneration(response: Response): boolean {
  const actual = response.headers?.get?.(NUVYN_INSTANCE_GENERATION_HEADER)
  if (typeof actual !== 'string' || actual === instanceGeneration
    || actual !== NUVYN_LEGACY_INSTANCE_GENERATION && !NUVYN_INSTANCE_GENERATION_PATTERN.test(actual)) return false
  const browser = platform.window
  if (!leaving && browser) {
    leaving = true
    try { browser.localStorage.setItem(signalKey, actual) } catch { /* reload does not need storage */ }
    browser.location.reload()
  }
  return true
}

export function observeInstanceOnReturn(): void {
  const { window: browser, document: page } = platform
  if (!browser || !page) return
  const verify = () => {
    if (leaving || page.visibilityState === 'hidden') return
    void fetch('/api/auth/status', { cache: 'no-store', credentials: 'same-origin' })
      .then(observeInstanceGeneration).catch(() => {})
  }
  browser.addEventListener('pageshow', verify)
  page.addEventListener('visibilitychange', verify)
  browser.addEventListener('storage', event => { if (event.key === signalKey) verify() })
}
