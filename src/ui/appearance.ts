export type ColorScheme = 'light' | 'dark'
export type DisplayMode = ColorScheme | 'system'
export const BRAND_THEMES = ['ink', 'violet'] as const
export type BrandTheme = typeof BRAND_THEMES[number]
export const DEFAULT_BRAND_THEME: BrandTheme = 'ink'

interface BrandPalette {
  primary: string
  hover: string
  pressed: string
  selected: string
  subtle: string
  border: string
  focus: string
  onPrimary: string
  logoColor: string | null
  /** Note used a separate blue accent before brand themes. Preserve it in Violet. */
  note?: { primary: string; hover: string; background: string }
}

export const brandPalettes = {
  ink: {
    light: {
      primary: '#27272a', hover: '#3f3f46', pressed: '#18181b',
      selected: '#e4e4e7', subtle: '#f4f4f5', border: '#d4d4d8',
      focus: '#52525b', onPrimary: '#fafafa', logoColor: '#27272a',
    },
    dark: {
      primary: '#d4d4d8', hover: '#e4e4e7', pressed: '#a1a1aa',
      selected: '#3f3f46', subtle: '#27272a', border: '#52525b',
      focus: '#a1a1aa', onPrimary: '#18181b', logoColor: '#d4d4d8',
    },
  },
  violet: {
    light: {
      primary: '#6366f1', hover: '#4f46e5', pressed: '#4338ca',
      selected: 'rgb(99 102 241 / 10%)', subtle: 'rgb(99 102 241 / 5%)',
      border: 'color-mix(in srgb, #6366f1 30%, var(--nuvyn-border))',
      focus: '#6366f1', onPrimary: '#ffffff', logoColor: null,
      note: { primary: '#005fb8', hover: '#0258a8', background: 'rgba(0, 95, 184, 0.1)' },
    },
    dark: {
      primary: '#818cf8', hover: '#a5b4fc', pressed: '#c7d2fe',
      selected: 'rgb(129 140 248 / 10%)', subtle: 'rgb(129 140 248 / 5%)',
      border: 'color-mix(in srgb, #818cf8 30%, var(--nuvyn-border))',
      focus: '#818cf8', onPrimary: '#ffffff', logoColor: null,
      note: { primary: '#007acc', hover: '#1f8ad2', background: 'rgba(0, 122, 204, 0.2)' },
    },
  },
} as const satisfies Record<BrandTheme, Record<ColorScheme, BrandPalette>>

export function brandTokenStyles(brand: BrandTheme, scheme: ColorScheme): Record<`--${string}`, string> {
  const palette: BrandPalette = brandPalettes[brand][scheme]
  return {
    '--nuvyn-accent': palette.primary,
    '--nuvyn-accent-hover': palette.hover,
    '--nuvyn-accent-pressed': palette.pressed,
    '--nuvyn-accent-selected': palette.selected,
    '--nuvyn-accent-subtle': palette.subtle,
    '--nuvyn-accent-border': palette.border,
    '--nuvyn-accent-focus': palette.focus,
    '--nuvyn-on-accent': palette.onPrimary,
    '--nuvyn-note-accent': palette.note?.primary ?? palette.primary,
    '--nuvyn-note-accent-hover': palette.note?.hover ?? palette.hover,
    '--nuvyn-note-accent-bg': palette.note?.background ?? palette.selected,
    '--nuvyn-diary-accent': brand === 'violet' ? brandPalettes.violet.light.primary : palette.primary,
    '--nuvyn-diary-focus': brand === 'violet' ? '#4f6fff' : palette.focus,
  }
}

export function brandLogoSrc(brand: BrandTheme): string {
  return brand === 'violet' ? '/logo-48.png?brand=water-seal-v2' : brandSvgSrc('ink', 'light')
}

export function brandSvgSrc(brand: BrandTheme, scheme: ColorScheme): string {
  if (brand === 'violet') return '/logo.svg?brand=water-seal-v2'
  return scheme === 'dark' ? '/logo-white.svg?brand=water-seal-v2' : '/logo-black.svg?brand=water-seal-v2'
}

export function isBrandTheme(value: unknown): value is BrandTheme {
  return value === 'ink' || value === 'violet'
}

export function isDisplayMode(value: unknown): value is DisplayMode {
  return value === 'light' || value === 'dark' || value === 'system'
}
