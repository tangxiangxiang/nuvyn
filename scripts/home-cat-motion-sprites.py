#!/usr/bin/env python3
"""Offline sprite packing and motion interpolation; no browser dependencies.

Usage: python scripts/home-cat-motion-sprites.py [TURN_SHEET.png] [ASSET_DIR]
       python scripts/home-cat-motion-sprites.py --reaction SHEET.png [ASSET_DIR]
       python scripts/home-cat-motion-sprites.py --smooth [ASSET_DIR]
The walk midpoint frames are derived from the original 24-frame walk.png.
The optional turn sheet is the three-pose transparent reference art.
"""
import hashlib
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates, median_filter, label, shift

WALK_SHA = '30c25f6d83400932742a36754a80b969f6494091967e1076b8173052c5714628'
TURN_SHA = '1bb6a4d2982cc315116cca6e78d2959df2b2ae674b85d007fa7d27d8b74d1abf'
REACTION_SHA = 'f66cb5e8ca775abcc8c705786dab5c9b5e737177261f1c64c849b974cdd35bd9'


def load_rgba(image):
    return np.asarray(image.convert('RGBa'), dtype=np.float32) / 255


def flow(a, b):
    # Local multi-channel patch matching. Alpha carries the silhouette, while
    # premultiplied color preserves small eyes and whiskers during the warp.
    best = np.full(a.shape[:2], np.inf, dtype=np.float32)
    motion = np.zeros((*a.shape[:2], 2), dtype=np.float32)
    for dy in range(-7, 8):
        for dx in range(-7, 8):
            candidate = np.roll(b, (-dy, -dx), axis=(0, 1))
            delta = (a - candidate) ** 2
            cost = gaussian_filter(delta[..., :3].sum(axis=-1) + 1.5 * delta[..., 3], 2.0)
            cost += .00012 * (dx * dx + dy * dy)
            better = cost < best
            best[better] = cost[better]
            motion[better] = dy, dx
    return np.stack([gaussian_filter(median_filter(motion[..., axis], 3), 1.1) for axis in range(2)], axis=0)


def warp_half(source, motion):
    grid = np.indices(source.shape[:2], dtype=np.float32)
    coords = grid.copy()
    for _ in range(3):
        coords = grid - .5 * np.stack([map_coordinates(m, coords, order=1, mode='nearest') for m in motion])
    return np.stack([map_coordinates(source[..., c], coords, order=1, mode='constant') for c in range(4)], axis=-1)


def midpoint(a, b, preserve_blink=False):
    # Warp the two neighboring poses toward the same time before combining
    # aligned, premultiplied pixels. Never crossfade the unchanged frames.
    a, b = load_rgba(a), load_rgba(b)
    a, b = np.pad(a, ((8, 8), (8, 8), (0, 0))), np.pad(b, ((8, 8), (8, 8), (0, 0)))
    mid = (warp_half(a, flow(a, b)) + warp_half(b, flow(b, a))) / 2
    mid = mid[8:-8, 8:-8]
    if preserve_blink:
        # Occlusion makes the opening blink unsuitable for optical-flow eye
        # interpolation. Keep its original sharp eye shape until the next
        # keyframe, while the legs and rest of the silhouette still move.
        y, x = np.indices(mid.shape[:2])
        face = (np.clip((x - 48) / 8, 0, 1) * np.clip((50 - y) / 7, 0, 1))[..., None]
        mid = mid * (1 - face) + a[8:-8, 8:-8] * face
    mid = np.uint8(np.clip(mid * 255 + .5, 0, 255))
    return Image.fromarray(mid, 'RGBa').convert('RGBA')


def walk_sprites(output):
    source_path = output / 'walk.png'
    if hashlib.sha256(source_path.read_bytes()).hexdigest() != WALK_SHA:
        raise ValueError('Expected the exact original 24-frame walk strip')
    with Image.open(source_path) as source:
        if source.size != (24 * 106, 96):
            raise ValueError('Unexpected walk strip dimensions')
        frames = [source.crop((i * 106, 0, (i + 1) * 106, 96)).convert('RGBA') for i in range(24)]
    strip = Image.new('RGBA', (48 * 106, 96))
    for i, frame in enumerate(frames):
        # The opening blink runs once; the steady gait loops back to frame 9.
        following = frames[8 if i == 23 else i + 1]
        strip.paste(frame, (2 * i * 106, 0))
        strip.paste(midpoint(frame, following, preserve_blink=i < 3), ((2 * i + 1) * 106, 0))
    strip.save(output / 'walk-smooth.webp', lossless=True, method=6)


def eye_center(image):
    pixels = np.asarray(image)
    y, x = np.where((pixels[:, :, 3] >= 128) & (pixels[:, :, :3].mean(2) > 150))
    if not len(x):
        raise ValueError('Missing eye registration')
    return np.array((y.mean(), x.mean()))


def registered_midpoint(a, b, conservative=False):
    # A hop can change altitude beyond the local flow search radius. Align
    # both frames at their halfway eye position before interpolating limbs.
    # Use a one-sided motion warp, not a crossfade: a blended silhouette
    # paints two semi-transparent tails/paws when their shapes change.
    delta = (eye_center(b) - eye_center(a)) / 2
    pad = 16 + int(np.ceil(np.abs(delta).max()))
    def registered(image, movement):
        padded = np.pad(load_rgba(image), ((pad, pad), (pad, pad), (0, 0)))
        return shift(padded, (*np.rint(movement), 0), order=0, mode='constant', prefilter=False)
    first, second = registered(a, delta), registered(b, -delta)
    mask_a, mask_b = first[..., 3] >= .5, second[..., 3] >= .5
    overlap = (mask_a & mask_b).sum() / (mask_a | mask_b).sum()
    bottom_a = np.where(np.asarray(a)[..., 3] >= 128)[0].max()
    bottom_b = np.where(np.asarray(b)[..., 3] >= 128)[0].max()
    target_bottom = round((bottom_a + bottom_b) / 2)
    # When a limb or tail changes topology substantially, a local flow warp
    # can tear its outline. Prefer one clean authored silhouette at the
    # halfway position over a smeared or disconnected invented paw. During
    # the anticipation/landing on the ground, keep the local body transition.
    if overlap < (.78 if conservative and abs(int(bottom_b) - int(bottom_a)) > 1 else .73):
        result = registered(a, (target_bottom - bottom_a, delta[1]))[pad:-pad, pad:-pad]
        return Image.fromarray(np.uint8(np.clip(result * 255 + .5, 0, 255)), 'RGBa').convert('RGBA')
    result = warp_half(first, flow(first, second))
    # Eyes and their tiny catchlights are not elastic. Retain the registered
    # original eye pixels in the middle of the local warp, with a soft seam
    # in the surrounding black coat so the kitten never gains blurry eyes.
    bright = (first[..., 3] >= .5) & ((first[..., :3].mean(2) / np.maximum(first[..., 3], 1e-6)) > 150 / 255)
    y, x = np.where(bright)
    if len(x):
        yy, xx = np.indices(bright.shape)
        edge = np.minimum.reduce([xx - x.min() + 4, x.max() + 4 - xx, yy - y.min() + 4, y.max() + 4 - yy])
        mask = np.clip(edge / 3, 0, 1)[..., None]
        result = result * (1 - mask) + first * mask
    # Keep the halfway foot-height on the same ground/airborne trajectory,
    # rather than lifting a planted paw because of a local registration error.
    result_bottom = np.where(result[..., 3] >= .5)[0].max() - pad
    if abs(int(result_bottom) - target_bottom) > 1:
        result = shift(result, (target_bottom - result_bottom, 0, 0), order=0, mode='constant', prefilter=False)
    result = result[pad:-pad, pad:-pad]
    return Image.fromarray(np.uint8(np.clip(result * 255 + .5, 0, 255)), 'RGBa').convert('RGBA')


def smooth_strips(output):
    # Retain every original key pose verbatim. Insert one actual
    # motion-compensated midpoint between each pair. A one-shot jump must
    # finish on the exact original idle frame, not loop to its first frame.
    for name, count, looping in [('run.png', 16, True), ('sprint.webp', 16, True), ('reaction.webp', 8, False)]:
        with Image.open(output / name) as source:
            if source.size != (192 * count, 96):
                raise ValueError(f'Unexpected keyframe dimensions for {name}')
            originals = [source.crop((i * 192, 0, (i + 1) * 192, 96)).convert('RGBA') for i in range(count)]
        total = count * 2 if looping else count * 2 - 1
        strip = Image.new('RGBA', (192 * total, 96))
        for i, frame in enumerate(originals):
            strip.paste(frame, (i * 384, 0))
            if looping or i + 1 < count:
                following = originals[(i + 1) % count]
                strip.paste(registered_midpoint(frame, following, conservative=not looping), (i * 384 + 192, 0))
        strip.save(output / f'{Path(name).stem}-smooth.webp', lossless=True, method=6)


def grounded_pose(tile):
    # Mechanical atlas preparation: remove tiny disconnected alpha specks,
    # uniformly scale the isolated generated pose and align its feet.
    data = np.array(tile.convert('RGBA'))
    groups, _ = label(data[..., 3] >= 16, structure=np.ones((3, 3)))
    sizes = np.bincount(groups.ravel())
    sizes[0] = 0
    data[sizes[groups] < 100] = 0
    sprite = Image.fromarray(data)
    bounds = sprite.getchannel('A').point(lambda value: 255 if value >= 32 else 0).getbbox()
    sprite = sprite.crop(bounds)
    sprite = sprite.resize((round(sprite.width * 75 / sprite.height), 75), Image.Resampling.LANCZOS)
    frame = Image.new('RGBA', (192, 96))
    frame.alpha_composite(sprite, ((192 - sprite.width) // 2, 94 - sprite.height))
    return frame


def turn_sprites(source_path, output):
    if hashlib.sha256(source_path.read_bytes()).hexdigest() != TURN_SHA:
        raise ValueError('Expected the original transparent three-frame turn sheet')
    with Image.open(source_path) as source, Image.open(output / 'poses.webp') as atlas:
        if source.mode != 'RGBA' or source.width % 3:
            raise ValueError('Expected three equally sized transparent tiles')
        width = source.width // 3
        right, front, left = [grounded_pose(source.crop((i * width, 0, (i + 1) * width, source.height))) for i in range(3)]
        idle = atlas.crop((0, 0, 192, 96)).convert('RGBA')
    # Start and end on the exact original idle sprite. Between those contact
    # poses, the standing cat pivots through three distinct angles.
    frames = [idle, right, front, left, idle.transpose(Image.Transpose.FLIP_LEFT_RIGHT)]
    strip = Image.new('RGBA', (len(frames) * 192, 96))
    for i, frame in enumerate(frames):
        strip.paste(frame, (i * 192, 0))
    strip.save(output / 'turn.webp', lossless=True, method=6)


def reaction_sprites(source_path, output):
    if hashlib.sha256(source_path.read_bytes()).hexdigest() != REACTION_SHA:
        raise ValueError('Expected the natural four-foot hop source sheet')
    with Image.open(source_path) as source, Image.open(output / 'poses.webp') as atlas:
        if source.mode != 'RGBA' or source.size != (1774, 887):
            raise ValueError('Unexpected reaction sheet dimensions')
        idle = atlas.crop((0, 0, 192, 96)).convert('RGBA')
        strip = Image.new('RGBA', (8 * 192, 96))
        strip.paste(idle, (0, 0))
        strip.paste(idle, (7 * 192, 0))
        # The generated middle poses retain one scale throughout. Preserve
        # the idle eye-center X while the spine and paws animate around it.
        # Anticipation and touchdown share the idle ground; the arc rises
        # through the two horizontal airborne poses and lands forepaws first.
        bottoms = (94, 92, 76, 68, 84, 94)
        for index, bottom in enumerate(bottoms, 1):
            row, col = divmod(index, 4)
            tile = source.crop((round(col * source.width / 4), round(row * source.height / 2),
                                round((col + 1) * source.width / 4), round((row + 1) * source.height / 2)))
            tile.putalpha(tile.getchannel('A').point(lambda value: value if value >= 24 else 0))
            bounds = tile.getchannel('A').getbbox()
            if bounds is None:
                raise ValueError('Empty reaction frame')
            sprite = tile.crop(bounds)
            pixels = np.asarray(sprite)
            eye_y, eye_x = np.where((pixels[:, :, 3] >= 128) & (pixels[:, :, :3].mean(axis=2) > 150))
            if eye_x.size == 0:
                raise ValueError('Missing reaction eye anchor')
            scale = .29
            sprite = sprite.resize((round(sprite.width * scale), round(sprite.height * scale)), Image.Resampling.LANCZOS)
            x = round(114.17 - eye_x.mean() * scale)
            y = bottom - sprite.height
            if x < 0 or x + sprite.width > 192 or y < 0:
                raise ValueError('Reaction frame exceeds the display slot')
            frame = Image.new('RGBA', (192, 96))
            frame.paste(sprite, (x, y))
            strip.paste(frame, (index * 192, 0))
        strip.save(output / 'reaction.webp', lossless=True, method=6)


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == '--smooth':
        output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path('src/features/home/cat-assets')
        smooth_strips(output)
    elif len(sys.argv) > 2 and sys.argv[1] == '--reaction':
        output = Path(sys.argv[3]) if len(sys.argv) > 3 else Path('src/features/home/cat-assets')
        reaction_sprites(Path(sys.argv[2]), output)
    else:
        output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path('src/features/home/cat-assets')
        walk_sprites(output)
        if len(sys.argv) > 1:
            turn_sprites(Path(sys.argv[1]), output)
