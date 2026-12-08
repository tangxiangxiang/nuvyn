# Logo and Brand Motion

This page describes the Nuvyn logo, its visual standards, and the motion associated with the brand button.

## 润木之印

Nuvyn 的 Logo 名为「润木之印」，设计灵感源于中国传统文化中的「水生木」与「伤官佩印」，寓意以知识滋养自身，以理性承载才华，以创造力探索世界。

图形由四个核心元素构成：

- **水**：采用五笔分离的小篆字形，象征知识、智慧与积累，对应「印星」的滋养之意。
- **内环**：完整闭合的圆，象征理性、自律、秩序与内在修养。
- **外环**：开放而不闭合的圆，象征开放的世界、探索精神与无限可能。
- **伴星**：右上角独立的低饱和朱红圆点，对应「伤官」之火，象征外展之才、创造力与突破边界的勇气。

水居于内，星游于外；内圆守序，外圆开放。

Nuvyn 不仅是一个个人知识与生活管理系统，也是一种关于自我积累、持续成长与独立思考的理念。

**内修其知，外展其才。**

*以印养才，以水润木。*

## Water Seal

The Nuvyn logo is called Water Seal (润木之印). It draws on the Chinese cultural imagery of water nourishing wood (水生木) and a seal tempering expressive talent (伤官佩印). The mark expresses the idea of nourishing oneself through knowledge, grounding talent in reason, and exploring the world with creativity.

- **Water.** Five separate strokes form the seal-script character for water. It evokes the nourishment of the seal (印星), expressed through knowledge, wisdom, and steady learning.
- **Inner ring.** A closed circle represents reason, self-discipline, order, and inner cultivation.
- **Outer ring.** An open circle represents a world open to exploration and possibility.
- **Companion star.** The muted vermilion dot at the upper right evokes the fire of expressive talent (伤官), representing creativity and the courage to go beyond familiar boundaries.

Water rests within and the star moves freely outside. The inner circle holds its order while the outer circle stays open.

Nuvyn brings personal knowledge and life management together around the ideas of building knowledge over time, continuing to grow, and thinking independently.

**Cultivate knowledge within and share your talents with the world.**

*Let the seal nurture talent as water nourishes wood.*

## 品牌视觉规范 / Visual standards

| 项目 / Item | 规范 / Standard |
| --- | --- |
| 标志中文名称 / Chinese name of the mark | 润木之印 |
| 英文品牌名称 / English brand name | Nuvyn |
| 品牌主题 / Brand themes | 玄水（默认）、紫韵 / Ink (default), Violet |
| 紫韵渐变色 / Violet gradient | `#A78BFA → #5B6EE1` |
| 固定伴星色 / Fixed star color | 低饱和朱红 / Muted vermilion `#C84B42` |
| 设计风格 / Design style | 极简、理性、克制、独立 / Minimal, rational, restrained, independent |
| 标准资产 / Standard variants | 渐变、黑色、白色主体，均搭配朱红伴星 / Gradient, black, and white artwork with a vermilion star |
| 源资产格式 / Source format | SVG |

玄水主题的灵感源于中国传统文化中北方属水、其色为黑的意象。玄黑、墨灰与冷白营造克制、理性的界面，让注意力回到内容本身。

**玄水为色，润木为印。**

Ink draws on the traditional Chinese association between the north, water, and black. Ink black, slate gray, and cool white keep the interface quiet and the content in focus. See [Appearance themes](appearance.md) for palette values and implementation details.

## Assets

| Asset | Current use |
| --- | --- |
| [`public/logo.svg`](../../public/logo.svg) | Violet gradient SVG for documentation and the Violet favicon |
| `public/logo-48.png` | 48 px Violet raster, displayed at 24 px in the navigation |
| [`public/logo-black.svg`](../../public/logo-black.svg) | Black artwork with a vermilion star and the source for fixed installation icons |
| [`public/logo-white.svg`](../../public/logo-white.svg) | Source for the Ink dark-mode navigation artwork |
| `public/logo-ink-light.svg`, `public/logo-ink-dark.svg` | Generated Ink navigation artwork with theme-specific strokes and the same fixed star |
| `public/favicon.svg` | Ink browser tab icon with a light backing for contrast on any tab color |
| `public/favicon-48.png` | Ink PNG fallback for browser tabs |
| `public/pwa-192.png`, `public/pwa-512.png` | Fixed Ink PWA icons |
| `public/pwa-maskable-512.png` | PWA icon with additional safe-area padding |
| `public/apple-touch-icon.png` | Fixed Ink iOS home-screen icon |

The SVG favicon follows the active brand in browsers that support live updates. The 48 px PNG is a fixed Ink fallback. Versioned URLs refresh the public icon assets independently of the service worker, which handles only content-hashed build files.

## Expanded constellation

Hovering over the navigation brand for three seconds opens a non-interactive full-screen constellation on desktop. On phones and tablets, a three-second long press on the same Logo area starts the same animation; ordinary taps still navigate home. Touch movement beyond 12 px, lifting before the threshold, or `pointercancel` cancels a pending long press. Once recognized, lifting does not interrupt the animation, and the Logo consumes its generated click so it cannot accidentally navigate home.

The finite decorative transition uses a near-black field, a thin central circle, and one faint point. It has no network, surrounding nodes, permanent links, or looping particles. It contains no character or meditation image. On a Vault document eligible for Zen Mode, or on the authenticated Ledger workspace, the Logo opens the Nine Virtues journey instead of the simple decorative animation. Its fixed order is Courage, Honesty, Reflection, Humility, Kindness, Patience, Restraint, Focus, and Clarity. Every word always has a large Chinese main label and a smaller English subtitle, independent of app locale; both lines transition together. Neither a title nor progress numbers are shown. The nine positions progress through the existing blue-violet scale from `#6270AC` to `#C4C1FA`. Courage begins and Clarity completes the virtues, with Reflection third. Oneness (归一) is the closing state formed by their integration, not a tenth virtue or particle.

The journey opens on a near-black field for 300 ms. Courage's single point fades in for 400 ms, then travels toward the center for 900 ms. During the final 300 ms of that travel, the central circle starts forming; the bilingual word appears only when the point arrives. The circle finishes growing over another 600 ms, then rests for 700 ms. Each later round shows one new point for 250 ms, moves it toward the circle's visible edge for 850 ms, dissolves it over a 200 ms response, and holds the new word for 600 ms. A faint path exists only for the current flight; there are no permanent links or surrounding nodes. Only the central circle grows: a particle never inherits a scaling coordinate system.

A finite particle's `endEvent` advances its round and reveals its bilingual word. A duration-bounded watchdog recovers missing events without launching overlapping rounds. The persistent circle gives every arrival the same gentle 200 ms response and 600 ms hold, including Clarity; its outline grows subtly brighter with each collected point, without a special Clarity pulse, opacity, or dwell time. Its edge accumulates nine colored segments. After Clarity's ordinary hold, the segments blend into a pale violet ring over 600 ms with a subtle contraction of the circle only. Clarity transitions to 归一 / Oneness as one bilingual group (120 ms out, 180 ms in); while Oneness holds for 1500 ms, the unified circle slowly fractures into nine restrained arc fragments that drift outward and fade, completing within about 1.35 seconds. The Oneness text remains steady; reduced motion keeps the circle intact. No tenth particle appears. At the end of the hold, Zen Mode is enabled underneath the still-opaque constellation; its 500 ms fade then reveals the Zen layout continuously, without flashing the normal layout. VaultView performs the final eligibility check before entry. The complete normal journey lasts about 21.0 seconds after the Logo gesture. On ineligible pages, both desktop and touch decoration show a 300 ms black field, fade in the simple center over 400 ms, hold for 1200 ms, then close automatically without entering Zen Mode. Under reduced motion, or when finite SVG motion is unavailable, a stationary circle presents Courage, Clarity, then Oneness before the same safe exit; reduced motion starts with the same short black field and skips the moving and blending transitions.

Each current point carries two low-opacity, locally blurred SVG halos. They share its finite motion transform: glow gently increases during flight, then the entire point-and-halo group dissolves over 200 ms on arrival. The center has a faint edge glow, becoming slightly more complete at Oneness without a flash. Only one moving group and two small filters are active; no glow is applied to the text. Reduced motion disables the halo animation as well. The visual intent is quiet, continuous micro-light, not neon or a game-like reward.

Leaving a desktop hover, pressing Escape, changing route, hiding the document, or blurring the window closes a pending constellation and restores the pointer. Touch recognition is scoped to the Logo: normal document scrolling and the rest of the navigation remain unaffected.

The animation is decorative and `aria-hidden`. The brand button itself has an accessible home label and navigates to the application root.

## Theme and motion

The logo appears with the Nuvyn wordmark. Ink uses ink gray in light mode and cool gray in dark mode. Violet uses the gradient in both modes. The star uses `#C84B42` across brands and modes. The separate decorative constellation uses the same near-black field with grayscale artwork in Ink and the original color sequence in Violet. Under `prefers-reduced-motion: reduce`, movement, decorative orbit and node animations, and entry/exit transitions are disabled. The simplified Courage-to-Clarity journey never waits for animation events.

## Change rules

- Keep the supplied SVG paths and proportions unchanged.
- Generate Ink SVGs and raster icons from the standard source assets with `python scripts/generate-pwa-icons.py`.
- Optimize raster and SVG variants for their actual display sizes.
- Do not put functional UI icons on the brand asset's 1024-unit grid; product icons follow the [Icon System](icon-system.md).
- Update the navigation component, CSS, asset table, screenshots, and browser icon together when changing the mark.
- Treat changes to the nine-node constellation or central metaphor as a brand-design change, not routine icon cleanup.

## Implementation references

- [Navigation interaction](../../src/components/NavBar.vue)
- [Brand styling](../../src/style.css)
- [Historical logo design record](../archive/closures/logo-design-final-closure.md)

