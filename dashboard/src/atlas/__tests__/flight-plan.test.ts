/**
 * Flying through cited code (docs/codeatlas-meaning/plan.md T11): an Ask answer or a concept names
 * files and symbols; the camera visits their STARS in that order. Over a set of id lists:
 *   files in order · a symbol becomes its file's star · repeats are visited once · unknown ids and
 *   folders are skipped · each stop is centred on its star · the zoom never drops below where the
 *   camera started (a flight never zooms out of a close look) · nothing to visit → no stops
 */
import { describe, it, expect } from 'vitest';
import type { StarmapPayload } from '@neoncore/client';
import { buildScene } from '../scene';
import { flightPlan, flyThroughIds } from '../flight';
import type { Camera } from '../camera';

const f = (path: string, x: number, y: number) => ({ path, language: 'ts', loc: 16, complexity: 1, commits: 1, authors: 1, mainAuthor: 'a@t', mainAuthorShare: 1, firstSeen: 1, lastChanged: 2, fanIn: 0, fanOut: 0, x, y, r: 4 });
const P: StarmapPayload = {
  mapId: 'm', builtFrom: { commit: 'c' },
  files: [f('src/a.ts', 0, 0), f('lib/b.ts', 300, 100), f('src/deep/d.ts', 40, -60)],
  systems: [{ path: 'src', parent: null, x: 15, y: 5, r: 90 }, { path: 'lib', parent: null, x: 300, y: 100, r: 20 }],
  symbols: [{ id: 'src/a.ts#foo', file: 'src/a.ts', name: 'foo', kind: 'function', line: 1, loc: 2, complexity: 1 }],
  edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
};
const scene = buildScene(P);
const VP = { width: 1000, height: 700 };
const start: Camera = { x: 40, y: -60, zoom: 9 };

describe('flying through cited code', () => {
  const CASES: [string, string[], string[]][] = [
    ['files in order', ['src/a.ts', 'lib/b.ts'], ['src/a.ts', 'lib/b.ts']],
    ['the other order', ['lib/b.ts', 'src/a.ts'], ['lib/b.ts', 'src/a.ts']],
    ['a symbol is its file', ['src/a.ts#foo', 'lib/b.ts'], ['src/a.ts', 'lib/b.ts']],
    ['repeats once', ['src/a.ts', 'src/a.ts#foo', 'lib/b.ts', 'src/a.ts'], ['src/a.ts', 'lib/b.ts']],
    ['unknown and folders skipped', ['src/ghost.ts', 'src', 'lib/b.ts', '.'], ['lib/b.ts']],
    ['nothing', [], []],
  ];
  for (const [name, ids, want] of CASES) {
    it(name, () => {
      expect(flyThroughIds(scene, ids)).toEqual(want);
      const plan = flightPlan(scene, VP, start, ids);
      expect(plan.map((s) => s.id)).toEqual(want);
      for (const s of plan) {
        const star = scene.stars[scene.starIndex.get(s.id)!];
        expect(s.camera.x).toBeCloseTo(star.x, 6);
        expect(s.camera.y).toBeCloseTo(star.y, 6);
        expect(s.camera.zoom).toBeGreaterThanOrEqual(start.zoom);
      }
    });
  }
});
