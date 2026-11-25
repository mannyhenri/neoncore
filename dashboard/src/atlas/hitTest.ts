/**
 * What a click lands on: a drawn planet first, then a star, then the smallest system around the
 * point. Stars are looked up in a uniform grid built once per scene, so a click is a few lookups
 * even with 5,000 stars.
 */
import { screenToWorld, starDrawnPx, type Camera, type Viewport } from './camera';
import type { Scene } from './scene';

export type Hit = { kind: 'planet' | 'star' | 'system'; id: string } | null;

/** How far (CSS px) outside a small star or planet a click still counts. */
const SLOP_PX = 4;

interface Grid { cell: number; cells: Map<string, number[]> }
const grids = new WeakMap<Scene, Grid>();

function gridOf(scene: Scene): Grid {
  let g = grids.get(scene);
  if (g) return g;
  const cell = Math.max(scene.maxStarR * 2, 1);
  const cells = new Map<string, number[]>();
  scene.stars.forEach((s, i) => {
    const k = `${Math.floor(s.x / cell)},${Math.floor(s.y / cell)}`;
    let list = cells.get(k);
    if (!list) cells.set(k, (list = []));
    list.push(i);
  });
  grids.set(scene, (g = { cell, cells }));
  return g;
}

export function pick(scene: Scene, cam: Camera, vp: Viewport, sx: number, sy: number, drawnPlanetFiles: ReadonlySet<string>): Hit {
  const w = screenToWorld(cam, vp, sx, sy);
  const slop = SLOP_PX / cam.zoom;

  let best: Hit = null; let bestGap = Infinity;
  for (const file of drawnPlanetFiles) {
    for (const p of scene.planetsOf(file)) {
      const gap = Math.hypot(p.x - w.x, p.y - w.y) - p.r;
      if (gap <= slop && gap < bestGap) { best = { kind: 'planet', id: p.id }; bestGap = gap; }
    }
  }
  if (best) return best;

  const g = gridOf(scene);
  const reach = Math.ceil((scene.maxStarR + slop) / g.cell);
  const cx = Math.floor(w.x / g.cell); const cy = Math.floor(w.y / g.cell);
  for (let i = cx - reach; i <= cx + reach; i++) {
    for (let j = cy - reach; j <= cy + reach; j++) {
      for (const idx of g.cells.get(`${i},${j}`) ?? []) {
        const s = scene.stars[idx];
        const gap = Math.hypot(s.x - w.x, s.y - w.y) - starDrawnPx(s.r, cam.zoom) / cam.zoom;
        if (gap <= slop && gap < bestGap) { best = { kind: 'star', id: s.id }; bestGap = gap; }
      }
    }
  }
  if (best) return best;

  let sys: Hit = null; let smallest = Infinity;
  for (const s of scene.systems) {
    if (Math.hypot(s.x - w.x, s.y - w.y) <= s.r && s.r < smallest) { sys = { kind: 'system', id: s.id }; smallest = s.r; }
  }
  return sys;
}
