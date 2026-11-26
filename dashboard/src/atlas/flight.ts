/**
 * Flying the camera to a search result (docs/codeatlas-starmap/plan.md T10): where it ends, and the
 * eased path there. Pure; the camera moves, stars never do.
 */
import { fitCamera, PLANET_ZOOM, type Camera, type Viewport } from './camera';
import { fileOf, type Scene } from './scene';

/** A chosen file is shown at least this big (its star's radius on screen, CSS px). */
const FILE_RADIUS_PX = 24;
export const FLIGHT_MS = 420;

/** Where the camera should end for an item; null when the map has no such item. */
export function flightTarget(scene: Scene, vp: Viewport, current: Camera, id: string): Camera | null {
  const i = scene.starIndex.get(id);
  if (i !== undefined) {
    const s = scene.stars[i];
    return { x: s.x, y: s.y, zoom: Math.max(current.zoom, FILE_RADIUS_PX / s.r) };
  }
  if (id.includes('#')) {
    const planet = scene.planetsOf(id.slice(0, id.indexOf('#'))).find((p) => p.id === id);
    if (planet) return { x: planet.x, y: planet.y, zoom: Math.max(current.zoom, PLANET_ZOOM * 1.6) };
  }
  const sys = scene.systems.find((s) => s.id === id);
  if (sys) { const c = fitCamera([sys], vp); return { x: sys.x, y: sys.y, zoom: c.zoom }; }
  return null;
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** The camera at t ∈ [0, 1] of a flight: position eased linearly, zoom eased geometrically. */
export function flightAt(from: Camera, to: Camera, t: number): Camera {
  if (t <= 0) return { ...from };
  if (t >= 1) return { ...to };
  const e = ease(t);
  return { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, zoom: from.zoom * (to.zoom / from.zoom) ** e };
}

/**
 * Flying through cited code (docs/codeatlas-meaning/plan.md T11): an Ask answer or a concept names
 * files and symbols; the camera visits their stars in that order. A symbol is visited as its file's
 * star, each star once, and ids the map does not draw as a star (folders, unknown ids) are skipped.
 */
export function flyThroughIds(scene: Scene, ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const file = fileOf(id);
    if (scene.starIndex.has(file) && !out.includes(file)) out.push(file);
  }
  return out;
}

/** Where the camera stops, in order: each stop centred on its star, never zooming out of the start. */
export function flightPlan(scene: Scene, vp: Viewport, current: Camera, ids: string[]): { id: string; camera: Camera }[] {
  const out: { id: string; camera: Camera }[] = [];
  let at = current;
  for (const id of flyThroughIds(scene, ids)) {
    const to = flightTarget(scene, vp, at, id);
    if (!to) continue;
    out.push({ id, camera: to });
    at = to;
  }
  return out;
}

/** How long the camera rests on each stop of a fly-through before going on (ms). */
export const DWELL_MS = 650;
