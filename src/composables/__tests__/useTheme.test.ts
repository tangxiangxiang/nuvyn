// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NUVYN_BROWSER_STORAGE_KEYS as keys } from '../../technicalNamespace'

const root = document.documentElement

afterEach(() => {
  localStorage.clear()
  document.head.innerHTML = ''
  root.removeAttribute('style')
  delete root.dataset.theme
  delete root.dataset.brandTheme
  vi.unstubAllGlobals()
})

describe('appearance preferences', () => {
  it('restores legacy light/dark, switches brands independently, and listens only in System mode', async () => {
    const media = Object.assign(new EventTarget(), { matches: true })
    vi.stubGlobal('matchMedia', vi.fn(() => media))
    document.head.innerHTML = '<link id="nuvyn-favicon" rel="icon">'
    localStorage.setItem(keys.theme, 'light')
    localStorage.setItem(keys.aiPanelPosition, '{"x":0,"y":0}')

    const { useTheme } = await import('../useTheme')
    const { brandTheme, displayMode, theme, set, setBrandTheme, toggle } = useTheme()
    const accent = () => root.style.getPropertyValue('--nuvyn-accent')
    const favicon = () => document.querySelector('#nuvyn-favicon')?.getAttribute('href')
    expect([brandTheme.value, displayMode.value, theme.value]).toEqual(['ink', 'light', 'light'])
    expect([root.dataset.brandTheme, root.dataset.theme]).toEqual(['ink', 'light'])
    expect(accent()).toBe('#27272a')
    expect(favicon()).toBe('/favicon.svg?brand=water-seal-v4')

    setBrandTheme('violet')
    expect(localStorage.getItem(keys.brandTheme)).toBe('violet')
    expect(localStorage.getItem(keys.theme)).toBe('light')
    expect(accent()).toBe('#6366f1')
    expect(favicon()).toContain('/logo.svg')

    set('system')
    expect(localStorage.getItem(keys.theme)).toBe('system')
    expect(theme.value).toBe('dark')
    expect(accent()).toBe('#818cf8')
    media.matches = false
    media.dispatchEvent(new Event('change'))
    expect([displayMode.value, theme.value]).toEqual(['system', 'light'])
    expect(accent()).toBe('#6366f1')

    toggle()
    expect([displayMode.value, theme.value]).toEqual(['dark', 'dark'])
    media.dispatchEvent(new Event('change'))
    expect(root.dataset.theme).toBe('dark')
    expect(localStorage.getItem(keys.aiPanelPosition)).toBe('{"x":0,"y":0}')

    localStorage.setItem(keys.brandTheme, 'ink')
    window.dispatchEvent(new StorageEvent('storage', { key: keys.brandTheme, newValue: 'ink' }))
    expect([brandTheme.value, displayMode.value]).toEqual(['ink', 'dark'])
    expect(accent()).toBe('#d4d4d8')
    expect(favicon()).toBe('/favicon.svg?brand=water-seal-v4')
  })
})
