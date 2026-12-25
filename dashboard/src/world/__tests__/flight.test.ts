/** The shuttle flies along curves: nothing about it jumps, it meets the ground where it is parked, and it goes nose first. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AWAY, FLIGHT_MS, flightAt } from '../flight';
import type { FlightPhase } from '../flight';
import { FLIGHT_SHEETS } from '../shuttle.generated';

const PHASES: FlightPhase[] = ['landing', 'leaving'];
const every = (phase: FlightPhase, ms = 16) => Array.from({ length: Math.floor(FLIGHT_MS[phase] / ms) }, (_, i) => flightAt(phase, i * ms));

describe('the shuttle', () => {
  it.each(PHASES)('%s: place, height, lean, size and dust move a little at a time, sixty times a second', (phase) => {
    const f = every(phase);
    f.slice(1).forEach((b, i) => {
      const a = f[i]; const at = `${phase} at ${(i + 1) * 16} ms`;
      expect(Math.hypot(b.x - a.x, b.y - a.y), at).toBeLessThan(0.012);
      expect(Math.abs(b.up - a.up), at).toBeLessThan(0.002);
      expect(Math.abs(b.tilt - a.tilt), at).toBeLessThan(0.3);
      expect(Math.abs(b.scale - a.scale), at).toBeLessThan(0.002);
      expect(Math.abs((b.dust?.opacity ?? 0) - (a.dust?.opacity ?? 0)), at).toBeLessThan(0.08);
      // And no sudden change of speed: what a jerk is.
      const c = f[i + 2]; if (c) expect(Math.hypot(c.x - 2 * b.x + a.x, c.y - c.up - 2 * (b.y - b.up) + a.y - a.up), at).toBeLessThan(0.0006);
    });
  });
  it.each(PHASES)('%s: a film played through once never skips or runs back', (phase) => {
    const f = every(phase);
    f.slice(1).forEach((b, i) => { const a = f[i]; if (a.clip === b.clip && (b.clip === 'lift' || b.clip === 'turn')) { const d = (b.at - a.at) * (phase === 'landing' ? -1 : 1); expect(d).toBeGreaterThanOrEqual(0); expect(d * FLIGHT_SHEETS[b.clip].frames).toBeLessThanOrEqual(1); } });
  });
  it('it lands on its pad, still and level, and leaves from there', () => {
    for (const p of [flightAt('landing', FLIGHT_MS.landing), flightAt('leaving', 0)]) {
      expect([p.x, p.y, p.scale]).toEqual([0, 0, 1]); expect(p.up).toBeCloseTo(0, 6); expect(Math.abs(p.tilt)).toBeLessThan(0.01); expect(p.clip).toBe('lift'); expect(p.at).toBe(0);
    }
  });
  it('it comes from off the map and goes back there, facing the way it flies', () => {
    expect(flightAt('landing', 0)).toMatchObject({ x: AWAY.x, y: AWAY.y, clip: 'cruise' });
    const gone = flightAt('leaving', FLIGHT_MS.leaving); expect(gone).toMatchObject({ x: AWAY.x, y: AWAY.y, clip: 'away' });
    // It has turned round before it moves off.
    for (const p of every('leaving')) if (p.clip !== 'away') expect(Math.hypot(p.x, p.y)).toBeLessThan(0.03);
  });
  it('every film is there', () => { for (const s of Object.values(FLIGHT_SHEETS)) { expect(existsSync(resolve(process.cwd(), `public${s.src}`)), s.src).toBe(true); expect(s.frames).toBeLessThanOrEqual(s.cols * s.rows); } });
});
