// Platform-aware keyboard shortcut display.
//
// `isMac` is computed once at module load (same pattern as useTheme's
// module-level `theme` ref): `navigator.platform` is static per
// browser, so there's no reason to re-detect. Feature-detects
// `navigator` so the module loads under SSR / Vitest without throwing.
//
// `format(combo)` translates a chord expressed with abstract keys
// (`mod+P`, `shift+mod+Z`) into the user's local convention:
//   - Mac: `⌘P`, `⇧⌘Z`
//   - other: `Ctrl+P`, `Shift+Ctrl+Z`
//
// `mod` and `cmd` both alias to the primary modifier (`⌘` on Mac,
// `Ctrl` elsewhere). Lower-case + upper-case segment spellings both
// work. Unknown segments pass through unchanged so the caller can
// mix abstract keys with literal labels (e.g. `format('mod+Tab')`).

import { ref, readonly, type Ref } from 'vue'

function detectMac(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
    || navigator.platform
    || ''
  return /Mac|iPhone|iPad/.test(platform) || /Mac|iPhone|iPad/.test(ua)
}

const isMac: Ref<boolean> = ref(detectMac())

export type ShortcutPlatform = 'mac' | 'pc'

const names: Readonly<Record<string, string>> = {
  mod: 'Ctrl', cmd: 'Ctrl', ctrl: 'Ctrl',
  alt: 'Alt', opt: 'Alt', shift: 'Shift',
  enter: 'Enter', return: 'Enter', esc: 'Esc', escape: 'Esc',
  tab: 'Tab', space: 'Space', delete: 'Delete', backspace: 'Backspace',
  up: '↑', down: '↓', left: '←', right: '→',
}

const macGlyphs: Readonly<Record<string, string>> = {
  mod: '⌘', cmd: '⌘', ctrl: '⌃',
  alt: '⌥', opt: '⌥', shift: '⇧',
  enter: '↵', return: '↵', esc: '⎋', escape: '⎋',
  tab: '⇥', space: '␣', delete: '⌦', backspace: '⌫',
}

export function useShortcutDisplay() {
  const platform: ShortcutPlatform = isMac.value ? 'mac' : 'pc'

  function formatKeys(combo: string, target: ShortcutPlatform = platform): string[] {
    return combo.split('+').map(part => part.trim()).filter(Boolean).map(part => {
      const key = part.toLowerCase()
      return (target === 'mac' ? macGlyphs[key] : undefined) ?? names[key]
        ?? (target === 'pc' && part.length === 1 ? part.toUpperCase() : part)
    })
  }

  function format(combo: string, target: ShortcutPlatform = platform): string {
    return formatKeys(combo, target).join(target === 'mac' ? '' : '+')
  }

  return { isMac: readonly(isMac), platform, formatKeys, format }
}
