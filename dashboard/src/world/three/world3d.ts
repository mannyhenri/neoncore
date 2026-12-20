/**
 * THE 3D PACK — what the Agents scene needs to be drawn with models instead of sprites.
 *
 * FIRST PASS (V2.2.0): the home plate of the sci-fi theme only. Everything here is plain data and
 * pure functions, with no three.js in it: the registry of model files, the conversion from plate
 * fractions to metres, the scene model the 3D renderer draws, and the rule for when 3D may be
 * shown at all. `View3D.tsx` is the only file that touches WebGL, and it is loaded lazily, so a
 * dashboard that never turns 3D on never downloads it.
 *
 * The models live in `dashboard/public/world3d/` (sources and how they were made:
 * `designs/3d-assets/`). They use the SAME names as the sprites: a kit sprite `greenhouse` is
 * `/world3d/kit/greenhouse.glb`, a character `pilot` is `/world3d/crew/pilot.glb`, and its clips
 * are the cycles of `anim.ts` by name. As with sprites, nothing is invented in code: a name with
 * no model draws nothing, and a plate or theme with no models stays 2D.
 */
import type { KitName } from '../kit';
import type { AnimationName } from '../anim';
import type { CrewAttention, CrewMember } from '../crew';
import type { WorldPlate, WorldStructure } from '../sites';
import type { ThemeId } from '../theme';

/** One plate pixel in metres: a 1.7 m crew member is as tall as the figures on the painted plate. */
export const METRES_PER_PX = 0.026;
/**
 * The painted plate is seen from above at an angle: a pixel of height on it is this much depth.
 * Measured, not guessed: the plate's round clearings are drawn about 0.41 as tall as they are wide,
 * and with this value the generated terrain's landmarks land on the plate's within half a metre.
 */
export const FORESHORTENING = 0.41;

/** Kit sprites that are effects (a burst, dust, a flame): particles one day, never a model. */
export const EFFECT_NAMES = ['burst', 'dust', 'flame'] as const;
/** Sprites that are another model's frames or layers: the shuttle's flame frames, the bench's back half. */
const KIT_ALIAS: Partial<Record<string, string>> = {
  'shuttle-0': 'shuttle', 'shuttle-1': 'shuttle', 'shuttle-2': 'shuttle', 'shuttle-3': 'shuttle', 'bench-back': 'bench',
  // Frames between two modelled states show the nearer one: a gate is shut or open, a gauge is
  // full, half or empty, a pennant is low or flying.
  gate: 'gate-0', 'gate-1': 'gate-0', 'gate-2': 'gate-3',
  'gauge-1': 'gauge-0', 'gauge-2': 'gauge-0', 'gauge-3': 'gauge-4', 'gauge-5': 'gauge-4', 'gauge-6': 'gauge-7',
  'pennant-1': 'pennant-0', 'pennant-2': 'pennant-3',
};

/** Largest file each kind of model may be, in bytes (docs/plans/dashboard-3d-brainstorm.md, the budget). */
export const MODEL_BUDGET = { kit: 700_000, crew: 1_600_000, terrain: 4_000_000 } as const;

/** The model for a kit sprite name, or null for an effect. */
export function kitModel(name: KitName): string | null {
  if (EFFECT_NAMES.some((p) => name.startsWith(`${p}-`))) return null;
  return `/world3d/kit/${KIT_ALIAS[name] ?? name}.glb`;
}

/** Characters that have a model. A character without one is not drawn in 3D (no stand-in figure). */
const CREW_MODELS: readonly string[] = ['mechanic', 'pilot', 'scout'];
export function crewModel(character: string): string | null {
  return CREW_MODELS.includes(character) ? `/world3d/crew/${character}.glb` : null;
}

/** Plates that have terrain, by plate id. */
const TERRAIN: Partial<Record<string, string>> = { base: '/world3d/terrain/terrain-outpost.glb' };
export function terrainModel(plateId: string): string | null {
  return TERRAIN[plateId] ?? null;
}
/** Where a terrain model's edges are, in metres (read off the model; world3d.test.ts holds them to it). */
export interface Bounds3D { x: [number, number]; z: [number, number] }
const TERRAIN_BOUNDS: Partial<Record<string, Bounds3D>> = { base: { x: [-17.66, 17.48], z: [-19.05, 16.41] } };
export function terrainBounds(plateId: string): Bounds3D | null {
  return TERRAIN_BOUNDS[plateId] ?? null;
}
/** How high the ground is across a terrain, as a grid (made with the model): figures and props stand ON it. */
export function terrainHeights(plateId: string): string | null {
  const model = terrainModel(plateId);
  return model ? model.replace(/\.glb$/, '.height.json') : null;
}
/** The land beyond the map's edge, to the horizon: models placed far off, by plate id. */
const ARCH = '/world3d/terrain/rock-arch.glb', MESA = '/world3d/terrain/mesa.glb', TREE = '/world3d/terrain/tree.glb', CRYSTALS = '/world3d/terrain/crystals.glb', OUTCROP = '/world3d/terrain/outcrop.glb';
const BACKDROP: Partial<Record<string, readonly string[]>> = { base: [ARCH, MESA, TREE, CRYSTALS, OUTCROP] };
export function backdropModels(plateId: string): readonly string[] {
  return BACKDROP[plateId] ?? [];
}

/** One thing standing on the land around the map. */
export interface Backdrop3D {
  model: string;
  x: number;
  z: number;
  /** How wide it stands, metres. */
  width: number;
  turn: number;
}
/** The far skyline of the home plate: mesas and arches, behind and beside the map. */
const SKYLINE: readonly (readonly [string, number, number, number, number])[] = [
  [ARCH, -29, -37, 15, 0.3], [ARCH, 21, -43, 18, -0.4], [ARCH, 44, -20, 13, -1.1],
  [MESA, -48, -42, 24, 0.5], [MESA, 0, -66, 30, 0], [MESA, 38, -58, 22, 1.2], [MESA, -64, -8, 20, 2.0], [MESA, 64, 2, 20, 0.8], [MESA, -30, -70, 26, 2.6],
];
/**
 * THE LAND AROUND THE MAP. The map is one model with an edge; the picture has none — the same
 * meadow runs on, with the same trees, crystals and rock, out to the mesas. So the land around is
 * dressed with those same things: thick near the map's edge, thinning with distance, on every
 * side but the viewer's (nothing wide may stand between the map and the camera).
 * The same every time: a fixed seed, so the scene does not rearrange itself between visits.
 */
export function surroundings(plateId: string): Backdrop3D[] {
  const bounds = terrainBounds(plateId);
  if (plateId !== 'base' || !bounds) return [];
  const out: Backdrop3D[] = SKYLINE.map(([model, x, z, width, turn]) => ({ model, x, z, width, turn }));
  let seed = 0x9e3779b9;
  const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const [x0, x1] = bounds.x, [z0, z1] = bounds.z;
  const kinds: readonly (readonly [string, number, number, number])[] = [[TREE, 3.0, 4.6, 0.46], [CRYSTALS, 0.8, 1.5, 0.24], [OUTCROP, 4, 8.5, 0.3]];
  const clearOf = (x: number, z: number, r: number) => out.every((o) => Math.hypot(o.x - x, o.z - z) > (o.width + r) * 0.45);
  for (let i = 0; i < 400 && out.length < SKYLINE.length + 96; i += 1) {
    const pick = rnd();
    const [model, lo, hi] = pick < kinds[0][3] ? kinds[0] : pick < kinds[0][3] + kinds[1][3] ? kinds[1] : kinds[2];
    const width = lo + rnd() * (hi - lo);
    // Distance out from the map's edge: most of it close in.
    const off = width / 2 + 0.8 + rnd() ** 2 * 30;
    const side = Math.floor(rnd() * 4);
    const along = rnd() * 2 - 1;
    let x: number, z: number;
    if (side === 0) { x = x0 - off; z = (z0 + z1) / 2 + along * ((z1 - z0) / 2 + 14) - 6; }
    else if (side === 1) { x = x1 + off; z = (z0 + z1) / 2 + along * ((z1 - z0) / 2 + 14) - 6; }
    else { x = along * (x1 + 26); z = z0 - off; }
    // In front of the map only small things, and only out past its corners.
    if (z > z1 - 2 && (width > 3 || (x > x0 - 4 && x < x1 + 4))) continue;
    if (!clearOf(x, z, width)) continue;
    out.push({ model, x, z, width, turn: rnd() * Math.PI * 2 });
  }
  return out;
}

/** What a figure shows about its state beyond the clip it plays: a mark over its head, sparks at its hands. */
export const CREW_CUES = ['needs-you', 'stuck', 'waiting', 'working'] as const;
export type CrewCue = (typeof CREW_CUES)[number];
export function crewCue(m: { status: CrewMember['status']; attention: CrewAttention | null }): CrewCue | null {
  if (m.attention === 'stuck') return 'stuck';
  if (m.attention) return 'needs-you';
  if (m.status === 'waiting') return 'waiting';
  if (m.status === 'working') return 'working';
  return null;
}

/** The things of the kit that move by themselves, and how. */
export const MOTIONS = ['shuttle', 'hologram', 'flame', 'spray', 'blink'] as const;
export type Motion = (typeof MOTIONS)[number];
const MOTION_OF: Record<string, Motion> = { shuttle: 'shuttle', 'holo-table': 'hologram', heater: 'flame', fountain: 'spray', beacon: 'blink' };
export function motionOf(model: string): Motion | null {
  return MOTION_OF[model.replace(/^.*\//, '').replace(/\.glb$/, '')] ?? null;
}

/** How long a ship takes from the sky to its pad (and back). */
export const SHUTTLE_FLIGHT_SECONDS = 5.5;
/**
 * A ship's flight, 0 = far off in the sky, 1 = down on its pad. It glides in, levels out a little
 * above the pad, and settles straight down — and leaves by the same path, backwards.
 * `height` and `away` are metres from the pad, `tilt` is nose-down radians, `thrust` is 0..1.
 */
export function shuttleFlight(t: number): { height: number; away: number; tilt: number; thrust: number } {
  if (t >= 1) return { height: 0, away: 0, tilt: 0, thrust: 0 };
  const GLIDE = 0.68, HOVER = 3;
  const k = Math.max(0, t);
  if (k < GLIDE) {
    const u = 1 - k / GLIDE;
    return { height: HOVER + 30 * u ** 1.6, away: 48 * u * u, tilt: 0.3 * u, thrust: 0.5 + 0.5 * u };
  }
  const w = (k - GLIDE) / (1 - GLIDE), ease = w * w * (3 - 2 * w);
  return { height: HOVER * (1 - ease), away: 0, tilt: 0, thrust: 0.45 + 0.55 * (1 - w) };
}
/** A crew member is drawn this much smaller than the plate's figures, and a building this much larger: the proportions of the concept art. */
export const CREW_SCALE = 0.66;
export const BUILDING_SCALE = 1.12;

/** A spot on the plate (fractions, as in sites.ts) in metres: x to the right, z towards the viewer. */
export function toWorld(plate: Pick<WorldPlate, 'width' | 'height'>, x: number, y: number): { x: number; z: number } {
  const wx = (x - 0.5) * plate.width * METRES_PER_PX;
  const wz = ((y - 0.5) * plate.height * METRES_PER_PX) / FORESHORTENING;
  // `+ 0` so the centre is 0 and never −0.
  return { x: wx + 0, z: wz + 0 };
}

export interface Node3D {
  id: string;
  /** URL of the model. */
  model: string;
  x: number;
  z: number;
  /** How wide the model stands, in metres; undefined = the size it was made at. */
  width?: number;
  /** Turn about the vertical axis, radians. */
  turn?: number;
}

export interface Crew3D {
  key: string;
  name: string;
  model: string;
  x: number;
  z: number;
  clip: AnimationName;
  faces: 1 | -1;
  status: CrewMember['status'];
  attention: CrewAttention | null;
  /** The engine's colour: the dot on the tag, as on the 2D panel. */
  engine: string;
}

/** Words drawn over the scene as a Night Glass tag (DOM, not WebGL). */
export interface Label3D {
  id: string;
  x: number;
  z: number;
  /** Metres above the ground. */
  height: number;
  text: string;
  colour?: string;
}

export interface Scene3D {
  plateId: string;
  terrain: string | null;
  heights: string | null;
  /** The terrain model's edges: where the land around begins. */
  bounds: Bounds3D | null;
  backdrop: Backdrop3D[];
  nodes: Node3D[];
  crew: Crew3D[];
  labels: Label3D[];
}

/** What a project's district shows beside its signpost — the same records the 2D scene reads. */
export interface Pod3D {
  district: string;
  name: string;
  colour: string;
  /** A feature has been delivered for a day (props.ts settledDeliveries). */
  statue: boolean;
  /** What is left to build (props.ts freightFor). */
  freight: KitName;
  marker: 'yellow' | 'green' | null;
  gaugeFrame: number | null;
  pennant: number | null;
}

export interface CrewIn3D {
  key: string;
  name: string;
  character: string;
  /** Where it stands, in plate fractions. */
  x: number;
  y: number;
  clip: AnimationName;
  faces: 1 | -1;
  status: CrewMember['status'];
  attention: CrewAttention | null;
  engine: string;
}

export interface Scene3DInput {
  plate: WorldPlate;
  /** False until the records have answered once: gates and shuttles wait for it, as in 2D. */
  ready: boolean;
  gateOpen: (st: WorldStructure) => boolean;
  shuttleDown: (st: WorldStructure) => boolean;
  pods: Pod3D[];
  crew: CrewIn3D[];
}

/** Beside the signpost's foot, in plate fractions — the row the 2D scene uses (WorldScene SIGN_ROW). */
const SIGN_ROW = { marker: 0.03, gauge: 0.045, pennant: 0.06 } as const;

/**
 * THE SCENE MODEL: everything the 3D renderer draws, worked out from the plate and the records
 * with no renderer in sight — so it can be tested where there is no WebGL.
 */
export function buildScene3D({ plate, ready, gateOpen, shuttleDown, pods, crew }: Scene3DInput): Scene3D {
  const nodes: Node3D[] = [];
  const labels: Label3D[] = [];
  // Gates stand across the path into their district, so they turn to face the commons.
  const hub = plate.structures.find((st) => st.district === 'commons');
  const hubAt = hub ? toWorld(plate, hub.x, hub.y) : { x: 0, z: 0 };
  for (const st of plate.structures) {
    const at = toWorld(plate, st.x, st.y);
    const width = st.w * plate.width * METRES_PER_PX * (st.building ? BUILDING_SCALE : 1);
    if (st.when === 'in-service') {
      const model = kitModel(st.sprite);
      if (ready && model && shuttleDown(st)) nodes.push({ id: st.id, model, ...at, width });
      continue;
    }
    if (st.gate) {
      const model = kitModel(gateOpen(st) ? 'gate-3' : 'gate-0');
      if (ready && model) nodes.push({ id: st.id, model, ...at, width, turn: Math.atan2(at.x - hubAt.x, at.z - hubAt.z) });
      continue;
    }
    const model = kitModel(st.sprite);
    if (model) nodes.push({ id: st.id, model, ...at, width });
  }
  for (const pod of pods) {
    const spots = plate.props[pod.district];
    if (!spots) continue;
    const put = (part: string, kit: KitName, at: { x: number; y: number }) => {
      const model = kitModel(kit);
      if (model) nodes.push({ id: `${pod.district}:${part}`, model, ...toWorld(plate, at.x, at.y) });
    };
    put('sign', 'signpost', spots.sign);
    labels.push({ id: `${pod.district}:sign`, ...toWorld(plate, spots.sign.x, spots.sign.y), height: 1.75, text: pod.name, colour: pod.colour });
    if (pod.statue) put('statue', 'statue', spots.statue);
    put('freight', pod.freight, spots.freight);
    if (pod.marker) put('marker', `marker-${pod.marker}`, { x: spots.sign.x + SIGN_ROW.marker, y: spots.sign.y });
    if (pod.gaugeFrame !== null) put('gauge', `gauge-${pod.gaugeFrame}` as KitName, { x: spots.sign.x + SIGN_ROW.gauge, y: spots.sign.y });
    if (pod.pennant !== null) put('pennant', `pennant-${pod.pennant}` as KitName, { x: spots.sign.x + SIGN_ROW.pennant, y: spots.sign.y });
  }
  // A building has depth now: a figure whose spot falls inside one steps out to its edge, towards the viewer.
  const solid = plate.structures.filter((st) => st.building).map((st) => ({ ...toWorld(plate, st.x, st.y), r: (st.w * plate.width * METRES_PER_PX * BUILDING_SCALE) / 2 }));
  const clear = (at: { x: number; z: number }): { x: number; z: number } => {
    for (const b of solid) {
      const dx = at.x - b.x, dz = at.z - b.z, d = Math.hypot(dx, dz), keep = b.r + 0.45;
      if (d >= keep) continue;
      // Straight out from the centre; from the very centre, towards the viewer.
      const ux = d < 0.05 ? 0 : dx / d, uz = d < 0.05 ? 1 : dz / d;
      return { x: b.x + ux * keep, z: b.z + uz * keep };
    }
    return at;
  };
  const figures: Crew3D[] = [];
  for (const m of crew) {
    const model = crewModel(m.character);
    if (!model) continue;
    figures.push({ key: m.key, name: m.name, model, ...clear(toWorld(plate, m.x, m.y)), clip: m.clip, faces: m.faces, status: m.status, attention: m.attention, engine: m.engine });
  }
  return { plateId: plate.id, terrain: terrainModel(plate.id), heights: terrainHeights(plate.id), bounds: terrainBounds(plate.id), backdrop: surroundings(plate.id), nodes, crew: figures, labels };
}

/** WHEN 3D MAY BE SHOWN. Anything else stays on the sprites, which need no GPU and move nothing. */
export function available3D(env: { plateId: string; theme: ThemeId; webgl: boolean; reducedMotion: boolean }): boolean {
  return env.theme === 'scifi' && terrainModel(env.plateId) !== null && env.webgl && !env.reducedMotion;
}

/** Asked of the browser, cheaply: jsdom and old browsers have no WebGL 2 at all. */
export function hasWebGL(): boolean {
  if (typeof window === 'undefined' || typeof (window as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext === 'undefined') return false;
  try { return document.createElement('canvas').getContext('webgl2') !== null; } catch { return false; }
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/** 3D is opt-in and remembered in this browser. */
export const VIEW3D_KEY = 'neoncore.world.3d';
export function readView3D(): boolean { try { return window.localStorage.getItem(VIEW3D_KEY) === '1'; } catch { return false; } }
export function writeView3D(on: boolean): void { try { window.localStorage.setItem(VIEW3D_KEY, on ? '1' : '0'); } catch { /* not remembered */ } }
