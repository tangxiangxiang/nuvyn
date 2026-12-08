import { readonly, ref } from 'vue'
import { NUVYN_BROWSER_STORAGE_KEYS, readStorageKey, writeStorageKey } from '../technicalNamespace'
import {
  brandFaviconSrc, brandTokenStyles, DEFAULT_BRAND_THEME, isBrandTheme, isDisplayMode,
  type BrandTheme, type ColorScheme, type DisplayMode,
} from '../ui/appearance'

// Keep the existing effective-mode contract for editors, widgets and charts.
export type Theme = ColorScheme

const DISPLAY_KEY = NUVYN_BROWSER_STORAGE_KEYS.theme
const BRAND_KEY = NUVYN_BROWSER_STORAGE_KEYS.brandTheme
const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : undefined

function savedDisplayMode(): DisplayMode {
  const value = readStorageKey(DISPLAY_KEY)
  return isDisplayMode(value) ? value : 'system'
}

function savedBrandTheme(): BrandTheme {
  const value = readStorageKey(BRAND_KEY)
  return isBrandTheme(value) ? value : DEFAULT_BRAND_THEME
}

function resolveScheme(mode: DisplayMode): Theme {
  return mode === 'system' ? (media?.matches ? 'dark' : 'light') : mode
}

const displayMode = ref<DisplayMode>(savedDisplayMode())
const brandTheme = ref<BrandTheme>(savedBrandTheme())
const theme = ref<Theme>(resolveScheme(displayMode.value))

function applyAppearance(): void {
  theme.value = resolveScheme(displayMode.value)
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.theme = theme.value
  root.dataset.brandTheme = brandTheme.value
  for (const [property, value] of Object.entries(brandTokenStyles(brandTheme.value, theme.value))) {
    root.style.setProperty(property, value)
  }
  const favicon = document.querySelector('#nuvyn-favicon')
  const faviconSrc = brandFaviconSrc(brandTheme.value)
  if (favicon?.getAttribute('href') !== faviconSrc) favicon?.setAttribute('href', faviconSrc)
}

applyAppearance()
media?.addEventListener?.('change', () => {
  if (displayMode.value === 'system') applyAppearance()
})

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === DISPLAY_KEY || event.key === null) displayMode.value = savedDisplayMode()
    if (event.key === BRAND_KEY || event.key === null) brandTheme.value = savedBrandTheme()
    if (event.key === DISPLAY_KEY || event.key === BRAND_KEY || event.key === null) applyAppearance()
  })
}

function set(mode: DisplayMode): void {
  displayMode.value = mode
  writeStorageKey(DISPLAY_KEY, mode)
  applyAppearance()
}

function setBrandTheme(brand: BrandTheme): void {
  brandTheme.value = brand
  writeStorageKey(BRAND_KEY, brand)
  applyAppearance()
}

function toggle(): void {
  set(theme.value === 'light' ? 'dark' : 'light')
}

export function useTheme() {
  return {
    theme: readonly(theme),
    displayMode: readonly(displayMode),
    brandTheme: readonly(brandTheme),
    set,
    setBrandTheme,
    toggle,
  }
}
