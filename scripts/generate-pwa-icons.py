#!/usr/bin/env python3
"""Generate Nuvyn's Ink SVGs and raster icons from the standard logo assets.

One-time asset maintenance command (not part of the production build):
  python -m pip install "cairosvg==2.7.1" "Pillow==11.3.0"
  python scripts/generate-pwa-icons.py

Do not hand-edit the exported PNGs or alter the underlying Nuvyn brand.
"""
from io import BytesIO
from pathlib import Path

import cairosvg
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
VIOLET = (PUBLIC / "logo.svg").read_bytes()
# Only the rings and water glyph use strokes. Preserve the star's own fill.
INK = (PUBLIC / "logo-black.svg").read_bytes().replace(b'stroke="#000000"', b'stroke="#27272A"')
INK_DARK = (PUBLIC / "logo-white.svg").read_bytes().replace(b'stroke="#FFFFFF"', b'stroke="#D4D4D8"')
(PUBLIC / "logo-ink-light.svg").write_bytes(INK)
(PUBLIC / "logo-ink-dark.svg").write_bytes(INK_DARK)

BACKGROUND = "#f8fafc"
SPECS = (
    ("logo-48.png", 48, 1.00, None, VIOLET),
    ("favicon-48.png", 48, 1.00, None, INK),
    ("pwa-192.png", 192, 0.90, BACKGROUND, INK),
    ("pwa-512.png", 512, 0.90, BACKGROUND, INK),
    ("pwa-maskable-512.png", 512, 0.78, BACKGROUND, INK),
    ("apple-touch-icon.png", 180, 0.90, BACKGROUND, INK),
)

for filename, size, scale, background_color, source in SPECS:
    # Supersample before downscaling, retaining sharp edges and the SVG gradient.
    rendered_size = round(size * scale * 2)
    rendered = Image.open(
        BytesIO(
            cairosvg.svg2png(
                bytestring=source,
                output_width=rendered_size,
                output_height=rendered_size,
            )
        )
    ).convert("RGBA")
    draw_size = round(size * scale)
    rendered = rendered.resize((draw_size, draw_size), Image.Resampling.LANCZOS)
    if background_color is None:
        output = rendered
    else:
        background = Image.new("RGBA", (size, size), background_color)
        offset = ((size - draw_size) // 2, (size - draw_size) // 2)
        background.alpha_composite(rendered, offset)

        # Indexed PNG reduces size while preserving a smooth 256-color brand gradient.
        output = background.convert("RGB").quantize(
            colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE
        )
    target = PUBLIC / filename
    output.save(target, format="PNG", optimize=True, compress_level=9)
    print(f"{target.relative_to(ROOT)} ({size}x{size})")
