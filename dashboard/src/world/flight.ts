/**
 * HOW THE SHUTTLE FLIES. One function of time: where it is, which filmed frame it shows, how it leans, where
 * its shadow and its dust are. Nothing jumps from pose to pose: every line below is a curve.
 *
 * LANDING   it comes in nose first from the upper right, slows down over the pad, puts its legs down, sinks and
 *           settles; the dust blows out as it nears the ground and the engines go dark.
 * TAKE-OFF  engines on, it lifts off the ground, folds its legs, turns round on the spot and flies off the way
 *           it came, nose first again.
 *
 * Distances are fractions of the plate: x of its width, y and `up` (height above the ground) of its height.
 */
import type { FLIGHT_SHEETS } from './shuttle.generated';

export type ClipName = keyof typeof FLIGHT_SHEETS;
export type FlightPhase = 'landing' | 'leaving';
export interface Pose {
  clip: Exclude<ClipName, 'dust'>;
  /** How far through the clip, 0..1. */
  at: number;
  x: number; y: number; up: number;
  /** Degrees; positive drops the nose. */
  tilt: number;
  scale: number;
  /** The dust ring: how far through, and how strong. Null when there is none. */
  dust: { at: number; opacity: number } | null;
  /** Which drawn frame this is closest to: 0 parked, 1 engines on, 2 legs half in, 3 flying. */
  stage: 0 | 1 | 2 | 3;
}

/** Milliseconds, start to finish. */
export const FLIGHT_MS: Record<FlightPhase, number> = { landing: 5400, leaving: 8400 };
/** Where it comes from and goes to: along its own nose line, off the edge of the map. */
export const AWAY = { x: 0.36, y: -0.36 } as const;
const HOVER = 0.075;
const CRUISE = 0.13;

const clamp = (v: number) => Math.min(1, Math.max(0, v));
/** How far t is from a to b, 0..1. */
const part = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
const smooth = (v: number) => v * v * v * (v * (v * 6 - 15) + 10);
const slowDown = (v: number) => 1 - (1 - v) ** 3;
const speedUp = (v: number) => v ** 2.2;
const mix = (a: number, b: number, v: number) => a + (b - a) * v;
const turns = (t: number, ms: number) => (t % ms) / ms;
/** Nothing that hovers is quite still. */
const sway = (t: number, much: number) => Math.sin(t / 420) * 0.0022 * much;

export function flightAt(phase: FlightPhase, t: number): Pose {
  if (phase === 'landing') {
    const come = slowDown(part(t, 0, 2700));
    const legs = part(t, 2100, 5300);                       // the lift film, backwards
    const sink = smooth(part(t, 2900, 4700));
    const air = 1 - sink;
    const flare = Math.sin(Math.PI * part(t, 1300, 3100));  // nose up as it brakes
    return {
      clip: t < 2100 ? 'cruise' : 'lift', at: t < 2100 ? turns(t, 2000) : 1 - legs,
      x: mix(AWAY.x, 0, come), y: mix(AWAY.y, 0, come), up: mix(mix(CRUISE, HOVER, smooth(part(t, 600, 2700))), 0, sink) + sway(t, come * air),
      tilt: 3.5 * (1 - part(t, 0, 1300)) - 5 * flare + Math.sin(t / 510) * 0.7 * air, scale: mix(1.08, 1, come),
      dust: t < 3300 ? null : { at: part(t, 3300, 5400), opacity: 0.9 * part(t, 3300, 3600) * (1 - part(t, 4700, 5400)) },
      stage: t < 2500 ? 3 : t < 4300 ? 2 : 1,
    };
  }
  const rise = smooth(part(t, 1150, 3300));
  const go = speedUp(part(t, 4900, 8400));
  const lift = part(t, 0, 3000);
  const clip = t < 3000 ? 'lift' : t < 5500 ? 'turn' : 'away';
  return {
    clip, at: clip === 'lift' ? lift : clip === 'turn' ? part(t, 3000, 5500) : turns(t - 5500, 2000),
    x: mix(0, AWAY.x, go), y: mix(0, AWAY.y, go), up: mix(0, HOVER * 1.25, rise) + mix(0, CRUISE - HOVER, go) + sway(t, rise * (1 - go)),
    tilt: Math.sin(t / 510) * 0.7 * rise * (1 - go) - 3 * Math.sin(Math.PI * part(t, 3000, 5500)) + (t < 1150 ? Math.sin(t / 23) * 0.18 * part(t, 200, 900) : 0), scale: mix(1, 1.06, go),
    dust: t < 700 || t > 3000 ? null : { at: part(t, 700, 3000), opacity: 0.9 * part(t, 700, 1000) * (1 - part(t, 2200, 3000)) },
    stage: t < 1150 ? 1 : t < 2300 ? 2 : 3,
  };
}
