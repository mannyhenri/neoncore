#!/usr/bin/env python3
"""
THE MEDALS AND THE SMALL SCENES: the drawn sheets (designs/kit/medals_a.png, medals_b.png, empties.png)
cut into the pictures the dashboard shows.

    python3 scripts/world/build_medals.py <designs> <dashboard>

Writes public/rewards/<family>.png: one row of seven medals, the same medal struck in each tier's metal
(RewardMedal.tsx TIER_METALS), and public/world/empty/<id>.png (components/EmptyScene.tsx).
"""
import os, sys
import numpy as np
from PIL import Image
from scipy import ndimage as nd

A = [['releases', 'commend', 'features', 'bugs'], ['qa', 'clean', 'streak', 'ontime'], ['fastfix', 'epics', 'briefing', 'goal']]
B = [['mvp', 'firsttry'], ['epicstreak', 'epicqa']]
EMPTY = [['log', 'cargo', 'drawing'], ['launch', 'journey', 'specimen']]
GUIDE = [['overview', 'agents', 'canvas', 'goals'], ['heartbeat', 'learnings', 'decisions', 'outputs'], ['connectors', 'permissions', 'machines', 'gauge']]
METALS = ['#C8803A', '#C9D2E0', '#F5C542', '#8FE3F0', '#B79CFF', '#FF7AC8', '#FF5A4A']
W, H = 128, 212


def figures(path, rows, cols, hole):
    a = np.asarray(Image.open(path).convert('RGB')).astype(int); light = (a.min(2) > 225) & (a.max(2) - a.min(2) < 14)
    lab, n = nd.label(light); size = nd.sum(light, lab, range(n + 1)); edge = set(lab[0]) | set(lab[-1]) | set(lab[:, 0]) | set(lab[:, -1])
    ground = np.isin(lab, [i for i in edge if i]) | (light & (size > hole)[lab] & (a.min(2) > 240)); ground = nd.binary_dilation(ground, iterations=2)
    al = np.clip(nd.uniform_filter((~ground).astype(float), 3) * 255, 0, 255).astype(np.uint8)
    im = Image.fromarray(np.dstack([a.astype(np.uint8), al]), 'RGBA'); h, w = al.shape; lab, n = nd.label(nd.binary_dilation(~ground, iterations=6)); cells = {}
    for i, (y, x) in enumerate(nd.center_of_mass(lab > 0, lab, range(1, n + 1)), 1):          # everything whose middle is in a cell of the grid is that figure
        cells.setdefault((int(y / h * rows), int(x / w * cols)), []).append(i)
    out = []
    for r in range(rows):
        out.append([])
        for c in range(cols):
            m = np.isin(lab, cells[r, c]); o = np.asarray(im).copy(); o[..., 3] = np.where(m, o[..., 3], 0)
            lb, k = nd.label(o[..., 3] > 60); size = nd.sum(o[..., 3] > 60, lb, range(k + 1)); o[..., 3] = np.where((size > 60)[lb], o[..., 3], 0)
            o = Image.fromarray(o, 'RGBA'); out[-1].append(o.crop(Image.fromarray(((np.asarray(o)[..., 3] > 60) * 255).astype(np.uint8)).getbbox()))
    return out


def struck(medal, colour):
    """The same medal in another metal: the disc and the bar take the metal, the ribbon keeps its own colour."""
    m = np.asarray(medal).astype(np.float32).copy(); h, w = m.shape[:2]; rgb = m[..., :3] / 255; lum = (rgb * [.3, .59, .11]).sum(2)
    disc = np.arange(h)[:, None] > h - w * 1.09; bar = np.arange(h)[:, None] < h * .058
    k = (disc | bar) * np.ones((h, w)); ref = np.percentile(lum[(m[..., 3] > 200) & (k > 0)], 80)
    c = np.array([int(colour[i:i + 2], 16) / 255 for i in (1, 3, 5)]); t = np.clip(lum / ref, 0, 1.5)[..., None]
    metal = np.where(t < 1, c * .93 * t ** 1.12, c * .93 + (1 - c * .93) * np.clip((t - 1) * 1.1, 0, .8))
    m[..., :3] = np.where(k[..., None] > 0, metal, rgb) * 255; return Image.fromarray(np.clip(m, 0, 255).astype(np.uint8), 'RGBA')


def guides(kit, dash):
    """The Guide's chapters, one object each (components/GuideModal.tsx); the last one is the empty Tokens chart (EmptyScene)."""
    out = os.path.join(dash, 'public/world/guide'); os.makedirs(out, exist_ok=True)
    for r, row in enumerate(figures(os.path.join(kit, 'guide.png'), 3, 4, 700)):
        for c, m in enumerate(row):
            name = GUIDE[r][c]; big = name == 'gauge'; m.thumbnail((320, 260) if big else (200, 176), Image.LANCZOS)
            m.save(os.path.join(dash, 'public/world/empty/gauge.png') if big else os.path.join(out, f'{name}.png')); print(name, m.size)


if __name__ == '__main__':
    kit, dash = os.path.join(sys.argv[1], 'kit'), sys.argv[2]
    out = os.path.join(dash, 'public/rewards'); os.makedirs(out, exist_ok=True)
    for f, names in (('medals_a', A), ('medals_b', B)):
        for r, row in enumerate(figures(os.path.join(kit, f'{f}.png'), len(names), len(names[0]), 40)):
            for c, m in enumerate(row):
                S = Image.new('RGBA', (W * 7, H)); k = min((W - 4) / m.width, (H - 4) / m.height)
                for i, colour in enumerate(METALS):
                    g = struck(m, colour).resize((round(m.width * k), round(m.height * k)), Image.LANCZOS); S.alpha_composite(g, (i * W + (W - g.width) // 2, H - 2 - g.height))
                S.save(os.path.join(out, f'{names[r][c]}.png'))
    out = os.path.join(dash, 'public/world/empty'); os.makedirs(out, exist_ok=True)
    for r, row in enumerate(figures(os.path.join(kit, 'empties.png'), 2, 3, 700)):
        for c, m in enumerate(row):
            m.thumbnail((320, 260), Image.LANCZOS); m.save(os.path.join(out, f'{EMPTY[r][c]}.png')); print(EMPTY[r][c], m.size)
    guides(kit, dash)
