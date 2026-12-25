#!/usr/bin/env python3
"""Ambient motion for the map: things that move all the time, whatever the agents are doing.

    python3 scripts/world/build_ambient.py designs dashboard

Every frame is made FROM THE DRAWN ART, never drawn here: the hologram and
the water station's tank are their own sprites, with their glowing pixels pulsing and drifting.

Writes, into dashboard/public/world/ambient/:
    holo-table.png      N frames of the whole sprite
    water-station.png   N frames of the whole sprite
    dish.png            N frames of the whole sprite, its head sweeping left and right
and dashboard/src/world/ambient.generated.ts.
Run build_world_kit.py first: this reads the sprites it wrote. (Each map's own water and lights: build_maps.py.)
"""
import sys, os, math
from PIL import Image, ImageFilter
import numpy as np


FRAMES = 20

def sample(img, xs, ys):
    """Bilinear sample of an HxWxC float image at float coordinates."""
    h, w = img.shape[:2]
    xs = np.clip(xs, 0, w - 1.001); ys = np.clip(ys, 0, h - 1.001)
    x0 = np.floor(xs).astype(int); y0 = np.floor(ys).astype(int)
    fx = (xs - x0)[..., None]; fy = (ys - y0)[..., None]
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
            + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def glow(name, kit, out, pick, bob):
    """Pulse (and gently lift) the glowing pixels of one sprite. `pick` says which pixels glow."""
    img = Image.open(os.path.join(kit, f'{name}.png')).convert('RGBA')
    px = np.asarray(img).astype(np.float32)
    r, g, b, a = px[..., 0], px[..., 1], px[..., 2], px[..., 3]
    h, w = a.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    lit = pick(r, g, b, a, xx / w, yy / h)
    soft = np.asarray(Image.fromarray((lit * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.5))).astype(np.float32) / 255
    strip = Image.new('RGBA', (w * FRAMES, h), (0, 0, 0, 0))
    for k in range(FRAMES):
        t = 2 * math.pi * k / FRAMES
        # The lit part drifts up and down; a scan band travels through it; everything else is still.
        moved = sample(px, xx, yy + bob * math.sin(t) * soft)
        band = 0.5 + 0.5 * np.sin(yy / 5.0 - t * 2)
        gain = 1 + soft * (0.16 * math.sin(t) + 0.14 * band)
        frame = moved.copy()
        frame[..., :3] = np.clip(moved[..., :3] * gain[..., None] + (18 * soft * band)[..., None], 0, 255)
        strip.paste(Image.fromarray(frame.astype(np.uint8), 'RGBA'), (k * w, 0))
    strip.save(os.path.join(out, f'{name}.png'), optimize=True)
    print(f'{name:16s}{FRAMES} frames of {w}x{h}, {lit.mean() * 100:.0f}% of it glows')
    return f"'{name}': {{ src: '/world/ambient/{name}.png', frames: {FRAMES}, fps: 12, w: {w}, h: {h} }}"


def sway(name, kit, out, neck, degrees):
    """Turn the top of a sprite a few degrees left and right about its neck, like a dish
    sweeping the sky. `neck` is how far down the sprite (0..1) the moving part ends: above it
    everything turns, below it nothing moves, and the two are blended across the joint."""
    src = Image.open(os.path.join(kit, f'{name}.png')).convert('RGBA')
    # Room to turn in: the still sprite is trimmed tight, so the turned head needs a margin
    # (equal left and right, and above) or it would be cut off at the edge of its own frame.
    pad = round(src.width * 0.16)
    img = Image.new('RGBA', (src.width + 2 * pad, src.height + pad), (0, 0, 0, 0))
    img.paste(src, (pad, pad))
    neck = (pad + neck * src.height) / img.height
    px = np.asarray(img).astype(np.float32)
    h, w = px.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # 1 above the neck, 0 below it, a short ramp across it.
    part = np.clip((neck * h - yy) / (0.07 * h) + 0.5, 0, 1)
    alpha = px[..., 3]
    cols = np.nonzero((alpha[: int(neck * h)] > 40).any(axis=0))[0]
    cx, cy = (cols.min() + cols.max()) / 2.0, neck * h
    strip = Image.new('RGBA', (w * FRAMES, h), (0, 0, 0, 0))
    for k in range(FRAMES):
        ang = math.radians(degrees) * math.sin(2 * math.pi * k / FRAMES)
        c, sn = math.cos(ang), math.sin(ang)
        # Where each output pixel of the turned part comes from (inverse rotation about the neck).
        sx = cx + (xx - cx) * c + (yy - cy) * sn
        sy = cy - (xx - cx) * sn + (yy - cy) * c
        turned = sample(px, sx, sy)
        inside = ((sx >= 0) & (sx <= w - 1) & (sy >= 0) & (sy <= h - 1))[..., None]
        turned = np.where(inside, turned, 0)
        frame = turned * part[..., None] + px * (1 - part[..., None])
        strip.paste(Image.fromarray(np.clip(frame, 0, 255).astype(np.uint8), 'RGBA'), (k * w, 0))
    strip.save(os.path.join(out, f'{name}.png'), optimize=True)
    print(f'{name:16s}{FRAMES} frames of {w}x{h}, sways {degrees} degrees about {neck:.0%} down')
    return f"'{name}': {{ src: '/world/ambient/{name}.png', frames: {FRAMES}, fps: 8, w: {w}, h: {h} }}"


def cyan(r, g, b, a, u, v):
    return (a > 60) & (b > 150) & (g > 140) & (b > r + 40)


def main():
    designs, dash = sys.argv[1], sys.argv[2]
    kit = os.path.join(dash, 'public', 'world', 'kit')
    out = os.path.join(dash, 'public', 'world', 'ambient')
    os.makedirs(out, exist_ok=True)
    sprites = [
        glow('holo-table', kit, out, lambda r, g, b, a, u, v: cyan(r, g, b, a, u, v) & (v < 0.62), bob=2.0),
        glow('water-station', kit, out, cyan, bob=0.0),
        sway('dish', kit, out, neck=0.6, degrees=9),
    ]
    with open(os.path.join(dash, 'src', 'world', 'ambient.generated.ts'), 'w') as f:
        f.write("// GENERATED by scripts/world/build_ambient.py — do not edit by hand.\n"
                "// Ambient motion: frames made from the drawn art, played all the time.\n"
                "export interface AmbientStrip { src: string; frames: number; fps: number }\n"
                "/** In place of a structure's still sprite, by kit name. `w`,`h`: one frame, in the still sprite's own pixels (larger when the motion needs room). */\n"
                f"export const AMBIENT_PROPS: Record<string, AmbientStrip & {{ w: number; h: number }}> = {{ {', '.join(sprites)} }};\n")


if __name__ == '__main__':
    main()
