/**
 * CodeAtlas 2, T10 — where "choose a search result" flies the camera (docs/codeatlas-starmap/plan.md):
 *   symbol   centred on its planet, zoomed in far enough that planets are drawn
 *   file     centred on its star, zoomed in at least until the star is named (never zoomed out)
 *   system   the whole system in view, centred on it
 *   unknown  null (the camera stays)
 *   ease     the flight starts where the camera is, ends exactly on the target, and moves monotonically
 */
import { describe, it, expect } from 'vitest';
import type { StarmapPayload } from '@neoncore/client';
import { buildScene } from '../scene';
import { flightTarget, flightAt } from '../flight';
import { PLANET_ZOOM } from '../renderer';
import { worldToScreen, type Camera } from '../camera';

const f = (path: string, x: number, y: number) => ({ path, language: 'ts', loc: 16, complexity: 1, commits: 1, authors: 1, mainAuthor: 'a@t', mainAuthorShare: 1, firstSeen: 1, lastChanged: 2, fanIn: 0, fanOut: 0, x, y, r: 4.4 });
const P: StarmapPayload = {
  mapId: 'm', builtFrom: { commit: 'c' },
  files: [f('src/a.ts', 0, 0), f('src/b.ts', 30, 10)],
  systems: [{ path: 'src', parent: null, x: 15, y: 5, r: 40 }],
  symbols: [{ id: 'src/b.ts#go', file: 'src/b.ts', name: 'go', kind: 'function', line: 1, loc: 2, complexity: 1 }],
  edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
};
const scene = buildScene(P);
const VP = { width: 1000, height: 700 };
const far: Camera = { x: -500, y: 300, zoom: 0.5 };

describe('flight', () => {
  it('a symbol: centred on its planet with planets drawn', () => {
    const t = flightTarget(scene, VP, far, 'src/b.ts#go')!;
    const planet = scene.planetsOf('src/b.ts')[0];
    expect([t.x, t.y]).toEqual([planet.x, planet.y]);
    expect(t.zoom).toBeGreaterThanOrEqual(PLANET_ZOOM);
  });
  it('a file: centred on its star, zoomed in, never out', () => {
    const t = flightTarget(scene, VP, far, 'src/a.ts')!;
    expect([t.x, t.y]).toEqual([0, 0]);
    expect(t.zoom).toBeGreaterThan(far.zoom);
    const closer = flightTarget(scene, VP, { x: 0, y: 0, zoom: 100 }, 'src/a.ts')!;
    expect(closer.zoom).toBe(100);
  });
  it('a system: all of it in view, centred', () => {
    const t = flightTarget(scene, VP, far, 'src')!;
    expect([t.x, t.y]).toEqual([15, 5]);
    const top = worldToScreen(t, VP, 15, 5 - 40); const bottom = worldToScreen(t, VP, 15, 5 + 40);
    expect(top.y).toBeGreaterThanOrEqual(0); expect(bottom.y).toBeLessThanOrEqual(VP.height);
  });
  it('unknown → null', () => { expect(flightTarget(scene, VP, far, 'nope')).toBeNull(); });
  it('the flight starts at the camera, ends on the target, and moves one way', () => {
    const to = flightTarget(scene, VP, far, 'src/b.ts#go')!;
    expect(flightAt(far, to, 0)).toEqual(far);
    expect(flightAt(far, to, 1)).toEqual(to);
    let last = flightAt(far, to, 0);
    for (let i = 1; i <= 20; i++) {
      const c = flightAt(far, to, i / 20);
      expect(c.zoom).toBeGreaterThanOrEqual(last.zoom - 1e-9);
      expect(Math.hypot(to.x - c.x, to.y - c.y)).toBeLessThanOrEqual(Math.hypot(to.x - last.x, to.y - last.y) + 1e-9);
      last = c;
    }
  });
});
