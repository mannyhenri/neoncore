#!/usr/bin/env python3
"""Everything that stands on the maps, and the pictures of the Roadmap, QA and Triage screens.

    python3 scripts/world/build_props.py designs dashboard      (needs Pillow, numpy, scipy)
    python3 scripts/world/build_ambient.py designs dashboard    (after it: the moving props)

Reads the drawn sheets in designs/kit and designs/screens (even grids, transparent) and writes
    public/world/kit/*.png + src/world/kit.generated.ts
    public/world/signpost/*.png + src/world/signpost.generated.ts
    public/world/roadmap/*, public/qa/*, public/triage/* + src/world/roadmap/roadmapArt.generated.ts
Frames of one animation share one box, so nothing jumps from frame to frame.
"""
import os, sys
import numpy as np
from scipy import ndimage as nd
from PIL import Image

# sheet: (columns, rows, names in reading order; None = not used). A name ending in -N is a frame of that set.
KIT = {
    'buildings': (4, 3, ['greenhouse', 'habitat', 'generator', 'workshop', 'module', 'planter', 'tripod', 'hut', 'water-station', 'tunnel', 'dish', 'rover']),
    'crates': (4, 3, ['crate-1', 'crate-2', 'crate-3', 'crate-pile', 'crate-open', 'crate-glow', 'cart-1', 'cart-3', 'toolbox', 'bench', 'holo-table', 'dispenser']),
    'posts': (4, 3, ['lamp', 'beacon', 'heater', 'fog-pylon', 'banner', 'crew-banners', 'plant', 'sign', 'statue', 'fountain', 'light-arch', 'signal-tower']),
    'markers': (4, 3, ['marker-green', 'marker-yellow', 'marker-red', 'signpost', 'cell-full', 'cell-half', 'cell-low', None, 'pennant-0', 'pennant-1', 'pennant-2', 'pennant-3']),
    'shuttle': (4, 2, ['shuttle-0', 'shuttle-1', 'shuttle-2', 'shuttle-3', 'dust-0', 'dust-1', 'dust-2', 'dust-3']),
    'gauges': (4, 2, [f'gauge-{i}' for i in range(8)]),
    'gates': (4, 2, ['gate-0', 'gate-1', 'gate-2', 'gate-3', 'airlock-0', 'airlock-1', 'airlock-2', 'airlock-3']),
    'awards': (4, 2, ['medal', 'trophy', 'insignia', 'garden', 'burst-0', 'burst-1', 'burst-2', 'burst-3']),
    'misc': (4, 2, ['pad', 'bench-back', None, None, 'flame-0', 'flame-1', 'flame-2', 'flame-3']),
}
SETS = ('shuttle', 'dust', 'gauge', 'gate', 'airlock', 'burst', 'flame', 'pennant', 'marker', 'cell')
SAME_AS = {'gate': 'gate-0', 'shuttle': 'shuttle-0'}
LONG_SIDE = 340
QA = ['empty-findings', 'empty-journeys', 'empty-repairs', 'empty-tests', 'module-explorer', 'module-recorder', 'module-runner', '@triage/empty-board']
TRIAGE = ['paused', 'stage-code-check', 'stage-fix', 'stage-follow-up', 'stage-intake', 'stage-pr', 'stage-reproduce', 'stage-triage']
ICONS = ['antenna', 'compass', 'flask', 'gear', 'planet', 'rocket', 'satellite', 'shield']
WAYPOINTS = ['planned', 'under-way', 'delivered', 'late']
HEROES = {'qa-hero': ('qa', 130), 'triage-hero': ('triage', 215)}          # the band of the wide picture that is used


def banners(src, dash):
    """The rooms at the head of the Guide, Settings and New Repo (components/RoomBanner.tsx)."""
    out = os.path.join(dash, 'public/world/rooms'); os.makedirs(out, exist_ok=True)
    for n in ('guide', 'settings', 'newrepo'):
        im = Image.open(os.path.join(src, f'{n}.png')).convert('RGB'); im.resize((1920, round(1920 * im.height / im.width)), Image.LANCZOS).save(os.path.join(out, f'{n}.jpg'), quality=86)


def clean(im):
    a = np.asarray(im.convert('RGBA')).copy(); a[a[..., 3] < 22] = 0; return Image.fromarray(a, 'RGBA')


def lift(im, gamma=.8, colour=1.22):
    """Brighter and a little more colourful: a prop is a few dozen pixels on a dark map and still has to say something."""
    a = np.asarray(im).astype(np.float32).copy(); c = (a[..., :3] / 255) ** gamma; g = c.mean(2, keepdims=True)
    a[..., :3] = np.clip((g + (c - g) * colour) * 255, 0, 255); return Image.fromarray(a.astype(np.uint8), 'RGBA')


def cells(im, cols, rows):
    W, H = im.size
    return [own(im.crop((round(c * W / cols), round(r * H / rows), round((c + 1) * W / cols), round((r + 1) * H / rows)))) for r in range(rows) for c in range(cols)]


def own(im):
    """The cell without its neighbours: pieces that touch the cell's edge and are small are the next picture's."""
    a = np.asarray(im).copy(); lab, n = nd.label(a[..., 3] > 0, np.ones((3, 3))); size = nd.sum(a[..., 3] > 0, lab, range(n + 1)); size[0] = 0
    edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    for i in edge:
        if size[i] < .12 * size.max(): a[lab == i] = 0
    return Image.fromarray(a, 'RGBA')


def bounds(im):
    """The object's box: ignores a stray speck, and a neighbour's edge that touches the cell's border."""
    a = np.asarray(im)[..., 3] > 60; ys = np.where(a.sum(1) > 2)[0]; xs = np.where(a.sum(0) > 2)[0]
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def fit(im, side):
    k = min(1, side / max(im.size)); return im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)


def kit(src, dash):
    out = os.path.join(dash, 'public/world/kit'); art = {}
    for sheet, (c, r, names) in KIT.items():
        for name, cell in zip(names, cells(lift(clean(Image.open(os.path.join(src, f'{sheet}.png')))), c, r)):
            if name: art[name] = cell
    signpost(art['signpost'], dash)
    for s in SETS:
        group = [n for n in art if n.rsplit('-', 1)[0] == s]; bs = [bounds(art[n]) for n in group]
        u = (min(b[0] for b in bs), min(b[1] for b in bs), max(b[2] for b in bs), max(b[3] for b in bs))
        for n in group: art[n] = fit(art[n].crop(u), LONG_SIDE)
    for n in list(art):
        if n.rsplit('-', 1)[0] not in SETS: art[n] = fit(art[n].crop(bounds(art[n])), LONG_SIDE)
    for n, m in SAME_AS.items(): art[n] = art[m]
    lines = []
    for n, im in art.items():
        im.save(os.path.join(out, f'{n}.png')); lines.append(f"  '{n}': {{ src: '/world/kit/{n}.png', w: {im.width}, h: {im.height} }},")
    open(os.path.join(dash, 'src/world/kit.generated.ts'), 'w').write("// GENERATED by scripts/world/build_props.py — do not edit by hand.\n// Every scenery sprite in public/world/kit/, with its size in pixels.\nexport const KIT = {\n" + '\n'.join(lines) + '\n} as const;\n')
    print(len(art), 'props')


def signpost(cell, dash):
    """The project's sign, in pieces (read off its cell, 584 x 581): the mast, and a board whose middle
    stretches to the name. The board is drawn taller than a name needs: its middle rows are taken out."""
    out = os.path.join(dash, 'public/world/signpost')
    a = np.asarray(cell).copy(); a[150:384, 179:] = 0; post = Image.fromarray(a, 'RGBA').crop((35, 18, 236, 522))
    board = Image.new('RGBA', (584, 130)); board.paste(cell.crop((0, 152, 584, 222)), (0, 0)); board.paste(cell.crop((0, 304, 584, 364)), (0, 70))
    pieces = {'post': post, 'left': board.crop((163, 0, 215, 130)), 'mid': board.crop((330, 0, 410, 130)), 'right': board.crop((500, 0, 541, 130))}
    k = .6; row = []
    for n, im in pieces.items():
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS); im.save(os.path.join(out, f'{n}.png')); row.append(f"{n}: {{ src: '/world/signpost/{n}.png', w: {im.width}, h: {im.height} }}")
    p = os.path.join(dash, 'src/world/signpost.generated.ts'); s = open(p).read(); head = s[:s.index('export const SIGNPOST')].replace('build_signpost.py', 'build_props.py')
    open(p, 'w').write(head + "export const SIGNPOST: Record<string, SignpostArt> = {\n  scifi: { " + ', '.join(row) + f", boardY: {round(134 * k)}, boardH: {round(130 * k)}, mode: 'hang', attach: {round(128 * k)}, ink: '#FFD79A' }},\n}};\n")


def square(im, side, margin=0):
    im = im.crop(bounds(im)); k = (side - 2 * margin) / max(im.size); im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    S = Image.new('RGBA', (side, side)); S.paste(im, ((side - im.width) // 2, (side - im.height) // 2)); return S


def screens(src, cast, dash):
    pub = os.path.join(dash, 'public')
    for sheet, names in (('qa', QA), ('triage', TRIAGE)):
        for n, c in zip(names, cells(clean(Image.open(os.path.join(src, f'{sheet}.png'))), 4, 2)):
            square(c, 512, 14).save(os.path.join(pub, n[1:] + '.png' if n[0] == '@' else f'{sheet}/{n}.png'))
    for f, (where, top) in HEROES.items():
        im = Image.open(os.path.join(src, f'{f}.png')).convert('RGB'); im.crop((0, top, im.width, top + im.width // 4)).resize((1600, 400), Image.LANCZOS).save(os.path.join(pub, where, 'hero.png'))
    Image.open(os.path.join(src, 'icon.png')).convert('RGB').resize((128, 128), Image.LANCZOS).save(os.path.join(pub, 'icon.png'))   # the browser tab
    rm = os.path.join(pub, 'world/roadmap'); cs = cells(clean(Image.open(os.path.join(src, 'roadmap.png'))), 4, 3)
    for n, c in zip(ICONS, cs): square(c, 96).save(os.path.join(rm, f'icon-{n}.png'))
    for n, c in zip(WAYPOINTS, cs[8:]): square(c, 96).save(os.path.join(rm, f'waypoint-{n}.png'))
    fs = cells(clean(Image.open(os.path.join(src, 'ship.png'))), 4, 2); strips = {}
    for name, frames, w, h in (('today', fs[:4], 300, 96), ('destination', fs[4:], 256, 256)):
        bs = [bounds(f) for f in frames]; S = Image.new('RGBA', (w * 4, h))
        for i, (f, b) in enumerate(zip(frames, bs)):
            if name == 'today':                                               # the hull stays still: lined up on its bow, only the exhaust moves
                W = max(q[2] - q[0] for q in bs); k = (w - 4) / W; b = (b[2] - W, b[1], b[2], b[3])
            else: k = w / (b[2] - b[0])
            g = f.crop(b).resize((round((b[2] - b[0]) * k), round((b[3] - b[1]) * k)), Image.LANCZOS); S.paste(g, (i * w + (w - g.width) // 2, (h - g.height) // 2))
        S.save(os.path.join(rm, f'{name}.png')); strips[name] = f"{{ src: '/world/roadmap/{name}.png', frameW: {w}, frameH: {h}, frames: 4 }}"
    Image.open(os.path.join(cast, 'deck-roadmap.png')).convert('RGB').resize((2688, 1504), Image.LANCZOS).save(os.path.join(rm, 'deck.jpg'), quality=88)
    im = Image.open(os.path.join(src, 'route.png')).convert('RGB'); im.crop((0, round(im.height * .28), im.width, im.height)).resize((2400, round(2400 / im.width * im.height * .72)), Image.LANCZOS).save(os.path.join(rm, 'route.jpg'), quality=88)   # the land under the route
    banners(src, dash)
    p = os.path.join(dash, 'src/world/roadmap/roadmapArt.generated.ts'); s = open(p).read(); import re
    s = s.replace('build_roadmap_art.py', 'build_props.py')
    for n, v in strips.items(): s = re.sub(rf"{n}: \{{ src:.*?\}}", f"{n}: {v}", s, count=1)
    open(p, 'w').write(s); print('screens ok')


if __name__ == '__main__':
    designs, dash = sys.argv[1], sys.argv[2]
    kit(os.path.join(designs, 'kit'), dash); screens(os.path.join(designs, 'screens'), os.path.join(designs, 'cast'), dash)
