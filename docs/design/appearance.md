# Appearance themes

**Settings → Appearance** configures brand and display mode independently. Ink (玄水) is the default brand. Violet (紫韵) retains the original brand colors and the original blue accent in Note. Light, Dark, and System are available for either brand. The navigation toggle switches to the opposite explicit mode. System follows OS changes live.

设置中的「外观」可以分别选择品牌主题和显示模式。玄水是默认主题，紫韵保留原有紫蓝配色和笔记区的蓝色强调。两套主题均可搭配浅色、深色或跟随系统。顶部明暗按钮会切换到相反的固定模式。

## Palette and consumers

[`appearance.ts`](../../src/ui/appearance.ts) defines the brand palettes. The appearance composable applies the active values to `<html>`, which also makes them available to teleported overlays. The main palette members map to these properties:

| Role | CSS property | Ink Light | Ink Dark |
| --- | --- | --- | --- |
| Primary | `--nuvyn-accent` | `#27272A` | `#D4D4D8` |
| Hover | `--nuvyn-accent-hover` | `#3F3F46` | `#E4E4E7` |
| Pressed | `--nuvyn-accent-pressed` | `#18181B` | `#A1A1AA` |
| Selected surface | `--nuvyn-accent-selected` | `#E4E4E7` | `#3F3F46` |
| Subtle surface | `--nuvyn-accent-subtle` | `#F4F4F5` | `#27272A` |
| Accent border | `--nuvyn-accent-border` | `#D4D4D8` | `#52525B` |
| Keyboard focus | `--nuvyn-accent-focus` | `#52525B` | `#A1A1AA` |
| Text on a filled control | `--nuvyn-on-accent` | `#FAFAFA` | `#18181B` |
| Logo strokes | Generated Ink SVG assets | `#27272A` | `#D4D4D8` |

Base surfaces, text, and status colors remain in [`tokens.css`](../../src/ui/tokens.css) along with the Ink fallback used before the runtime starts. Legacy aliases such as `--accent` and the Note-local `--vs-*` tokens point to the corresponding brand values. Naive UI receives concrete primary colors for its color parser and CSS variables for fields that accept them. Monaco consumes the same palette for UI highlights, with the same syntax rules as before. Board maps brand colors to Excalidraw's UI properties while scene colors remain part of the drawing.

Use brand tokens for buttons, focus, navigation selections, and other UI accents. Use status or workspace-specific tokens for transaction types, alerts, event states, and chart categories. Explicit user, emoji, and syntax colors have their own sources.

## Persistence and startup

The existing `nuvyn.theme` key still accepts `light` and `dark` and now also accepts `system`. `nuvyn.appearance.brand` stores `ink` or `violet`; missing or invalid values resolve to Ink. Both are browser-local, like the earlier display preference. The document pins the effective mode before mounting, then the composable applies tokens and listens for OS changes in System mode and preference changes in other tabs.

## Brand assets

The [Water Seal](logo.md) uses generated Ink SVGs and the gradient artwork for Violet. The star retains its vermilion fill across brands and modes. The installed PWA icons use a fixed Ink palette. See [PWA installation and icon maintenance](../deployment/pwa.md) for the generation command and cache behavior.
