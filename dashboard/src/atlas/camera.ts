/**
 * The Atlas camera: what world point sits at the canvas centre, and how many CSS pixels a world unit
 * spans. Pure; moving the camera never moves a star.
 */
export interface Camera { x: number; y: number; zoom: number }
export interface Viewport { width: number; height: number }

export const MIN_ZOOM = 0.005;
export const MAX_ZOOM = 600;
/**
 * At and above this zoom (CSS px per world unit) the planets of a visible file are drawn. Above the fit
 * cap (camera.ts FIT_ZOOM_CAP), so fit-to-view never shows planets; low enough that a file's planets
 * still sit on screen around it.
 */
export const PLANET_ZOOM = 14;

/** Fit never zooms in past this, so a tiny map still opens as a map rather than one huge star. */
export const FIT_ZOOM_CAP = 12;

/**
 * How big a star is DRAWN, in CSS px: its world radius × zoom while small, compressed smoothly towards
 * STAR_CAP_PX when zoomed far in (cap · tanh), so a star never floods the screen and a larger file
 * still looks larger. Positions and world radii are untouched; clicks and labels follow this size.
 */
export const STAR_CAP_PX = 40;
export function starDrawnPx(rWorld: number, zoom: number): number {
  return STAR_CAP_PX * Math.tanh((rWorld * zoom) / STAR_CAP_PX);
}

/** A hyperlane between two stars, in world units, from one drawn edge to the other at this zoom. */
export function laneEnds(a: { x: number; y: number; r: number }, b: { x: number; y: number; r: number }, zoom: number, minPx: number): [number, number, number, number] {
  const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / d; const uy = (b.y - a.y) / d;
  const ra = Math.max(starDrawnPx(a.r, zoom), minPx) / zoom; const rb = Math.max(starDrawnPx(b.r, zoom), minPx) / zoom;
  return [a.x + ux * ra, a.y + uy * ra, b.x - ux * rb, b.y - uy * rb];
}

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export function worldToScreen(c: Camera, vp: Viewport, x: number, y: number): { x: number; y: number } {
  return { x: (x - c.x) * c.zoom + vp.width / 2, y: (y - c.y) * c.zoom + vp.height / 2 };
}

export function screenToWorld(c: Camera, vp: Viewport, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - vp.width / 2) / c.zoom + c.x, y: (sy - vp.height / 2) / c.zoom + c.y };
}

/** A camera that shows every circle, with a margin. */
export function fitCamera(circles: { x: number; y: number; r: number }[], vp: Viewport, margin = 0.06): Camera {
  if (!circles.length) return { x: 0, y: 0, zoom: 1 };
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const c of circles) { x0 = Math.min(x0, c.x - c.r); y0 = Math.min(y0, c.y - c.r); x1 = Math.max(x1, c.x + c.r); y1 = Math.max(y1, c.y + c.r); }
  const w = Math.max(x1 - x0, 1e-9); const h = Math.max(y1 - y0, 1e-9);
  const zoom = clampZoom(Math.min(FIT_ZOOM_CAP, (vp.width * (1 - 2 * margin)) / w, (vp.height * (1 - 2 * margin)) / h));
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, zoom };
}

/** Zoom by a factor about a screen point, keeping the world point under it in place. */
export function zoomAt(c: Camera, vp: Viewport, sx: number, sy: number, factor: number): Camera {
  const w = screenToWorld(c, vp, sx, sy);
  const zoom = clampZoom(c.zoom * factor);
  return { x: w.x - (sx - vp.width / 2) / zoom, y: w.y - (sy - vp.height / 2) / zoom, zoom };
}

/** Drag the world by (dx, dy) screen pixels. */
export function panBy(c: Camera, dx: number, dy: number): Camera {
  return { x: c.x - dx / c.zoom, y: c.y - dy / c.zoom, zoom: c.zoom };
}
