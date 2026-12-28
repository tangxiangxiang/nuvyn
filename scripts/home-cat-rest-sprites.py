#!/usr/bin/env python3
"""Build full-body rest loops from the approved atlas and seated/nap artwork.

Usage:
  python scripts/home-cat-rest-sprites.py [ASSET_DIR]
  python scripts/home-cat-rest-sprites.py [ASSET_DIR] --source REST_SHEET.png
  python scripts/home-cat-rest-sprites.py [ASSET_DIR] --held-source HELD.png

The optional source packs two new key poses. All other atlas cells stay intact.
Pillow, NumPy and SciPy are offline tools only.
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import find_objects, label, map_coordinates

WIDTH, HEIGHT, COUNT = 192, 96, 48
HELD_SHA = '894e7dc0ba200d3548c44c04ce7055a1a409eb158aaa139798ad129e1cb3b09a'
SOURCE_SHA = '4832f3d23d1f377af2bf8a981077a8dd12c91bac5bee89615db6c4ca1f6475be'


def get_pose(atlas, manifest, name):
    col, row = (manifest[name][key] for key in ('column', 'row'))
    return atlas.crop((col * WIDTH, row * HEIGHT, (col + 1) * WIDTH, (row + 1) * HEIGHT))


def pack_poses(output, source):
    if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE_SHA:
        raise ValueError('Expected the original seated and nap artwork')
    atlas_path = output / 'poses.webp'
    manifest_path = output / 'frames.json'
    manifest = json.loads(manifest_path.read_text())
    atlas = Image.open(atlas_path).convert('RGBA')
    sheet = Image.open(source).convert('RGBA')
    for i, (name, slot, x) in enumerate((('sit', 17, 64), ('nap', 18, 51))):
        tile = sheet.crop((i * sheet.width // 2, 0, (i + 1) * sheet.width // 2, sheet.height))
        tile.putalpha(tile.getchannel('A').point(lambda alpha: alpha if alpha >= 24 else 0))
        tile = tile.crop(tile.getbbox())
        # The same head scale across both poses; place on the idle ground
        # line and register the face near the original standing eye center.
        tile = tile.resize((round(tile.width * .15), round(tile.height * .15)), Image.Resampling.LANCZOS)
        frame = Image.new('RGBA', (WIDTH, HEIGHT))
        frame.paste(tile, (x, HEIGHT - tile.height))
        row, col = divmod(slot, 4)
        atlas.paste(frame, (col * WIDTH, row * HEIGHT))
        manifest[name] = {'column': col, 'row': row, 'yarn': None}
    atlas.save(atlas_path, lossless=True, method=6)
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')


def pack_held(output, source):
    if hashlib.sha256(source.read_bytes()).hexdigest() != HELD_SHA:
        raise ValueError('Expected the original held kitten artwork')
    atlas_path = output / 'poses.webp'
    manifest_path = output / 'frames.json'
    manifest = json.loads(manifest_path.read_text())
    atlas = Image.open(atlas_path).convert('RGBA')
    tile = Image.open(source).convert('RGBA')
    tile.putalpha(tile.getchannel('A').point(lambda alpha: alpha if alpha >= 24 else 0))
    tile = tile.crop(tile.getbbox())
    # Keep the original eye separation and head size. The 72px silhouette
    # leaves 12 CSS pixels above the ears for lifting within the 48px lane.
    tile = tile.resize((round(tile.width * .158), round(tile.height * .158)), Image.Resampling.LANCZOS)
    if tile.height > 72 or tile.width > WIDTH - 17:
        raise ValueError('Held pose does not fit the reserved lift margin')
    frame = Image.new('RGBA', (WIDTH, HEIGHT))
    frame.paste(tile, (17, HEIGHT - tile.height))
    atlas.paste(frame, (3 * WIDTH, 4 * HEIGHT))
    manifest['held'] = {'column': 3, 'row': 4, 'yarn': None}
    atlas.save(atlas_path, lossless=True, method=6)
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')


def eye_boxes(frame):
    pixels = np.asarray(frame)
    bright = (pixels[:, :, 3] >= 128) & (pixels[:, :, :3].mean(2) > 125)
    regions, _ = label(bright)
    boxes = []
    for i, (ys, xs) in enumerate(find_objects(regions), 1):
        if (regions == i).sum() > 8:
            boxes.append((xs.start, ys.start, xs.stop, ys.stop))
    if len(boxes) != 2:
        raise ValueError(f'Expected two eye rims, found {boxes}')
    return boxes


def rest_frame(frame, pose, index, eyes):
    if index == 0:
        return frame.copy()
    t = index / COUNT
    y, x = np.indices((HEIGHT, WIDTH), dtype=np.float32)

    def region(cx, cy, rx, ry):
        return np.exp(-((x - cx) / rx) ** 2 - ((y - cy) / ry) ** 2)

    # Preserve the ground and face. The chest/back rises with the inhale;
    # ears and tail have separate phases, not a scale of the whole kitten.
    breath = (1 - np.cos(t * 2 * np.pi)) / 2
    twitch = np.exp(-((t - .70) / .045) ** 2)
    ground = np.clip((94 - y) / 12, 0, 1)
    if pose == 'idle':
        dx = 2.4 * np.sin(t * 2 * np.pi) * region(64, 36, 11, 20)
        dx += 1.5 * twitch * region(96, 21, 9, 9)
        dy = 1.25 * breath * region(85, 58, 22, 19)
    elif pose == 'sit':
        dx = 1.3 * np.sin(t * 2 * np.pi) * region(72, 87, 13, 8)
        dx += 1.5 * twitch * region(96, 23, 9, 10)
        dy = 1.6 * breath * region(99, 69, 21, 19)
    else:
        dx = 1.3 * twitch * region(94, 49, 9, 8)
        dy = 2.0 * breath * region(79, 68, 26, 15)
        if pose == 'sleep':
            # This original pose includes yarn. Keep its contact anchor
            # and all baked ball pixels stationary.
            ball_clearance = 1 - (np.clip((x - 110) / 12, 0, 1) * np.clip((y - 62) / 10, 0, 1))
            dx *= ball_clearance
            dy *= ball_clearance
    coords = np.stack([y + dy * ground, x + dx * ground])

    # Blink by compressing the actual eye art vertically. The adjacent black
    # coat fills the vacated area; never crossfade a second face over it.
    closure = np.exp(-((t - .62) / .033) ** 2)
    if eyes:
        for left, top, right, bottom in eyes:
            cx, cy = (left + right) / 2, (top + bottom) / 2
            radius = (right - left) / 2 + 3
            horizontal = np.clip(1 - ((x - cx) / radius) ** 2, 0, 1)
            half = (bottom - top) / 2 + 1
            compressed = half * (1 - .86 * closure)
            outer = half + 5
            mapped = np.interp(y, [cy - outer, cy - compressed, cy + compressed, cy + outer],
                               [cy - outer, cy - half, cy + half, cy + outer])
            coords[0] += (mapped - y) * horizontal * (np.abs(y - cy) < outer)

    rgba = np.asarray(frame.convert('RGBa'), dtype=np.float32)
    warped = np.stack([map_coordinates(rgba[..., c], coords, order=1, mode='constant') for c in range(4)], axis=-1)
    # Keep the planted feet pixel-exact even during a breath.
    warped[94:] = rgba[94:]
    return Image.fromarray(np.uint8(np.clip(warped + .5, 0, 255)), 'RGBa').convert('RGBA')


def build(output):
    manifest = json.loads((output / 'frames.json').read_text())
    atlas = Image.open(output / 'poses.webp').convert('RGBA')
    # Four rows share one decoded image and each loop has 48 slots.
    sheet = Image.new('RGBA', (COUNT * WIDTH, 4 * HEIGHT))
    for row, pose in enumerate(('idle', 'sit', 'nap', 'sleep')):
        frame = get_pose(atlas, manifest, pose)
        eyes = eye_boxes(frame) if pose in ('idle', 'sit') else []
        for i in range(COUNT):
            sheet.paste(rest_frame(frame, pose, i, eyes), (i * WIDTH, row * HEIGHT))
    sheet.save(output / 'rest.webp', lossless=True, method=6)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, nargs='?', default=Path('src/features/home/cat-assets'))
    parser.add_argument('--source', type=Path)
    parser.add_argument('--held-source', type=Path)
    args = parser.parse_args()
    if args.source:
        pack_poses(args.output, args.source)
    if args.held_source:
        pack_held(args.output, args.held_source)
    if args.source or not args.held_source:
        build(args.output)
