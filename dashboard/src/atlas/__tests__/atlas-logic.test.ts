/**
 * CodeAtlas 2, T6 — the Atlas's pure logic (docs/codeatlas-starmap/plan.md), SET-BASED over every
 * star / planet / label of the maps below:
 *   scene    stars at the payload positions; planets = each file's functions, classes and methods only,
 *            around their star; lanes of a file = its file-level import + call links, both ways, no
 *            self-links; cycle files and the lanes inside the cycle; hidden pairs only
 *   camera   world↔screen round-trips; fit puts every star inside the viewport (and never past the
 *            fit cap); zooming at a point keeps that point under the cursor; panning moves the world
 *   hit      a drawn planet before a star before a system; empty space is nothing
 *   labels   placed labels never overlap and stay inside the viewport; higher priority wins a clash
 *   search   every file whose path, and every symbol whose name, contains the text (any case); nothing else
 */
import { describe, it, expect } from 'vitest';
import type { StarmapPayload } from '@neoncore/client';
import { buildScene, PLANET_KINDS } from '../scene';
import { worldToScreen, screenToWorld, fitCamera, zoomAt, panBy, FIT_ZOOM_CAP, type Camera, type Viewport } from '../camera';
import { pick } from '../hitTest';
import { placeLabels } from '../labels';
import { searchMap } from '../search';

const f = (path: string, x: number, y: number, loc = 10) => ({ path, language: 'ts', loc, complexity: 1, commits: 1, authors: 1, mainAuthor: 'a@t', mainAuthorShare: 1, firstSeen: 1, lastChanged: 2, fanIn: 0, fanOut: 0, x, y, r: 2 + 0.6 * Math.sqrt(loc) });
const PAYLOAD: StarmapPayload = {
  mapId: 'm', builtFrom: { commit: 'c' },
  files: [f('src/a.ts', 0, 0), f('src/b.ts', 10, 0), f('src/c.ts', 0, 10), f('src/hotel.ts', 20, 20, 40), f('lib/x.ts', -30, 0), f('top.ts', 40, -40)],
  systems: [{ path: 'src', parent: null, x: 8, y: 8, r: 25 }, { path: 'lib', parent: null, x: -30, y: 0, r: 6 }],
  symbols: [
    { id: 'src/a.ts#run', file: 'src/a.ts', name: 'run', kind: 'function', line: 1, loc: 3, complexity: 1 },
    { id: 'src/a.ts#Box', file: 'src/a.ts', name: 'Box', kind: 'class', line: 5, loc: 5, complexity: 1 },
    { id: 'src/a.ts#Box.open', file: 'src/a.ts', name: 'open', kind: 'method', line: 6, loc: 2, complexity: 1 },
    { id: 'src/a.ts#LIMIT', file: 'src/a.ts', name: 'LIMIT', kind: 'variable', line: 9, loc: 1, complexity: 1 },
    { id: 'src/b.ts#helper', file: 'src/b.ts', name: 'helper', kind: 'function', line: 1, loc: 2, complexity: 1 },
    { id: 'src/hotel.ts#HotelRoom', file: 'src/hotel.ts', name: 'HotelRoom', kind: 'class', line: 1, loc: 3, complexity: 1 },
    { id: 'src/c.ts#reshoot', file: 'src/c.ts', name: 'reshoot', kind: 'function', line: 1, loc: 3, complexity: 1 },
  ],
  edges: [
    { from: 'src/a.ts', to: 'src/b.ts', kind: 'import', certainty: 'resolved' },
    { from: 'src/a.ts#run', to: 'src/b.ts#helper', kind: 'call', certainty: 'resolved' },
    { from: 'src/b.ts', to: 'src/a.ts', kind: 'import', certainty: 'resolved' },
    { from: 'src/c.ts', to: 'src/a.ts', kind: 'import', certainty: 'resolved' },
    { from: 'src/a.ts#Box.open', to: 'src/a.ts#run', kind: 'call', certainty: 'resolved' },
    { from: 'src/hotel.ts#HotelRoom', to: 'lib/x.ts', kind: 'reference', certainty: 'resolved' },
    { from: 'lib/x.ts', to: 'src/a.ts', kind: 'inheritance', certainty: 'resolved' },
  ],
  unresolvedEdges: 2, cycles: [['src/a.ts', 'src/b.ts']], hotspots: [], coupling: [{ a: 'src/c.ts', b: 'lib/x.ts', together: 5, support: 1, hidden: true }],
};
const VP: Viewport = { width: 1000, height: 800 };
const key = (l: { from: string; to: string }) => `${l.from} -> ${l.to}`;

describe('scene', () => {
  const s = buildScene(PAYLOAD);
  it('stars sit at the payload positions; every file has one', () => {
    expect(s.stars.map((x) => x.id).sort()).toEqual(PAYLOAD.files.map((x) => x.path).sort());
    for (const p of PAYLOAD.files) { const st = s.stars[s.starIndex.get(p.path)!]; expect([st.x, st.y, st.r]).toEqual([p.x, p.y, p.r]); }
  });
  it('planets: functions, classes and methods of the file only, around its star, distinct places', () => {
    expect([...PLANET_KINDS].sort()).toEqual(['class', 'function', 'method']);
    const a = s.planetsOf('src/a.ts');
    expect(a.map((p) => p.id).sort()).toEqual(['src/a.ts#Box', 'src/a.ts#Box.open', 'src/a.ts#run']);
    const star = s.stars[s.starIndex.get('src/a.ts')!];
    for (const p of a) expect(Math.hypot(p.x - star.x, p.y - star.y)).toBeGreaterThan(star.r);
    expect(new Set(a.map((p) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`)).size).toBe(a.length);
    expect(s.planetsOf('top.ts')).toEqual([]);
  });
  it('lanes of a file: its import and call links, file level, both ways, no self-links', () => {
    expect(s.lanesOf('src/a.ts').map(key).sort()).toEqual(['src/a.ts -> src/b.ts', 'src/b.ts -> src/a.ts', 'src/c.ts -> src/a.ts']);
    expect([...s.dependsOn('src/a.ts')]).toEqual(['src/b.ts']);
    expect([...s.usedBy('src/a.ts')].sort()).toEqual(['src/b.ts', 'src/c.ts']);
    expect(s.lanesOf('lib/x.ts')).toEqual([]); // inheritance and reference are not hyperlanes
  });
  it('cycles: the files and the lanes inside the cycle; hidden pairs', () => {
    expect([...s.cycleFiles].sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(s.cycleLanes.map(key).sort()).toEqual(['src/a.ts -> src/b.ts', 'src/b.ts -> src/a.ts']);
    expect(s.hiddenPairs).toEqual([{ a: 'src/c.ts', b: 'lib/x.ts' }]);
  });
});

describe('camera', () => {
  const cam: Camera = { x: 3, y: -4, zoom: 2.5 };
  it('world↔screen round-trips', () => {
    for (const [x, y] of [[0, 0], [10, -7], [-123.5, 99]]) {
      const sc = worldToScreen(cam, VP, x, y); const w = screenToWorld(cam, VP, sc.x, sc.y);
      expect(w.x).toBeCloseTo(x, 9); expect(w.y).toBeCloseTo(y, 9);
    }
    expect(worldToScreen(cam, VP, cam.x, cam.y)).toEqual({ x: 500, y: 400 });
  });
  it('fit puts every star inside the viewport, never past the cap', () => {
    const s = buildScene(PAYLOAD);
    const c = fitCamera(s.stars, VP);
    for (const st of s.stars) {
      const p = worldToScreen(c, VP, st.x, st.y); const rr = st.r * c.zoom;
      expect(p.x - rr).toBeGreaterThanOrEqual(0); expect(p.x + rr).toBeLessThanOrEqual(VP.width);
      expect(p.y - rr).toBeGreaterThanOrEqual(0); expect(p.y + rr).toBeLessThanOrEqual(VP.height);
    }
    expect(fitCamera([{ x: 0, y: 0, r: 0.01 }], VP).zoom).toBe(FIT_ZOOM_CAP);
  });
  it('zooming at a point keeps it under the cursor; panning moves the world with the pointer', () => {
    const before = screenToWorld(cam, VP, 700, 250);
    const z = zoomAt(cam, VP, 700, 250, 1.7);
    expect(z.zoom).toBeCloseTo(cam.zoom * 1.7, 9);
    const after = screenToWorld(z, VP, 700, 250);
    expect(after.x).toBeCloseTo(before.x, 9); expect(after.y).toBeCloseTo(before.y, 9);
    const p = panBy(cam, 50, -20);
    const a0 = worldToScreen(cam, VP, 1, 1); const a1 = worldToScreen(p, VP, 1, 1);
    expect([a1.x - a0.x, a1.y - a0.y]).toEqual([50, -20]);
  });
});

describe('hit-test', () => {
  const s = buildScene(PAYLOAD);
  const cam: Camera = { x: 0, y: 0, zoom: 20 };
  const at = (x: number, y: number) => worldToScreen(cam, VP, x, y);
  it('a drawn planet first, then a star, then a system; empty space is nothing', () => {
    const planet = s.planetsOf('src/a.ts')[0];
    const pp = at(planet.x, planet.y);
    expect(pick(s, cam, VP, pp.x, pp.y, new Set(['src/a.ts']))).toEqual({ kind: 'planet', id: planet.id });
    expect(pick(s, cam, VP, pp.x, pp.y, new Set())?.kind).not.toBe('planet'); // planets not drawn → not hit
    const st = at(0, 0);
    expect(pick(s, cam, VP, st.x, st.y, new Set(['src/a.ts']))).toEqual({ kind: 'star', id: 'src/a.ts' });
    const empty = at(8, 20); // inside src, away from every star
    expect(pick(s, cam, VP, empty.x, empty.y, new Set())).toEqual({ kind: 'system', id: 'src' });
    const far = at(200, 200);
    expect(pick(s, cam, VP, far.x, far.y, new Set())).toBeNull();
  });
  it('every star is hit at its own centre', () => {
    const fitCam = fitCamera(s.stars, VP);
    for (const st of s.stars) { const p = worldToScreen(fitCam, VP, st.x, st.y); expect(pick(s, fitCam, VP, p.x, p.y, new Set())).toEqual({ kind: 'star', id: st.id }); }
  });
});

describe('labels', () => {
  it('never overlap, stay inside the viewport, higher priority wins', () => {
    const cands = [
      { text: 'low', x: 100, y: 100, w: 80, h: 14, priority: 1 },
      { text: 'high', x: 120, y: 105, w: 80, h: 14, priority: 9 },
      { text: 'apart', x: 400, y: 400, w: 50, h: 14, priority: 0 },
      { text: 'off', x: 990, y: 10, w: 50, h: 14, priority: 99 },
      { text: '', x: 600, y: 600, w: 0, h: 14, priority: 5 },
    ];
    const placed = placeLabels(cands, VP);
    expect(placed.map((l) => l.text).sort()).toEqual(['apart', 'high']);
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i]; const b = placed[j];
      expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
    }
  });
});

describe('search', () => {
  it('every file whose path and every symbol whose name contains the text, any case; nothing else', () => {
    expect(searchMap(PAYLOAD, 'HOT').map((r) => r.id).sort()).toEqual(['src/hotel.ts', 'src/hotel.ts#HotelRoom']);
    expect(searchMap(PAYLOAD, 'shoot').map((r) => r.id)).toEqual(['src/c.ts#reshoot']);
    expect(searchMap(PAYLOAD, 'src/').filter((r) => r.kind === 'file').length).toBe(4);
    expect(searchMap(PAYLOAD, '   ')).toEqual([]);
    expect(searchMap(PAYLOAD, 'zzz')).toEqual([]);
  });
});
