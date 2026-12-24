#!/usr/bin/env python3
"""The four maps: their terrain as served, and what moves on them all the time.

    python3 scripts/world/build_maps.py designs dashboard

Reads designs/maps/<name>.png and writes
    dashboard/public/world/<terrain>.jpg            the painted map, 2688 x 1504
    dashboard/public/world/ambient/<map>-<id>.png   8 frames side by side: water, or a light
    dashboard/src/world/mapAmbient.generated.ts     where each strip lies on its map
Every frame is made FROM THE DRAWN ART: water is the map's own pixels rippling, a light is its own
glowing pixels pulsing. Whatever does not move is left transparent. All boxes are read off the art
at 1344 x 752, like the positions in sites.ts.
"""
import math, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H, S, FRAMES = 1344, 752, 2, 8
MAPS = {'base': ('pit', 'terrain'), 'city': ('city', 'terrain-city'), 'ruin': ('ruin', 'terrain-ruin'), 'ice': ('ice', 'terrain-ice')}
# map id -> [(strip id, outline of the water)]
WATER = {
    'base': [('pond', [(262, 748), (290, 712), (420, 694), (566, 668), (592, 652), (770, 652), (742, 664), (690, 700), (560, 722), (430, 732), (330, 750)])],
    'city': [('pond', [(446, 651), (543, 606), (690, 655), (532, 708)])],
    'ruin': [('pond', [(588, 592), (650, 528), (740, 582), (657, 622)])],
    'ice': [('pond', [(590, 664), (606, 648), (640, 642), (676, 650), (690, 666), (672, 682), (636, 690), (602, 682)])],
}
# map id -> [(strip id, box, which light)]
LIGHTS = {
    'base': [('light', (300, 108, 485, 214), 'warm')],
    'city': [('light', (868, 276, 932, 322), 'red')],
    'ruin': [('light', (1140, 20, 1225, 140), 'red')],
    'ice': [('light', (1196, 296, 1238, 440), 'warm')],
}


def sample(img, xs, ys):
    h, w = img.shape[:2]
    xs = np.clip(xs, 0, w - 1.001); ys = np.clip(ys, 0, h - 1.001)
    x0 = xs.astype(int); y0 = ys.astype(int); fx = (xs - x0)[..., None]; fy = (ys - y0)[..., None]
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy) + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def soft(mask, blur):
    return np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(blur))).astype(np.float32) / 255


def entry(name, sid, box, fps):
    x0, y0, x1, y1 = box
    return f"{sid}: {{ src: '/world/ambient/{name}-{sid}.png', frames: {FRAMES}, fps: {fps}, x: {x0 / W:.5f}, y: {y0 / H:.5f}, w: {(x1 - x0) / W:.5f}, h: {(y1 - y0) / H:.5f} }}"


def save(frames, path):
    h, w = frames[0].shape[:2]
    strip = Image.new('RGBA', (w * FRAMES, h))
    for k, f in enumerate(frames):
        f = np.where(f[..., 3:] < 1, 0, f)   # nothing hidden under full transparency: a smaller file
        strip.paste(Image.fromarray(np.clip(f, 0, 255).astype(np.uint8), 'RGBA'), (k * w, 0))
    strip.save(path)


def water(im, name, sid, poly, out):
    xs, ys = [p[0] for p in poly], [p[1] for p in poly]
    box = (max(0, min(xs) - 4), max(0, min(ys) - 4), min(W, max(xs) + 4), min(H, max(ys) + 4))
    rgb = np.asarray(im.crop([v * S for v in box])).astype(np.float32)
    h, w = rgb.shape[:2]
    m = Image.new('L', (w, h)); ImageDraw.Draw(m).polygon([((x - box[0]) * S, (y - box[1]) * S) for x, y in poly], fill=255)
    # Only what is water-coloured inside the outline moves; rims, rock and steps stay still.
    wet = (rgb[..., 2] >= rgb[..., 0] - 25) & (np.asarray(m) > 0)
    wet = np.asarray(Image.fromarray((wet * 255).astype(np.uint8)).filter(ImageFilter.MedianFilter(7))) > 127
    al = soft(wet, 2.5) * (np.asarray(m.filter(ImageFilter.MinFilter(5))) > 0)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32); lum = rgb.mean(2); frames = []
    for k in range(FRAMES):
        t = 2 * math.pi * k / FRAMES
        dx = (2.4 * np.sin(yy / 9 + t) + 1.2 * np.sin((xx + yy) / 21 - t)) * al
        dy = (1.6 * np.cos(xx / 15 + t) + 0.9 * np.sin((xx - yy) / 19 + t)) * al
        f = sample(rgb, xx + dx, yy + dy)
        glint = np.clip((lum - 60) / 110, 0, 1) * (0.5 + 0.5 * np.sin((xx * 0.9 + yy) / 38 - t))
        f = f * (1 + 0.3 * glint[..., None]) + 18 * (glint ** 2)[..., None]
        frames.append(np.dstack([f, al * 255]))
    save(frames, os.path.join(out, f'{name}-{sid}.png'))
    print(f'{name}-{sid}: {w}x{h}, water covers {al.mean():.0%}')
    return entry(name, sid, box, 6)


def light(im, name, sid, box, kind, out):
    rgb = np.asarray(im.crop([v * S for v in box])).astype(np.float32); r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lit = (r > 170) & (r > g + 70) & (r > b + 40) if kind == 'red' else (r > 150) & (r > b + 60) & (g > 70)
    halo = np.clip(soft(lit, 2) + 1.4 * soft(lit, 14), 0, 1)
    colour = np.array([255, 60, 50] if kind == 'red' else [255, 176, 84], np.float32)
    h, w = r.shape; yy, xx = np.mgrid[0:h, 0:w]
    edge = np.clip(np.minimum.reduce([xx, yy, w - 1 - xx, h - 1 - yy]) / 12, 0, 1)
    frames = []
    for k in range(FRAMES):
        glow = 0.5 - 0.5 * math.cos(2 * math.pi * k / FRAMES)
        if kind == 'warm':
            glow = 0.35 + 0.4 * glow + 0.25 * (k % 3 == 1)
        frames.append(np.dstack([np.broadcast_to(colour, rgb.shape), halo * edge * glow * (150 if kind == 'red' else 70)]))
    save(frames, os.path.join(out, f'{name}-{sid}.png'))
    print(f'{name}-{sid}: {w}x{h}, {lit.mean():.1%} lit')
    return entry(name, sid, box, 5)


def main():
    designs, dash = sys.argv[1], sys.argv[2]
    world = os.path.join(dash, 'public', 'world'); out = os.path.join(world, 'ambient'); lines = []
    for mid, (art, served) in MAPS.items():
        im = Image.open(os.path.join(designs, 'maps', f'{art}.png')).convert('RGB').resize((W * S, H * S), Image.LANCZOS)
        im.save(os.path.join(world, f'{served}.jpg'), quality=88)
        strips = [water(im, mid, s, p, out) for s, p in WATER[mid]] + [light(im, mid, s, b, k, out) for s, b, k in LIGHTS[mid]]
        lines.append(f"  {mid}: {{\n    " + ',\n    '.join(strips) + ',\n  },')
    with open(os.path.join(dash, 'src', 'world', 'mapAmbient.generated.ts'), 'w') as f:
        f.write("// GENERATED by scripts/world/build_maps.py — do not edit by hand.\nimport type { AmbientStrip } from './ambient.generated';\n"
                "/** What moves on each map all the time (water, lights), by plate id. `x`,`y`,`w`,`h` are fractions of the plate. */\n"
                "export const MAP_AMBIENT: Record<string, Record<string, AmbientStrip & { x: number; y: number; w: number; h: number }>> = {\n" + '\n'.join(lines) + '\n};\n')


if __name__ == '__main__':
    main()
