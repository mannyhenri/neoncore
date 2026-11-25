/**
 * CodeAtlas 2, T12 — labels stay off the stars (docs/codeatlas-starmap/plan.md): a placed label never
 * covers an obstacle (a star's drawn disc); a label may have several candidate spots under one key and
 * at most one of them is placed — the first that is clear.
 */
import { describe, it, expect } from 'vitest';
import { placeLabels } from '../labels';

const VP = { width: 800, height: 600 };
const hit = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('labels and obstacles', () => {
  it('never covers an obstacle; falls back to the next spot of the same key; one per key', () => {
    const star = { x: 200, y: 95, w: 30, h: 30 };
    const placed = placeLabels([
      { key: 'a', text: 'a.ts', x: 180, y: 100, w: 60, h: 14, priority: 5 },   // right spot runs into the star
      { key: 'a', text: 'a.ts', x: 100, y: 100, w: 60, h: 14, priority: 5 },   // left spot is clear
      { key: 'b', text: 'b.ts', x: 400, y: 300, w: 40, h: 14, priority: 1 },
      { key: 'b', text: 'b.ts', x: 500, y: 300, w: 40, h: 14, priority: 1 },
    ], VP, [star]);
    expect(placed.map((l) => `${l.text}@${l.x}`).sort()).toEqual(['a.ts@100', 'b.ts@400']);
    for (const l of placed) expect(hit(l, star)).toBe(false);
  });
});
