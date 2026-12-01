import type { GlobalThemeOverrides } from 'naive-ui'
import { brandPalettes, DEFAULT_BRAND_THEME, type BrandTheme, type ColorScheme } from './appearance'

export type NuvynTheme = ColorScheme

/**
 * A small component-local mirror for Naive components that blend surfaces
 * with seemly. Keeping this out of `common` preserves CSS-backed global
 * tokens while preventing `composite(var(--token), ...)` at render time.
 */
const nuvynNaiveCompositeColors: Readonly<Record<NuvynTheme, {
  cardColor: string
  modalColor: string
  borderColor: string
  dividerColor: string
}>> = {
  light: {
    cardColor: '#f9fafb',
    modalColor: '#f9fafb',
    borderColor: '#e5e7eb',
    dividerColor: '#e5e7eb',
  },
  dark: {
    cardColor: '#252526',
    modalColor: '#252526',
    borderColor: '#374151',
    dividerColor: '#374151',
  },
}

export function createNuvynNaiveThemeOverrides(theme: NuvynTheme, brand: BrandTheme = DEFAULT_BRAND_THEME): GlobalThemeOverrides {
  const compositeColors = nuvynNaiveCompositeColors[theme]
  const palette = brandPalettes[brand][theme]
  const ink = brand === 'ink'
  const onPrimary = 'var(--nuvyn-on-accent)'
  return {
    common: {
      bodyColor: 'var(--nuvyn-bg)',
      cardColor: 'var(--nuvyn-surface-1)',
      modalColor: 'var(--nuvyn-surface-1)',
      borderColor: 'var(--nuvyn-border)',
      dividerColor: 'var(--nuvyn-divider)',

      // Seemly derives translucent colors and requires a concrete primary.
      primaryColor: palette.primary,
      primaryColorHover: 'var(--nuvyn-accent-hover)',
      primaryColorPressed: 'var(--nuvyn-accent-pressed)',
      ...(ink ? { primaryColorSuppl: palette.primary } : {}),

      textColorBase: 'var(--nuvyn-text-1)',
      textColor1: 'var(--nuvyn-text-1)',
      textColor2: 'var(--nuvyn-text-2)',
      textColor3: 'var(--nuvyn-text-3)',
      borderRadius: 'var(--nuvyn-radius-md)',
      fontFamily: 'var(--sans)',
      fontFamilyMono: 'var(--mono)',
      fontSize: 'var(--nuvyn-font-size-md)',
    },
    ...(ink ? {
      Button: {
        textColorPrimary: onPrimary,
        textColorHoverPrimary: onPrimary,
        textColorPressedPrimary: onPrimary,
        textColorFocusPrimary: onPrimary,
        textColorDisabledPrimary: onPrimary,
      },
      Checkbox: { checkMarkColor: onPrimary },
      Switch: { buttonColor: onPrimary, ...(theme === 'dark' ? { railColor: '#71717a' } : {}) },
      Tag: { textColorChecked: onPrimary },
      Radio: theme === 'dark' ? { buttonTextColorActive: onPrimary } : undefined,
    } : {}),
    Calendar: { common: compositeColors, ...(ink ? { dateTextColorCurrent: onPrimary } : {}) },
    DataTable: { common: compositeColors },
    DatePicker: { common: compositeColors, ...(ink ? { itemTextColorActive: onPrimary } : {}) },
    Descriptions: { common: compositeColors },
    List: { common: compositeColors },
    TimePicker: { common: compositeColors },
  }
}

/** A stable light export is useful to callers that only need the mapping. */
export const nuvynNaiveThemeOverrides = createNuvynNaiveThemeOverrides('light')
