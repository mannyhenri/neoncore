import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { PLATES } from '../sites';
import { MAPS_BY_THEME, PLATE_BY_THEME, THEMES, resolveMap } from '../theme';
import { planSectors, sectorSize } from '../zones';

/**
 * THE MAPS. Set-based over every map: each is a place of its own (its own terrain and its own
 * arrangement), a real plate the other plate tests check, and all but the home map are locked
 * behind an unlock of their own.
 */
const ALL = THEMES.flatMap((theme) => MAPS_BY_THEME[theme].map((map) => ({ name: `${theme}/${map.id}`, theme, map })));
const pods = (plate: (typeof PLATES)[number]) => plate.districts.filter((d) => d.x !== undefined).map((d) => d.id);

describe('the maps of each theme', () => {
  /**
   * THE DISTRICT GATES ARE GONE (the owner: "remove these wherever they are", in 3D and in 2D).
   * Set-based: no map of any theme places one, and nothing that draws the scene still knows how to. The sprite art stays in the kit, unused.
   */
  it.each(ALL)('$name: no gate stands anywhere on the map', ({ map }) => {
    expect(map.plate.structures.filter((s) => /^gate/.test(s.id) || /^gate/.test(s.sprite)).map((s) => s.id)).toEqual([]);
  });
  /**
   * THE 3D VIEW IS OUT (the owner, 20 Dec 2026: "remove all 3D elements and instead keep the 2D
   * for now"). The scene is drawn with sprites only. Every place the 3D pass touched is checked:
   * its code, its models, its switch in the scene, and its library in the bundle. The concept art
   * and the models made for it are kept in designs/, outside the app.
   */
  it('the scene is drawn in 2D only: no 3D renderer, models, switch or library is left in the dashboard', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const left: string[] = [];
    for (const rel of ['../three', '../../../public/world3d']) if (existsSync(resolve(here, rel))) left.push(`${rel} still exists`);
    const scene = readFileSync(resolve(here, '../WorldScene.tsx'), 'utf8');
    const hits = scene.match(/three\/|View3D|World3D|scene3d|view3d|can3d|want3d|lost3d|pick3d|data-view-switch|buildScene3D|\b3D\b/g);
    if (hits) left.push(`WorldScene.tsx: ${[...new Set(hits)].join(', ')}`);
    const pkg = JSON.parse(readFileSync(resolve(here, '../../../package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    for (const dep of ['three', '@types/three']) if (pkg.dependencies?.[dep] ?? pkg.devDependencies?.[dep]) left.push(`package.json still depends on ${dep}`);
    expect(left).toEqual([]);
  });

  it('nothing that draws the scene places or opens a gate', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const left: string[] = [];
    for (const rel of ['../sites.ts', '../WorldScene.tsx']) {
      const hits = readFileSync(resolve(here, rel), 'utf8').match(/gate-(?:ne|nw|sw|se|p\d)|\bgate\??:\s|\.gate\b|FeatureGate|GATE_FRAME|data-gate|gateOpen/g);
      if (hits) left.push(`${rel}: ${[...new Set(hits)].join(', ')}`);
    }
    expect(left).toEqual([]);
  });

  it('four maps: the home map is always open, each other one has an unlock of its own', () => {
    expect(ALL.map((a) => a.map.id)).toEqual(['base', 'city', 'ruin', 'ice']);
    for (const theme of THEMES) {
      const maps = MAPS_BY_THEME[theme];
      expect(maps[0].plate, theme).toBe(PLATE_BY_THEME[theme]);
      expect(maps[0].requires, `${theme}: the home map is always open`).toBeUndefined();
      const keys = maps.slice(1).map((m) => m.requires);
      expect(keys.every(Boolean)).toBe(true);
      expect(new Set(keys).size, 'one unlock per map').toBe(keys.length);
    }
    expect(new Set(ALL.map((a) => a.map.plate.src)).size, 'every map has its own terrain').toBe(ALL.length);
    expect([...ALL.map((a) => a.map.plate.id)].sort()).toEqual([...PLATES.map((p) => p.id)].sort());
  });

  it('no two maps share a layout: their pods, landing field and meeting place are somewhere else', () => {
    // The owner, 24 Dec 2026: "I just would like to see different designs instead of always the same boring four corners map."
    const at = (p: (typeof PLATES)[number]) => [...p.districts.filter((d) => d.x !== undefined).map((d) => [d.x!, d.y!] as const), ...p.structures.filter((s) => ['pad-north', 'holo-table'].includes(s.id)).map((s) => [s.x, s.y] as const)];
    for (const a of PLATES) for (const b of PLATES) {
      if (a.id >= b.id) continue;
      const far = at(a).map(([x, y]) => Math.min(...at(b).map(([u, v]) => Math.hypot((x - u) * 1344, (y - v) * 752))));
      expect(far.filter((d) => d > 40).length, `${a.id} and ${b.id} have the same arrangement`).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(ALL)('$name: the right number of pods, each with a building, two spots and its props', ({ map }) => {
    const mine = pods(map.plate);
    expect(mine).toHaveLength(map.id === 'ruin' ? 6 : 4);
    expect(sectorSize(map.plate)).toBe(mine.length);
    for (const d of mine) {
      expect(map.plate.structures.filter((s) => s.building && s.district === d).length, `${d} buildings`).toBeGreaterThanOrEqual(1);
      expect(map.plate.sites.filter((s) => s.district === d).length, `${d} spots`).toBeGreaterThanOrEqual(2);
      expect(map.plate.props[d], `${d} props`).toBeDefined();
      // Every spot of a pod is beside one of that pod's buildings.
      for (const s of map.plate.sites.filter((x) => x.district === d)) {
        expect(map.plate.structures.find((st) => st.id === s.at)?.district, `${s.id} is at a building of ${d}`).toBe(d);
      }
    }
    // Nothing is left at the placeholder position.
    for (const thing of [...map.plate.structures, ...map.plate.sites, ...map.plate.meet, ...map.plate.rest]) {
      expect(thing.x + thing.y, `${thing.id} has no position`).toBeGreaterThan(0.1);
    }
  });

  it.each(ALL)('$name: the first two agents of a two-building pod stand far enough apart that their name cards do not touch', ({ map }) => {
    const card = 147;   // a card's width in map pixels, on a 1600-wide window
    const near: string[] = [];
    for (const d of ['nw', 'sw', 'se']) {
      const first = [...new Map(map.plate.sites.filter((s) => s.district === d).map((s) => [s.at, s] as const).reverse()).values()];
      expect(first).toHaveLength(2);
      if (Math.abs(first[0].x - first[1].x) * 1344 < card && Math.abs(first[0].y - first[1].y) * 752 < 110) near.push(`${d}: ${first.map((s) => s.id).join('/')}`);
    }
    expect(near).toEqual([]);
  });

  it('six projects fit one sector of the ruin; the other maps start a second sector at five', () => {
    const projects = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, color: '#fff', primaryRepo: `/r/${i}`, cartridges: [], createdAt: `2026-01-0${i + 1}` }));
    for (const { map, name } of ALL) {
      expect(planSectors(projects, map.plate).length, name).toBe(map.id === 'ruin' ? 1 : 2);
    }
  });
});

describe('which map is on screen (resolveMap)', () => {
  const maps = MAPS_BY_THEME.scifi;
  const open = new Set(['city', 'ruin']);
  const none = new Set<string>();
  const cases = [
    { name: 'nothing stored → home', pick: null, unlocked: none, want: 'base' },
    { name: 'an unknown id → home', pick: 'nowhere', unlocked: open, want: 'base' },
    { name: 'a stored map that is unlocked → that map', pick: 'ruin', unlocked: open, want: 'ruin' },
    { name: 'the other unlocked map → that map', pick: 'city', unlocked: open, want: 'city' },
    { name: 'a stored map that is locked → home: a locked map is never shown', pick: 'ruin', unlocked: none, want: 'base' },
    { name: 'another stored locked map → home', pick: 'city', unlocked: none, want: 'base' },
    { name: 'a stored map still locked while others are open → home', pick: 'ice', unlocked: open, want: 'base' },
    { name: 'a retired map → home', pick: 'sky', unlocked: open, want: 'base' },
    { name: 'home stored → home', pick: 'base', unlocked: open, want: 'base' },
  ];
  it.each(cases)('$name', ({ pick, unlocked, want }) => {
    expect(resolveMap(maps, pick, unlocked).id).toBe(want);
  });
});
