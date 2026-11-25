/**
 * CodeAtlas 2, T12 — how big a star is DRAWN (docs/codeatlas-starmap/plan.md). Zoomed far in, a star
 * drawn at its full world size covers the screen in a flat disc; past a few dozen pixels its drawn
 * radius is compressed instead (cap · tanh), which keeps larger files larger. Positions and world
 * radii never change; clicks follow what is drawn.
 *   size     ≈ the world size while small; never above the cap; strictly growing with the world size
 *   click    zoomed in, a click inside the world radius but outside the drawn disc does not hit the star
 */
import { describe, it, expect } from 'vitest';
import type { StarmapPayload } from '@neoncore/client';
import { starDrawnPx, STAR_CAP_PX, worldToScreen, type Camera } from '../camera';
import { buildScene } from '../scene';
import { pick } from '../hitTest';

describe('drawn star size', () => {
  it('≈ world size while small, capped, strictly growing', () => {
    expect(starDrawnPx(2, 2)).toBeCloseTo(4, 1);
    let last = 0;
    for (const px of [1, 5, 10, 20, 40, 80, 160, 320]) {
      const d = starDrawnPx(px, 1);
      expect(d).toBeLessThanOrEqual(STAR_CAP_PX);
      expect(d).toBeGreaterThan(last);
      last = d;
    }
  });

  it('a click inside the world radius but outside the drawn disc misses the star', () => {
    const p: StarmapPayload = { mapId: 'm', builtFrom: { commit: null }, files: [{ path: 'a.ts', language: 'ts', loc: 100, complexity: 1, commits: 1, authors: 1, mainAuthor: null, mainAuthorShare: 0, firstSeen: null, lastChanged: null, fanIn: 0, fanOut: 0, x: 0, y: 0, r: 8 }], systems: [], symbols: [], edges: [], unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [] };
    const scene = buildScene(p); const vp = { width: 1000, height: 800 };
    const cam: Camera = { x: 0, y: 0, zoom: 30 };                   // world radius 8 → 240 px; drawn ≤ cap
    const drawn = starDrawnPx(8, 30);
    const inside = worldToScreen(cam, vp, (drawn - 2) / 30, 0);
    const outside = worldToScreen(cam, vp, (drawn + 40) / 30, 0);   // still well inside the world radius
    expect(pick(scene, cam, vp, inside.x, inside.y, new Set())).toEqual({ kind: 'star', id: 'a.ts' });
    expect(pick(scene, cam, vp, outside.x, outside.y, new Set())).toBeNull();
  });
});
