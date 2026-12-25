#!/usr/bin/env python3
"""Pack the owner's transparent running frames into aligned 2× slots.

Usage: python scripts/home-cat-run-strip.py SOURCE.png [OUTPUT.png]
Requires Pillow. The source contains sixteen 352×704 cells.
"""
import hashlib
import sys
from pathlib import Path

from PIL import Image

SOURCE_SHA256 = "5fbc44e1f5e927c5204d56ebf0f8475f6a66914886e2bf218dc52d16b7ceb31f"
FRAMES = 16
CELL_WIDTH = 352
SLOT_WIDTH, SLOT_HEIGHT = 192, 96
# Match idle ink coverage and eye position at a single scale for the whole stride.
SCALE = .264
FIRST_CONTACT = 9  # start and end with the feet gathered under the body
CROP_TOP, GROUND = 180, 501


def pack(source, output):
    if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE_SHA256:
        raise ValueError("Expected the original transparent running strip")
    with Image.open(source) as sheet:
        if sheet.size != (CELL_WIDTH * FRAMES, 704) or sheet.mode != "RGBA":
            raise ValueError("Unexpected running strip dimensions")
        strip = Image.new("RGBA", (SLOT_WIDTH * FRAMES, SLOT_HEIGHT))
        for slot in range(FRAMES):
            index = (FIRST_CONTACT + slot) % FRAMES
            tile = sheet.crop((index * CELL_WIDTH, CROP_TOP, (index + 1) * CELL_WIDTH, 508))
            alpha = tile.getchannel("A")
            tile.putalpha(alpha.point(lambda value: value if value >= 24 else 0))
            # Map the ground to idle y=94, preserving the original lift between contacts.
            tile = tile.resize((round(tile.width * SCALE), round(tile.height * SCALE)), Image.Resampling.LANCZOS)
            strip.paste(tile, (slot * SLOT_WIDTH + 46, 94 - round((GROUND - CROP_TOP) * SCALE)))
        strip.save(output, optimize=True)


if __name__ == "__main__":
    destination = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("src/features/home/cat-assets/run.png")
    pack(Path(sys.argv[1]), destination)
