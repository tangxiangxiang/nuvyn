#!/usr/bin/env python3
"""Rebuild the Home cat atlases from the owner's exact Gemini PNG.

Offline only: python -m pip install pillow numpy scipy
Usage: python scripts/home-cat-sprites.py SOURCE.png [OUTPUT_DIR]
Run from the repository root. The original source is not shipped.
"""
from pathlib import Path
import hashlib
import json
import sys
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import label, map_coordinates

SOURCE = "63e637f3bea49806c4678905af5344cb509af7598dec1f3442f337efbeb12170"
WIDTH, HEIGHT, COLS = 96, 48, 4
SCALE = .109
# x: body's normal ground projection, y: visible ground contact (source px).
# The last field is the center of a baked-in yarn ball, not a second sprite.
POSES = [
    ("idle", 255, 433, False, None),
    ("walk", 250, 428, False, None),
    ("run", 260, 412, False, None),
    ("crouch", 286, 430, True, None),
    ("yarn-chase", 240, 433, False, (405, 385)),
    ("yarn-tap", 230, 426, False, (398, 370)),
    ("yarn-roll", 251, 420, False, (222, 160)),
    ("yarn-tangled", 294, 453, False, (123, 384)),
    ("yarn-carry", 246, 421, False, (366, 282)),
    ("sleep", 275, 391, True, (112, 332)),
    None,  # The original peek includes a ledge.
    None, None, None,  # Skip the three desk scenes without shifting source coordinates.
    ("begging", 272, 451, False, None),
    ("stretch", 291, 451, True, None),
]

def clean(tile):
    data = np.array(tile)
    groups, _ = label(data[:, :, 3] > 6, structure=np.ones((3, 3)))
    sizes = np.bincount(groups.ravel())
    sizes[0] = 0
    # Preserve the cat's black fills, pale facial details and detached drawn
    # whiskers/lines; discard only small disconnected alpha specks.
    data[sizes[groups] < 54] = 0
    return Image.fromarray(data)

def stride(tile, gait):
    # Contact/recovery variant from the original walk/run artwork. Move only
    # the lower legs by a few source pixels with a tapered field. The upper
    # body, face, tail and ground height remain unchanged.
    x0, x1, y0, amplitude = (155, 306, 328, 25) if gait == "walk" else (123, 328, 322, 28)
    data = np.array(tile.convert("RGBa"), dtype=np.float32)
    yy, xx = np.mgrid[:512, :512].astype(np.float32)
    low = np.clip((yy - y0) / (428 - y0), 0, 1) ** 1.5
    legs = np.exp(-((xx-x0)/53)**2) - np.exp(-((xx-x1)/68)**2)
    x = xx - low * legs * amplitude
    out = np.stack([map_coordinates(data[:, :, c], (yy, x), order=1) for c in range(4)], axis=-1)
    return Image.fromarray(out.astype(np.uint8), "RGBa").convert("RGBA")

def frame(tile, x, y, flip):
    if flip:
        tile = tile.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        x = 511 - x
    scaled = tile.resize((round(512 * SCALE * 2),) * 2, Image.Resampling.LANCZOS)
    out = Image.new("RGBA", (WIDTH * 2, HEIGHT * 2))
    out.alpha_composite(scaled, (round((WIDTH/2 - x*SCALE)*2), round((46.5 - y*SCALE)*2)))
    return out

def assets(source, output):
    if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE:
        raise SystemExit("Expected the exact user-supplied transparent Gemini PNG.")
    src = Image.open(source).convert("RGBA")
    assert src.size == (2048, 2048) and src.getchannel("A").getextrema() == (0, 255)
    output.mkdir(parents=True, exist_ok=True)
    # 13 original frames plus 2 traced recovery variants. One 2× atlas (one
    # browser request/decode), with individually addressed fixed-size slots.
    atlas = Image.new("RGBA", (WIDTH * COLS * 2, HEIGHT * 4 * 2))
    manifest = {}
    images = []
    for i, pose in enumerate(POSES):
        if pose is None:
            continue
        name, x, y, flip, yarn = pose
        col, row = i % COLS, i // COLS
        tile = clean(src.crop((col * 512, row * 512, (col+1)*512, (row+1)*512)))
        sprite = frame(tile, x, y, flip)
        images.append((name, sprite))
        atlas.alpha_composite(sprite, (col * WIDTH * 2, row * HEIGHT * 2))
        manifest[name] = {"column": col, "row": row, "yarn": None if yarn is None else [
            round(WIDTH / 2 + (x - yarn[0] if flip else yarn[0] - x) * SCALE, 2),
            round(46.5 + (yarn[1] - y) * SCALE, 2),
        ]}
        if name in ("walk", "run"):
            alt = frame(stride(tile, name), x, y, flip)
            slot = 0 if name == "walk" else 1
            atlas.alpha_composite(alt, (slot * WIDTH * 2, HEIGHT * 2 * 3))
            manifest[name + "-alt"] = {"column": slot, "row": 3, "yarn": None}
        if name == "yarn-tap":
            # This sheet has an unattached foreground ball in the tap tile.
            ball = tile.crop((347, 322, 451, 431))
            ball.thumbnail((32, 32), Image.Resampling.LANCZOS)
            ball_img = Image.new("RGBA", (36, 36))
            ball_img.alpha_composite(ball, ((36-ball.width)//2, 36-ball.height))
            ball_img.save(output / "yarn.webp", lossless=True, method=6)
    atlas.save(output / "poses.webp", lossless=True, method=6)
    (output / "frames.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    preview = Image.new("RGB", (896, 556), "#f1f2f3")
    draw = ImageDraw.Draw(preview)
    for i, (name, sprite) in enumerate(images):
        x, y = i % 4 * 224, i // 4 * 139
        dark = i // 4 in (1, 3)
        draw.rectangle((x+4, y+4, x+219, y+133), fill="#252527" if dark else "#fff")
        preview.paste(sprite, (x+16,y+6), sprite)
        draw.text((x+12, y+112), f"{i+1:02d}  {name}", fill="#e5e5e7" if dark else "#333")
    preview.save(output / "home-cat-sprite-sheet.png")

if __name__ == "__main__":
    assets(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else Path("src/features/home/cat-assets"))
