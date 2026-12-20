import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, join } from 'node:path';
import { KIT } from '../../kit';
import type { KitName } from '../../kit';
import { ANIMATION_NAMES, WORK_POSTURES, animationFor } from '../../anim';
import type { AnimationName } from '../../anim';
import { CHARACTERS } from '../../sheets';
import { OUTPOST } from '../../sites';
import { kitModel, crewModel, terrainModel, terrainHeights, backdropModels, surroundings, terrainBounds, crewCue, CREW_CUES, motionOf, MOTIONS, shuttleFlight, SHUTTLE_FLIGHT_SECONDS, EFFECT_NAMES, toWorld, buildScene3D, available3D, METRES_PER_PX, MODEL_BUDGET, BUILDING_SCALE } from '../world3d';

/**
 * THE 3D PACK IS HELD TO THE SAME REGISTRIES AS THE SPRITES (docs/WORK-STANDARD.md: set-based).
 * Every kit name, every character and every cycle the 2D scene can draw has a model, a clip or a
 * declared reason — or this fails. jsdom has no WebGL, so what is tested here is everything
 * outside the canvas: the registry, the files on disk, the scene model and the fallback rule.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(HERE, '../../../../public');
const SRC = resolve(HERE, '../../..');
const file = (url: string) => join(PUBLIC, url);

/** A GLB is a 12-byte header, then a JSON chunk: enough to read its clips and triangle count in Node. */
function glb(url: string): { bytes: number; clips: string[]; joints: number; triangles: number } {
  const buf = readFileSync(file(url));
  expect(buf.toString('ascii', 0, 4), `${url} is not a GLB`).toBe('glTF');
  const json = JSON.parse(buf.toString('utf8', 20, 20 + buf.readUInt32LE(12)));
  const triangles = (json.meshes ?? []).flatMap((m: { primitives: { indices?: number }[] }) => m.primitives)
    .reduce((n: number, p: { indices?: number }) => n + (p.indices === undefined ? 0 : json.accessors[p.indices].count / 3), 0);
  return { bytes: buf.length, clips: (json.animations ?? []).map((a: { name: string }) => a.name), joints: json.skins?.[0]?.joints.length ?? 0, triangles };
}

const KIT_NAMES = Object.keys(KIT) as KitName[];

describe('the 3D kit', () => {
  it('every kit sprite name has a model file, or is a declared effect', () => {
    const unaccounted: string[] = [];
    for (const name of KIT_NAMES) {
      const url = kitModel(name);
      if (url === null) { if (!EFFECT_NAMES.some((p) => name.startsWith(`${p}-`))) unaccounted.push(`${name}: no model and not an effect`); continue; }
      if (!existsSync(file(url))) unaccounted.push(`${name}: ${url} is missing from public/`);
    }
    expect(unaccounted).toEqual([]);
    expect(KIT_NAMES.length, 'the kit registry is empty').toBeGreaterThan(80);
  });

  it('every model is a real mesh inside its size budget', () => {
    const urls = [...new Set(KIT_NAMES.map(kitModel).filter((u): u is string => u !== null))];
    for (const url of urls) {
      const g = glb(url);
      expect(g.triangles, `${url} has no triangles`).toBeGreaterThan(0);
      expect(g.bytes, `${url} is over ${MODEL_BUDGET.kit} bytes`).toBeLessThanOrEqual(MODEL_BUDGET.kit);
    }
    expect(urls.length).toBeGreaterThan(50);
  });

  it('nothing sits in public/world3d that the registry does not name', () => {
    const named = new Set([...KIT_NAMES.map(kitModel), ...CHARACTERS.map(crewModel), terrainModel('base'), terrainHeights('base'), ...backdropModels('base')].filter((u): u is string => u !== null));
    const onDisk = ['kit', 'crew', 'terrain'].flatMap((d) => readdirSync(join(PUBLIC, 'world3d', d)).map((f) => `/world3d/${d}/${f}`));
    expect(onDisk.filter((u) => !named.has(u))).toEqual([]);
  });
});

describe('the 3D crew', () => {
  it('every character has a model with every cycle as a clip of that exact name, and nothing else', () => {
    for (const id of CHARACTERS) {
      const url = crewModel(id);
      expect(url, `${id} has no model`).not.toBeNull();
      const g = glb(url!);
      expect([...g.clips].sort(), `${id}'s clips`).toEqual([...ANIMATION_NAMES].sort());
      expect(g.joints, `${id} is not skinned`).toBeGreaterThan(0);
      expect(g.bytes, `${id} is over budget`).toBeLessThanOrEqual(MODEL_BUDGET.crew);
    }
    expect(CHARACTERS.length).toBeGreaterThan(0);
  });

  it('every state the 2D figure can be in maps to a clip the models have', () => {
    const seen = new Set<AnimationName>();
    for (const status of ['working', 'waiting', 'idle'] as const) {
      for (const attention of [null, 'approval', 'question', 'stuck', 'review'] as const) {
        for (const posture of WORK_POSTURES) {
          for (const walking of [false, true]) for (const seated of [false, true]) for (const workCycle of [undefined, ...ANIMATION_NAMES]) {
            seen.add(animationFor({ status, attention }, walking, posture, { seated, workCycle }));
          }
        }
      }
    }
    for (const clip of seen) expect(ANIMATION_NAMES, clip).toContain(clip);
  });
});

describe('the scene model', () => {
  it('the home plate has a terrain model on disk; a plate without one has none', () => {
    expect(existsSync(file(terrainModel('base')!))).toBe(true);
    expect(glb(terrainModel('base')!).bytes).toBeLessThanOrEqual(MODEL_BUDGET.terrain);
    expect(terrainModel('station')).toBeNull();
  });

  it('plate fractions become metres: the centre is the origin, right is +x, further away is −z', () => {
    expect(toWorld(OUTPOST, 0.5, 0.5)).toEqual({ x: 0, z: 0 });
    expect(toWorld(OUTPOST, 1, 0.5).x).toBeCloseTo((OUTPOST.width / 2) * METRES_PER_PX, 6);
    expect(toWorld(OUTPOST, 0.5, 0).z).toBeLessThan(0);
    expect(toWorld(OUTPOST, 0.5, 1).z).toBeGreaterThan(0);
  });

  it('every structure of the plate becomes exactly one node with a model, in the same place', () => {
    const scene = buildScene3D({ plate: OUTPOST, ready: true, gateOpen: () => false, shuttleDown: () => true, pods: [], crew: [] });
    for (const st of OUTPOST.structures) {
      const nodes = scene.nodes.filter((n) => n.id === st.id);
      expect(nodes.length, st.id).toBe(1);
      expect(existsSync(file(nodes[0].model)), `${st.id}: ${nodes[0].model}`).toBe(true);
      expect({ x: nodes[0].x, z: nodes[0].z }).toEqual(toWorld(OUTPOST, st.x, st.y));
      expect(nodes[0].width, `${st.id} has no size`).toBeCloseTo(st.w * OUTPOST.width * METRES_PER_PX * (st.building ? BUILDING_SCALE : 1), 6);
    }
    expect(scene.nodes.length).toBe(OUTPOST.structures.length);
    expect(scene.terrain).toBe(terrainModel('base'));
  });

  it('a gate is one model per state, and a shuttle is only there while it is in service', () => {
    const shut = buildScene3D({ plate: OUTPOST, ready: true, gateOpen: () => false, shuttleDown: () => false, pods: [], crew: [] });
    const open = buildScene3D({ plate: OUTPOST, ready: true, gateOpen: () => true, shuttleDown: () => true, pods: [], crew: [] });
    const gates = OUTPOST.structures.filter((st) => st.gate);
    expect(gates.length).toBeGreaterThan(0);
    for (const g of gates) {
      expect(shut.nodes.find((n) => n.id === g.id)!.model).toBe(kitModel('gate-0'));
      expect(open.nodes.find((n) => n.id === g.id)!.model).toBe(kitModel('gate-3'));
    }
    const shuttles = OUTPOST.structures.filter((st) => st.when === 'in-service');
    expect(shuttles.length).toBeGreaterThan(0);
    for (const s of shuttles) { expect(shut.nodes.some((n) => n.id === s.id)).toBe(false); expect(open.nodes.some((n) => n.id === s.id)).toBe(true); }
  });

  it('a pod brings its signpost, its freight, and what its records have earned — each a model on disk', () => {
    const d = Object.keys(OUTPOST.props)[0];
    const scene = buildScene3D({
      plate: OUTPOST, ready: true, gateOpen: () => false, shuttleDown: () => false, crew: [],
      pods: [{ district: d, name: 'NeonCore', colour: '#7CC4FF', statue: true, freight: 'cart-3', marker: 'yellow', gaugeFrame: 5, pennant: 2 }],
    });
    const mine = scene.nodes.filter((n) => n.id.startsWith(`${d}:`));
    expect(mine.map((n) => n.model).sort()).toEqual(['signpost', 'statue', 'cart-3', 'marker-yellow', 'gauge-5', 'pennant-2'].map((k) => kitModel(k as KitName)).sort());
    for (const n of mine) expect(existsSync(file(n.model)), n.model).toBe(true);
    expect(scene.labels).toEqual([expect.objectContaining({ id: `${d}:sign`, text: 'NeonCore', colour: '#7CC4FF' })]);
    const bare = buildScene3D({ plate: OUTPOST, ready: true, gateOpen: () => false, shuttleDown: () => false, crew: [], pods: [{ district: d, name: 'N', colour: '#fff', statue: false, freight: 'crate-open', marker: null, gaugeFrame: null, pennant: null }] });
    expect(bare.nodes.filter((n) => n.id.startsWith(`${d}:`)).length).toBe(2);
  });

  it('a crew member keeps its key, its clip and its place; one with no model is left out, never invented', () => {
    const scene = buildScene3D({
      plate: OUTPOST, ready: true, gateOpen: () => false, shuttleDown: () => false, pods: [],
      crew: [
        { key: 'a', name: 'alpha', character: CHARACTERS[0], x: 0.25, y: 0.75, clip: 'repair', faces: -1, status: 'working', attention: null, engine: '#7CC4FF' },
        { key: 'b', name: 'beta', character: 'nobody', x: 0.5, y: 0.5, clip: 'idle', faces: 1, status: 'idle', attention: null, engine: '#2EE6D6' },
      ],
    });
    expect(scene.crew.map((c) => c.key)).toEqual(['a']);
    expect(scene.crew[0]).toMatchObject({ model: crewModel(CHARACTERS[0]), clip: 'repair', faces: -1 });
    expect(buildScene3D({ plate: OUTPOST, ready: false, gateOpen: () => false, shuttleDown: () => true, pods: [], crew: [] }).nodes.some((n) => n.id.startsWith('gate') || n.id.startsWith('shuttle'))).toBe(false);
  });
});

describe('the ground the scene stands on', () => {
  interface Heights { n: number; x: [number, number]; z: [number, number]; heights: (number | null)[] }
  const grid = JSON.parse(readFileSync(file(terrainHeights('base')!), 'utf8')) as Heights;
  const heightAt = (x: number, z: number): number | null => {
    const i = Math.round(((x - grid.x[0]) / (grid.x[1] - grid.x[0])) * (grid.n - 1)), j = Math.round(((z - grid.z[0]) / (grid.z[1] - grid.z[0])) * (grid.n - 1));
    return i < 0 || j < 0 || i >= grid.n || j >= grid.n ? null : grid.heights[j * grid.n + i];
  };

  it('the height grid is whole, and the far landscape models are on disk', () => {
    expect(grid.heights.length).toBe(grid.n * grid.n);
    for (const url of backdropModels('base')) expect(existsSync(file(url)), url).toBe(true);
    expect(backdropModels('base').length).toBeGreaterThan(0);
  });

  /**
   * THE TERRAIN IS ONE GENERATED MODEL, so nothing in code knows where its clearings are. This is
   * what holds it to the plate: EVERY place sites.ts puts something must be on the model, and on
   * its level ground — not off its edge, up a cliff, under a tree or in the pond.
   */
  it('every structure, work site, meeting spot, bench seat and signpost spot of the plate is on level ground of the model', () => {
    const spots: [string, { x: number; y: number }][] = [
      ...OUTPOST.structures.map((st) => [`structure ${st.id}`, st] as [string, { x: number; y: number }]),
      ...OUTPOST.sites.map((s) => [`site ${s.id}`, s] as [string, { x: number; y: number }]),
      ...OUTPOST.meet.map((s) => [`meet ${s.id}`, s] as [string, { x: number; y: number }]),
      ...OUTPOST.rest.map((s) => [`rest ${s.id}`, s] as [string, { x: number; y: number }]),
      ...Object.entries(OUTPOST.props).flatMap(([d, p]) => (['sign', 'statue', 'freight'] as const).map((k) => [`${d} ${k}`, p[k]] as [string, { x: number; y: number }])),
      ['entry', OUTPOST.entry],
    ];
    // The two places where the model's ground is NOT level under a spot, each for a reason one can see
    // in the scene. They stand on what is there (the renderer reads the same grid). Nothing else may.
    const RAISED: Record<string, string> = {
      'structure water-station': 'it stands on the pond\'s stone rim, at the water',
      'se sign': 'the south-east signpost stands on the low ledge below its clearing',
    };
    const off: string[] = [];
    const raised: string[] = [];
    for (const [name, at] of spots) {
      const w = toWorld(OUTPOST, at.x, at.y);
      const h = heightAt(w.x, w.z);
      if (h === null) off.push(`${name}: off the terrain at ${w.x.toFixed(1)}, ${w.z.toFixed(1)}`);
      else if (Math.abs(h) > 0.6) (name in RAISED && h > 0 && h < 2.2 ? raised : off).push(`${name}: ground is ${h.toFixed(2)} m from level at ${w.x.toFixed(1)}, ${w.z.toFixed(1)}`);
    }
    expect(off).toEqual([]);
    expect(raised.length, 'an exception that is no longer needed must be removed').toBe(Object.keys(RAISED).length);
    expect(spots.length).toBeGreaterThan(50);
  });

  it('no crew member stands inside a building, at any work site of the plate', () => {
    const scene = buildScene3D({
      plate: OUTPOST, ready: true, gateOpen: () => false, shuttleDown: () => false, pods: [],
      crew: [...OUTPOST.sites, ...OUTPOST.meet, ...OUTPOST.rest].map((s, i) => ({ key: `k${i}`, name: s.id, character: CHARACTERS[0], x: s.x, y: s.y, clip: 'idle' as const, faces: 1 as const, status: 'idle' as const, attention: null, engine: '#fff' })),
    });
    const inside: string[] = [];
    for (const st of OUTPOST.structures.filter((x) => x.building)) {
      const b = toWorld(OUTPOST, st.x, st.y), r = (st.w * OUTPOST.width * METRES_PER_PX * BUILDING_SCALE) / 2;
      for (const c of scene.crew) if (Math.hypot(c.x - b.x, c.z - b.z) < r) inside.push(`${c.name} is inside ${st.id}`);
    }
    expect(inside).toEqual([]);
    expect(scene.crew.length).toBe(OUTPOST.sites.length + OUTPOST.meet.length + OUTPOST.rest.length);
    // A spot in the open is left exactly where the plate has it.
    const open = buildScene3D({ plate: OUTPOST, ready: true, gateOpen: () => false, shuttleDown: () => false, pods: [], crew: [{ key: 'o', name: 'o', character: CHARACTERS[0], x: OUTPOST.entry.x, y: OUTPOST.entry.y, clip: 'idle', faces: 1, status: 'idle', attention: null, engine: '#fff' }] });
    expect({ x: open.crew[0].x, z: open.crew[0].z }).toEqual(toWorld(OUTPOST, OUTPOST.entry.x, OUTPOST.entry.y));
  });
});

describe('the land around the map', () => {
  it('everything placed around the map is a far-landscape model on disk, stands OFF the map, and never between the map and the viewer', () => {
    const around = surroundings('base');
    const models = new Set(backdropModels('base'));
    // The bounds in code are the model's own (the POSITION accessor of its one mesh), to the centimetre.
    const glb = readFileSync(file(terrainModel('base')!));
    const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8')) as { accessors: { type: string; min?: number[]; max?: number[] }[] };
    const box = gltf.accessors.find((a) => a.type === 'VEC3' && a.min && a.max)!;
    const bounds = terrainBounds('base')!;
    expect(bounds.x[0]).toBeCloseTo(box.min![0], 1); expect(bounds.x[1]).toBeCloseTo(box.max![0], 1);
    expect(bounds.z[0]).toBeCloseTo(box.min![2], 1); expect(bounds.z[1]).toBeCloseTo(box.max![2], 1);
    expect(terrainBounds('station')).toBeNull();
    const nw = { x: bounds.x[0], z: bounds.z[0] }, se = { x: bounds.x[1], z: bounds.z[1] };
    const bad: string[] = [];
    for (const b of around) {
      if (!models.has(b.model)) bad.push(`${b.model}: not a far-landscape model`);
      const half = b.width / 2;
      const onMap = b.x + half > nw.x && b.x - half < se.x && b.z + half > nw.z && b.z - half < se.z;
      if (onMap) bad.push(`${b.model} at ${b.x.toFixed(1)}, ${b.z.toFixed(1)} stands on the map`);
      if (b.z > se.z - 2 && ((b.x > nw.x - 4 && b.x < se.x + 4) || b.width > 3)) bad.push(`${b.model} at ${b.x.toFixed(1)}, ${b.z.toFixed(1)} blocks the view`);
    }
    expect(bad).toEqual([]);
    // Every far-landscape model is used, and the land is not bare: trees, crystals and rock on every side but the viewer's.
    expect(new Set(around.map((b) => b.model))).toEqual(models);
    expect(models.size).toBe(5);
    for (const side of [(b: { x: number; z: number }) => b.x < nw.x, (b: { x: number; z: number }) => b.x > se.x, (b: { x: number; z: number }) => b.z < nw.z]) {
      expect(around.filter(side).length).toBeGreaterThan(8);
    }
    expect(surroundings('base')).toEqual(around);
    expect(surroundings('station')).toEqual([]);
  });
});

describe('what moves in the scene', () => {
  it('every state a crew member can be in shows as a cue, and the ones that want the operator are not the ones that do not', () => {
    const statuses = ['working', 'waiting', 'idle'] as const;
    const attentions = [null, 'approval', 'question', 'stuck', 'review'] as const;
    for (const status of statuses) for (const attention of attentions) {
      const cue = crewCue({ status, attention });
      const label = `${status} / ${attention ?? 'none'}`;
      if (attention === 'stuck') expect(cue, label).toBe('stuck');
      else if (attention) expect(cue, label).toBe('needs-you');
      else if (status === 'waiting') expect(cue, label).toBe('waiting');
      else if (status === 'working') expect(cue, label).toBe('working');
      else expect(cue, label).toBeNull();
    }
    expect([...CREW_CUES].sort()).toEqual(['needs-you', 'stuck', 'waiting', 'working']);
  });

  it('the ship, the meeting table, the heater and the fountain each have a motion; a plain building has none', () => {
    const want: Record<string, string> = { shuttle: 'shuttle', 'shuttle-0': 'shuttle', 'holo-table': 'hologram', heater: 'flame', fountain: 'spray', beacon: 'blink' };
    for (const [name, motion] of Object.entries(want)) expect(motionOf(kitModel(name as KitName)!), name).toBe(motion);
    expect(new Set(Object.values(want))).toEqual(new Set(MOTIONS));
    for (const name of ['workshop', 'greenhouse', 'bench', 'signpost'] as const) expect(motionOf(kitModel(name)!), name).toBeNull();
    // On the home plate, as it stands: the ship and the table and the heater are all there to move.
    const scene = buildScene3D({ plate: OUTPOST, ready: true, gateOpen: () => false, shuttleDown: () => true, pods: [], crew: [] });
    expect(new Set(scene.nodes.map((n) => motionOf(n.model)).filter(Boolean))).toEqual(new Set(['shuttle', 'hologram', 'flame', 'spray']));
  });

  it('a ship comes down out of the sky onto its pad, and leaves the same way', () => {
    expect(SHUTTLE_FLIGHT_SECONDS).toBeGreaterThan(3);
    const far = shuttleFlight(0), down = shuttleFlight(1);
    expect(far.height).toBeGreaterThan(25);
    expect(Math.abs(far.away)).toBeGreaterThan(20);
    expect(down).toEqual({ height: 0, away: 0, tilt: 0, thrust: 0 });
    let last = far.height;
    for (let i = 1; i <= 40; i += 1) {
      const f = shuttleFlight(i / 40);
      expect(f.height, `t=${i / 40}`).toBeLessThanOrEqual(last + 1e-9);
      last = f.height;
      if (i < 40) expect(f.thrust, `t=${i / 40}`).toBeGreaterThan(0);
    }
    // The last stretch is slow and straight down: it settles, it does not slide in.
    expect(shuttleFlight(0.85).height).toBeLessThan(2.5);
    expect(Math.abs(shuttleFlight(0.85).away)).toBeLessThan(0.5);
    expect(shuttleFlight(-1)).toEqual(far);
    expect(shuttleFlight(2)).toEqual(down);
  });

  it('the pond is one body of water in the terrain\'s grid, where the plate has its pond — and nobody stands in it', () => {
    interface Grid { n: number; x: [number, number]; z: [number, number]; water?: { level: number; runs: [number, number, number][] } }
    const grid = JSON.parse(readFileSync(file(terrainHeights('base')!), 'utf8')) as Grid;
    expect(grid.water).toBeDefined();
    const water = grid.water!;
    const wet = new Set<number>();
    for (const [j, a, b] of water.runs) for (let i = a; i <= b; i += 1) wet.add(j * grid.n + i);
    expect(wet.size).toBeGreaterThan(200);
    expect(Math.abs(water.level)).toBeLessThan(0.4);
    const cell = (x: number, z: number) => Math.round(((z - grid.z[0]) / (grid.z[1] - grid.z[0])) * (grid.n - 1)) * grid.n + Math.round(((x - grid.x[0]) / (grid.x[1] - grid.x[0])) * (grid.n - 1));
    const station = OUTPOST.structures.find((st) => st.id === 'water-station')!;
    const at = toWorld(OUTPOST, station.x, station.y);
    const near = [...wet].some((k) => Math.hypot(grid.x[0] + ((k % grid.n) / (grid.n - 1)) * (grid.x[1] - grid.x[0]) - at.x, grid.z[0] + (Math.floor(k / grid.n) / (grid.n - 1)) * (grid.z[1] - grid.z[0]) - at.z) < 3);
    expect(near, 'the water station is at the water').toBe(true);
    const inWater: string[] = [];
    for (const s of [...OUTPOST.sites, ...OUTPOST.rest, ...OUTPOST.meet]) { const w = toWorld(OUTPOST, s.x, s.y); if (wet.has(cell(w.x, w.z))) inWater.push(`${w.x.toFixed(1)}, ${w.z.toFixed(1)}`); }
    expect(inWater).toEqual([]);
  });
});

describe('when 3D may be shown', () => {
  const ok = { plateId: 'base', theme: 'scifi' as const, webgl: true, reducedMotion: false };
  it('only on the plate and theme that have models, with WebGL, and not under reduced motion', () => {
    expect(available3D(ok)).toBe(true);
    expect(available3D({ ...ok, plateId: 'station' })).toBe(false);
    expect(available3D({ ...ok, theme: 'fantasy' })).toBe(false);
    expect(available3D({ ...ok, webgl: false })).toBe(false);
    expect(available3D({ ...ok, reducedMotion: true })).toBe(false);
  });
});

describe('three.js stays out of the first load', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
  it('only src/world/three/View3D.tsx imports three, and it is reached only through a lazy import', () => {
    const offenders: string[] = [];
    for (const f of walk(SRC)) {
      const rel = relative(SRC, f).split('\\').join('/');
      const text = readFileSync(f, 'utf8');
      if (/from\s+['"]three(\/|['"])/.test(text) && rel !== 'world/three/View3D.tsx') offenders.push(`${rel} imports three`);
      if (/import\s+[^;]*from\s+['"][^'"]*three\/View3D['"]/.test(text) && !rel.includes('__tests__')) offenders.push(`${rel} imports World3D statically`);
    }
    expect(offenders).toEqual([]);
    expect(readFileSync(join(SRC, 'world/WorldScene.tsx'), 'utf8')).toMatch(/lazy\(\(\) => import\('\.\/three\/View3D'\)\)/);
  });
});
