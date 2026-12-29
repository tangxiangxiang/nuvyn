#!/usr/bin/env python3
"""Append the owner's daily cat poses to the base atlas.

Usage: python scripts/home-cat-daily-sprites.py SHEET.png [OUTPUT_DIR]
Requires Pillow and the base assets from home-cat-sprites.py.
"""
import json
import sys
from pathlib import Path

from PIL import Image

WIDTH, HEIGHT, COLS = 192, 96, 4
# Source row, column, scale and whether to mirror the pose.
SCENES = (
    ("yawn", 2, 0, .235, False, 11),
    ("groom", 2, 4, .245, True, 10),
    ("belly-up", 3, 1, .24, False, 16),
)


def append_scenes(source, output):
    manifest_path = output / "frames.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    atlas_path = output / "poses.webp"
    with Image.open(atlas_path) as base:
        atlas = Image.new("RGBA", (WIDTH * COLS, HEIGHT * 5))
        atlas.paste(base.crop((0, 0, WIDTH * COLS, HEIGHT * 4)))

    with Image.open(source) as sheet:
        if sheet.size != (2304, 1728) or sheet.mode != "RGBA" or sheet.getpixel((0, 0))[3] != 0:
            raise ValueError("Expected the original transparent five-column sprite sheet")
        for name, row, column, scale, flip, slot in SCENES:
            tile = sheet.crop((
                column * sheet.width // 5, row * sheet.height // 4,
                (column + 1) * sheet.width // 5, (row + 1) * sheet.height // 4,
            ))
            alpha = tile.getchannel("A")
            tile.putalpha(alpha.point(lambda value: value if value >= 24 else 0))
            bounds = tile.getbbox()
            if bounds is None:
                raise ValueError(f"Missing scene: {name}")
            tile = tile.crop(bounds)
            if flip:
                tile = tile.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            tile = tile.resize((round(tile.width * scale), round(tile.height * scale)), Image.Resampling.LANCZOS)
            y = 93 - tile.height
            if y < 0 or tile.width > WIDTH:
                raise ValueError(f"Scene does not fit its atlas slot: {name}")
            sprite = Image.new("RGBA", (WIDTH, HEIGHT))
            sprite.paste(tile, ((WIDTH - tile.width) // 2, y))
            out_row, out_column = divmod(slot, COLS)
            atlas.paste(sprite, (out_column * WIDTH, out_row * HEIGHT))
            manifest[name] = {"column": out_column, "row": out_row, "yarn": None}

    atlas.save(atlas_path, lossless=True, method=6)
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("src/features/home/cat-assets")
    append_scenes(Path(sys.argv[1]), output)
