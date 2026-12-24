#!/usr/bin/env python3
"""Everyone in the app: the crew on the maps, and the figures that stand on the decks.

    python3 scripts/world/build_cast.py designs dashboard      (needs Pillow, numpy, scipy)

Reads designs/cast/*.png - sheets of whole figures on a plain or transparent ground - cuts each figure
out, puts all the frames of a sheet at one scale with their feet on one line, and writes
    dashboard/public/world/crew/<character>.png        4 frames x 11 cycles, 256 px cells
    dashboard/public/world/bridge/<figure>.png         4 frames x its cycles
    dashboard/src/world/crewAtlas.generated.ts, dashboard/src/world/bridge/bridge.generated.ts
The crew are lifted a little and given a thin light edge, so they are found at once on a dark map.
"""
import os, sys
import numpy as np
from PIL import Image
from scipy import ndimage as nd

CREW_ROWS = ['idle', 'walk', 'work', 'kneel', 'repair', 'tend', 'alert', 'rest', 'call', 'jump', 'sit']
CREW = {'mechanic': 'mech', 'pilot': 'pilot', 'scout': 'scout'}
CELL, STAND = 256, 204                       # a standing figure, with room above it for a raised arm
CAPTAIN_ROWS = ['idle', 'brief', 'call', 'log', 'celebrate', 'worry']
CAPTAINS = {'captain': 'captain', 'captain-general': 'general', 'captain-commander': 'commander', 'captain-admiral': 'admiral', 'captain-president': 'president'}
CAP_W, CAP_H = 400, 720
# figure -> art, cycles, frame width and height
POSTS = {**{n: (n, ['idle', 'work', 'call'], 400, 640) for n in ('engineer', 'operator', 'inspector', 'hunter')}, 'quartermaster': ('quartermaster', ['idle', 'work', 'call'], 320, 560), 'core': ('core', ['low', 'normal', 'high', 'warn'], 512, 560)}
BACKDROPS = {'goals': 'deck-goals', 'projects': 'deck', 'workflows': 'deck-workflows', 'tokens': 'deck-tokens', 'tasks': 'deck-tasks', 'qa': 'deck-qa', 'triage': 'deck-triage', 'logs': 'deck-logs',
             # the stages of a project that have a room of their own (Decks.tsx roomOf)
             'design': 'deck-design', 'prove': 'deck-prove', 'testers': 'deck-testers', 'release': 'deck-release', 'measure': 'deck-measure'}


def cut(path, least=40, gaps=False, white=False):
    """The figures alone. A sheet that came on an opaque light ground is keyed; a transparent one is cleaned."""
    im = Image.open(path).convert('RGBA'); a = np.asarray(im).copy(); al = a[..., 3]
    if (al > 60).mean() > .7:                                            # it has a ground
        rgb = a[..., :3].astype(int); mx, mn = rgb.max(2), rgb.min(2)
        light = (mn > 195) & (mx - mn < 16); lab, n = nd.label(light); size = nd.sum(light, lab, range(n + 1))
        ground = (size > 110)[lab] & light
        if white: ground = np.isin(lab, [i for i in set(lab[0]) | set(lab[-1]) | set(lab[:, 0]) | set(lab[:, -1]) if i])   # white hair is not ground: only what reaches the sheet's edge is
        if gaps: lb, m = nd.label(mn > 238); ground |= (nd.sum(mn > 238, lb, range(m + 1)) > 24)[lb] & (mn > 238)   # small gaps between an arm and a coat
        ground = nd.binary_dilation(ground) & (mn > 120) | ground
        fig = nd.binary_erosion(~ground)                                 # without the light fringe the ground leaves
        al = a[..., 3] = 0 * al
    else:
        fig = al > 150
    lab, n = nd.label(fig); size = nd.sum(fig, lab, range(n + 1)); fig &= (size >= least)[lab]
    soft = nd.binary_dilation(fig, iterations=2) & (al > 40) & (al < 250)
    a[..., 3] = np.where(fig, 255, np.where(soft, al, 0)); return Image.fromarray(a, 'RGBA')


def cable(S):
    """The operator's coiled cable: the light inside the coil is ground, too small and closed for `cut` to tell from her."""
    a = np.asarray(S).copy(); p = a[1280 + 330:1280 + 400]
    p[(np.arange(p.shape[1]) % 400 >= 100) & (np.arange(p.shape[1]) % 400 < 150) & (p[..., :3].min(2) > 200)] = 0
    return Image.fromarray(a, 'RGBA')


def box(im):
    return Image.fromarray(((np.asarray(im)[..., 3] > 100) * 255).astype(np.uint8)).getbbox()


def split(im, cols, rows):
    """Cells, cut where the sheet is emptiest near each grid line, so no arm or boot is cut off."""
    a = np.asarray(im)[..., 3] > 100
    def lines(profile, n, reach):
        L, out = len(profile), [0]
        for i in range(1, n):
            at, w = round(i * L / n), round(L / n * reach); seg = profile[at - w:at + w]; low = np.where(seg == seg.min())[0]
            out.append(at - w + int(low[np.argmin(abs(low - w))]))
        return out + [L]
    ys = lines(a.sum(1), rows, .32); out = []
    for r in range(rows):
        xs = lines(a[ys[r]:ys[r + 1]].sum(0), cols, .3)
        out.append([im.crop((xs[c], ys[r], xs[c + 1], ys[r + 1])) for c in range(cols)])
    return out


def row(frames, cw, ch, k, foot, jump=False):
    out = Image.new('RGBA', (cw * len(frames), ch)); base = max(box(f)[3] for f in frames)
    for c, f in enumerate(frames):
        b = box(f); g = f.crop(b); solid = np.asarray(g)[..., 3] > 100
        xs = np.where(solid[int(solid.shape[0] * .9):].any(0))[0]; cx = (xs.min() + xs.max()) / 2   # it stands on its feet
        g = g.resize((max(1, round(g.width * k)), max(1, round(g.height * k))), Image.LANCZOS)
        x = min(max(round(cw / 2 - cx * k), 2), max(2, cw - g.width - 2)); up = round((base - b[3]) * k) if jump else 0
        out.alpha_composite(g, (c * cw + x, max(0, foot - g.height - up)))
    return out


def edge(sheet, colour, alpha):
    fig = np.asarray(sheet)[..., 3] > 110; ring = nd.binary_dilation(fig, iterations=2) & ~fig
    o = np.zeros((*fig.shape, 4), np.uint8); o[ring] = (*colour, alpha); o = Image.fromarray(o, 'RGBA'); o.alpha_composite(sheet); return o


def lift(sheet):
    a = np.asarray(sheet).astype(np.float32).copy(); c = (a[..., :3] / 255) ** .72 * 1.08; g = c.mean(2, keepdims=True)
    a[..., :3] = np.clip((g + (c - g) * 1.35) * 255, 0, 255); return Image.fromarray(a.astype(np.uint8), 'RGBA')


def tall(frames):
    return max(box(f)[3] - box(f)[1] for f in frames)


def crew(src, out):
    lines = []
    for name, art in CREW.items():
        a = split(cut(os.path.join(src, f'{art}_a.png')), 4, 5); b = split(cut(os.path.join(src, f'{art}_b.png'), 300), 4, 6)
        ka, kb = STAND / tall(a[0]), STAND / tall(b[1][:1]); sheet = Image.new('RGBA', (CELL * 4, CELL * 11)); tops = []
        for i, frames in enumerate(a + b):
            k = ka if i < 5 else kb * (.92 if CREW_ROWS[i] in ('tend', 'rest', 'jump', 'sit') else 1)
            sheet.paste(row(frames, CELL, CELL, k, 250, jump=CREW_ROWS[i] == 'jump'), (0, i * CELL))
        sheet = edge(lift(sheet), (226, 236, 248), 235); sheet.save(os.path.join(out, f'{name}.png'))
        al = np.asarray(sheet)[..., 3] > 100
        for i, r in enumerate(CREW_ROWS):
            tops.append(f'{r}: {np.where(al[i * CELL:(i + 1) * CELL].any(1))[0].min() / CELL:.3f}')
        lines.append(f"    {name}: {{ src: '/world/crew/{name}.png', tops: {{ {', '.join(tops)} }} }},"); print(name, 'ok')
    return ("// GENERATED by scripts/world/build_cast.py — do not edit by hand.\n// One entry per drawn character: its atlas, and per animation how far down the cell\n"
            "// (0–1) the figure starts, so the overhead panel can sit just above the head.\nexport const CREW_ATLAS = {\n"
            f"  cell: {CELL},\n  frames: 4,\n  rows: [{', '.join(repr(r) for r in CREW_ROWS)}],\n  characters: {{\n" + '\n'.join(lines) + '\n  },\n} as const;\n')


def deck(src, out):
    sheets = {}
    def entry(name, rows, w, h):
        cyc = ', '.join(f'{r}: {{ row: {i}, frames: 4 }}' for i, r in enumerate(rows))
        sheets[name] = f"{{ src: '/world/bridge/{name}.png', frameW: {w}, frameH: {h}, rows: {{ {cyc} }} }}"
    for name, art in CAPTAINS.items():
        grid = split(cut(os.path.join(src, f'{art}_a.png'), 120), 4, 3) + split(cut(os.path.join(src, f'{art}_b.png'), 120), 4, 3)
        S = Image.new('RGBA', (CAP_W * 4, CAP_H * 6))
        for half in (0, 3):                                              # two sheets, each at its own scale
            k = (CAP_H - 24) / tall(grid[half])
            for i in range(half, half + 3):
                S.paste(row(grid[i], CAP_W, CAP_H, k, CAP_H - 6), (0, i * CAP_H))
        S.save(os.path.join(out, f'{name}.png')); entry(name, CAPTAIN_ROWS, CAP_W, CAP_H); print(name, S.size)
    for name, (art, rows, w, h) in POSTS.items():
        grid = split(cut(os.path.join(src, f'{art}.png'), 200, art == 'hunter', art == 'inspector'), 4, len(rows)); bs = [box(f) for r in grid for f in r]
        k = min((h - 24) / tall(grid[1] if name == 'core' else grid[0] if name == 'quartermaster' else [f for r in grid for f in r]), (w - 8) / max(b[2] - b[0] for b in bs)); S = Image.new('RGBA', (w * 4, h * len(rows)))
        for i, frames in enumerate(grid):
            S.paste(row(frames, w, h, k, h - 6), (0, i * h))
        if name == 'operator': S = cable(S)
        S.save(os.path.join(out, f'{name}.png')); entry(name, rows, w, h); print(name, S.size, round(k, 2))
    drops = []
    for view, f in BACKDROPS.items():
        Image.open(os.path.join(src, f'{f}.png')).convert('RGB').resize((2688, 1504), Image.LANCZOS).save(os.path.join(out, f'{f}.jpg'), quality=88)
        drops.append(f"{view}: '/world/bridge/{f}.jpg'")
    body = ', '.join(f"{repr(n) if '-' in n else n}: {s}" for n, s in sheets.items())
    return ("// GENERATED by scripts/world/build_cast.py — do not edit by hand.\n// A sheet or backdrop that is null has no art: that deck shows its panels and no figure.\n"
            "export interface DeckSheet {\n  src: string;\n  frameW: number;\n  frameH: number;\n  rows: Record<string, { row: number; frames: number }>;\n}\nexport type CaptainSheet = DeckSheet;\n"
            "export const DECK_ART: { sheets: Record<string, DeckSheet | null>; backdrops: Record<string, string | null> } = {\n"
            f"  sheets: {{ {body} }},\n  backdrops: {{ {', '.join(drops)} }},\n}};\n/** The Projects bridge's own art, by its first names. */\n"
            "export const BRIDGE: { captain: DeckSheet | null; deck: string | null } = { captain: DECK_ART.sheets.captain, deck: DECK_ART.backdrops.projects };\n")


if __name__ == '__main__':
    designs, dash = sys.argv[1], sys.argv[2]; only = sys.argv[3] if len(sys.argv) > 3 else 'all'
    src = os.path.join(designs, 'cast'); pub = os.path.join(dash, 'public', 'world')
    if only in ('all', 'crew'):
        open(os.path.join(dash, 'src/world/crewAtlas.generated.ts'), 'w').write(crew(src, os.path.join(pub, 'crew')))
    if only in ('all', 'deck'):
        open(os.path.join(dash, 'src/world/bridge/bridge.generated.ts'), 'w').write(deck(src, os.path.join(pub, 'bridge')))
