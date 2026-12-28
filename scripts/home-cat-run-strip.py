#!/usr/bin/env python3
"""Pack the owner's transparent running and sprinting frames into aligned 2× slots.

Usage: python scripts/home-cat-run-strip.py SOURCE.png [OUTPUT]
Requires Pillow. Recognizes the exact original source sheets by SHA-256.
"""
import hashlib
import sys
from pathlib import Path

from PIL import Image

FRAMES = 16
SLOT_WIDTH, SLOT_HEIGHT = 192, 96
COMPACT_SPRINT_SHA256 = "276bf76fb445f4ce22a47dbc37e07c4699ea1d2148c122765ad3b044f9540b1a"
STRIPS = {
    # filename, source cell size, common crop, ground, scale, x offset, first contact
    "5fbc44e1f5e927c5204d56ebf0f8475f6a66914886e2bf218dc52d16b7ceb31f":
        ("run.png", 352, 704, 180, 508, 501, .264, 46, 9),
    # The sprint source has huge transparent top/bottom margins. Crop the
    # whole sequence against one common ground line, not each frame's bounds.
    # Scale to head height/eyes and body silhouette, not the 256px canvas;
    # the stretched sprint is naturally wider than the idle pose.
    "7310f543da721acfb0573da0cfac6df7afaf00297cfa6650ffcb3da6dfe753d5":
        ("sprint.webp", 128, 256, 94, 168, 166, 1.17, 13, 10),
}


def pack_compact_sprint(source, output):
    # The generated sheet has four rows/columns with unequal horizontal
    # padding. Register each tile by its measured eye center, not its tail:
    # the head remains steady when the trunk extends and gathers. Register
    # to the ordinary run eye center (117px in the 2× slot), near idle
    # (115px), so the head does not jump forward/back at gait boundaries.
    scale = .52
    eye_anchor = 117
    eye_centers = (374, 335, 295, 254, 382, 340, 296, 253,
                   380.5, 338, 295, 253, 381, 338, 295, 253)
    grounds = (162, 165, 167, 166)
    with Image.open(source) as sheet:
        if sheet.size != (2048, 768) or sheet.mode != "RGBA":
            raise ValueError("Unexpected compact sprint sheet dimensions")
        strip = Image.new("RGBA", (SLOT_WIDTH * FRAMES, SLOT_HEIGHT))
        for index, eye_center in enumerate(eye_centers):
            row, col = divmod(index, 4)
            tile = sheet.crop((col * 512, row * 192, (col + 1) * 512, (row + 1) * 192))
            tile.putalpha(tile.getchannel("A").point(lambda value: value if value >= 24 else 0))
            tile = tile.resize((round(512 * scale), round(192 * scale)), Image.Resampling.LANCZOS)
            cell = Image.new("RGBA", (SLOT_WIDTH, SLOT_HEIGHT))
            cell.paste(tile, (eye_anchor - round(eye_center * scale), 94 - round(grounds[row] * scale)))
            strip.paste(cell, (index * SLOT_WIDTH, 0))
        strip.save(output, lossless=True, method=6)


def pack(source, output=None):
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest == COMPACT_SPRINT_SHA256:
        pack_compact_sprint(source, output or Path("src/features/home/cat-assets/sprint.webp"))
        return
    config = STRIPS.get(digest)
    if config is None:
        raise ValueError("Expected the original transparent running strip")
    name, cell_width, cell_height, crop_top, crop_bottom, ground, scale, x_offset, first_contact = config
    output = output or Path("src/features/home/cat-assets") / name
    with Image.open(source) as sheet:
        if sheet.size != (cell_width * FRAMES, cell_height) or sheet.mode != "RGBA":
            raise ValueError("Unexpected running strip dimensions")
        strip = Image.new("RGBA", (SLOT_WIDTH * FRAMES, SLOT_HEIGHT))
        for slot in range(FRAMES):
            index = (first_contact + slot) % FRAMES
            tile = sheet.crop((index * cell_width, crop_top, (index + 1) * cell_width, crop_bottom))
            alpha = tile.getchannel("A")
            tile.putalpha(alpha.point(lambda value: value if value >= 24 else 0))
            # Map the ground to idle y=94, preserving the original lift between contacts.
            tile = tile.resize((round(tile.width * scale), round(tile.height * scale)), Image.Resampling.LANCZOS)
            strip.paste(tile, (slot * SLOT_WIDTH + x_offset, 94 - round((ground - crop_top) * scale)))
        if output.suffix == '.webp':
            strip.save(output, lossless=True, method=6)
        else:
            strip.save(output, optimize=True)


if __name__ == "__main__":
    destination = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    pack(Path(sys.argv[1]), destination)
