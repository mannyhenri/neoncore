/**
 * Label placement for the overlay canvas: greedy by priority, a label is kept only if it lies inside
 * the viewport and overlaps no label already kept. Pure; the caller measures text.
 */
import type { Viewport } from './camera';

/**
 * A candidate label: its box in CSS px (top-left x, y), relative to the canvas. Candidates sharing a
 * `key` are alternative spots for one label: the first clear one is placed, the rest are dropped.
 */
export interface LabelBox { text: string; x: number; y: number; w: number; h: number; priority: number; key?: string }
export interface Box { x: number; y: number; w: number; h: number }

/** Keep labels inside the viewport, off each other and off the obstacles (drawn stars). */
export function placeLabels(candidates: LabelBox[], vp: Viewport, obstacles: Box[] = []): LabelBox[] {
  const order = [...candidates].sort((a, b) => b.priority - a.priority || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  const kept: LabelBox[] = [];
  const done = new Set<string>();
  const over = (c: Box, k: Box) => c.x < k.x + k.w && k.x < c.x + c.w && c.y < k.y + k.h && k.y < c.y + c.h;
  for (const c of order) {
    if (c.key && done.has(c.key)) continue;
    if (!c.text.trim() || c.w <= 0) continue;
    if (c.x < 0 || c.y < 0 || c.x + c.w > vp.width || c.y + c.h > vp.height) continue;
    if (kept.some((k) => over(c, k)) || obstacles.some((o) => over(c, o))) continue;
    kept.push(c);
    if (c.key) done.add(c.key);
  }
  return kept;
}
