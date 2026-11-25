/**
 * A hyperlane starts and ends at the edge of the star as DRAWN (todos/codeatlas-starmap/p2.md): stars
 * are drawn capped (starDrawnPx), so trimming by the world radius left lanes floating far outside
 * the stars at file zoom.
 */
import { describe, it, expect } from 'vitest';
import { laneEnds, starDrawnPx } from '../camera';

const a = { x: 0, y: 0, r: 10 }; const b = { x: 1000, y: 0, r: 4 };

describe('laneEnds', () => {
  it('touches each star at its drawn edge, at every zoom', () => {
    for (const zoom of [0.05, 0.5, 2, 14, 40]) {
      const [x1, y1, x2, y2] = laneEnds(a, b, zoom, 1.4);
      const drawnA = Math.max(starDrawnPx(a.r, zoom), 1.4) / zoom;
      const drawnB = Math.max(starDrawnPx(b.r, zoom), 1.4) / zoom;
      expect(x1).toBeCloseTo(drawnA, 6); expect(y1).toBeCloseTo(0, 6);
      expect(x2).toBeCloseTo(1000 - drawnB, 6); expect(y2).toBeCloseTo(0, 6);
    }
  });

  it('at file zoom the lane meets the 40 px star, not 140 px out', () => {
    const [x1] = laneEnds(a, b, 14, 1.4);
    expect(x1 * 14).toBeLessThanOrEqual(40);
  });
});
