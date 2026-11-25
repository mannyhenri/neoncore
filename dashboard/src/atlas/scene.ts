/**
 * The Atlas scene: one map's payload turned into what the renderer draws and the panels read
 * (docs/codeatlas-starmap/plan.md). Pure: stars sit where the server put them; planets are a file's
 * functions, classes and methods on rings around its star; hyperlanes are file-level import and call
 * links. Text from the mapped repo stays data here — the renderer draws it with fillText, React as text.
 */
import type { StarmapPayload } from '@neoncore/client';

export const PLANET_KINDS: ReadonlySet<string> = new Set(['function', 'class', 'method']);
export const HYPERLANE_KINDS: ReadonlySet<string> = new Set(['import', 'call']);

export interface Star { id: string; x: number; y: number; r: number; folder: string | null; loc: number }
export interface SceneSystem { id: string; parent: string | null; x: number; y: number; r: number; label: string }
export interface Planet { id: string; file: string; name: string; kind: string; x: number; y: number; r: number }
export interface Lane { from: string; to: string }

export interface Scene {
  payload: StarmapPayload;
  stars: Star[];
  starIndex: Map<string, number>;
  systems: SceneSystem[];
  maxStarR: number;
  planetsOf(file: string): Planet[];
  lanesOf(file: string): Lane[];
  dependsOn(file: string): Set<string>;
  usedBy(file: string): Set<string>;
  cycleFiles: Set<string>;
  cycleLanes: Lane[];
  hiddenPairs: { a: string; b: string }[];
}

const PLANET_R = 0.5;
export const fileOf = (id: string) => (id.includes('#') ? id.slice(0, id.indexOf('#')) : id);
const folderOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : null);

/** Planets on rings around their star, in source order: ring k at r + 1.2 + 1.4k, evenly spaced. */
function planetRings(star: Star, symbols: { id: string; name: string; kind: string }[]): Planet[] {
  const out: Planet[] = [];
  let i = 0; let ring = 0;
  while (i < symbols.length) {
    const orbit = star.r + 1.2 + ring * 1.4;
    const cap = Math.max(6, Math.floor((2 * Math.PI * orbit) / 1.6));
    const n = Math.min(cap, symbols.length - i);
    for (let k = 0; k < n; k++, i++) {
      const a = -Math.PI / 2 + ring * 0.37 + (2 * Math.PI * k) / n;
      const s = symbols[i];
      out.push({ id: s.id, file: star.id, name: s.name, kind: s.kind, x: star.x + orbit * Math.cos(a), y: star.y + orbit * Math.sin(a), r: PLANET_R });
    }
    ring++;
  }
  return out;
}

export function buildScene(payload: StarmapPayload): Scene {
  const stars: Star[] = payload.files.map((f) => ({ id: f.path, x: f.x, y: f.y, r: f.r, folder: folderOf(f.path), loc: f.loc }));
  const starIndex = new Map(stars.map((s, i) => [s.id, i]));
  const systems: SceneSystem[] = payload.systems.map((s) => ({ id: s.path, parent: s.parent, x: s.x, y: s.y, r: s.r, label: s.path.split('/').pop() ?? s.path }));

  const symbolsByFile = new Map<string, StarmapPayload['symbols']>();
  for (const s of [...payload.symbols].sort((a, b) => a.line - b.line || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!PLANET_KINDS.has(s.kind) || !starIndex.has(s.file)) continue;
    let list = symbolsByFile.get(s.file);
    if (!list) symbolsByFile.set(s.file, (list = []));
    list.push(s);
  }
  const planetCache = new Map<string, Planet[]>();
  const planetsOf = (file: string): Planet[] => {
    let p = planetCache.get(file);
    if (!p) {
      const i = starIndex.get(file);
      p = i === undefined ? [] : planetRings(stars[i], symbolsByFile.get(file) ?? []);
      planetCache.set(file, p);
    }
    return p;
  };

  const out = new Map<string, Set<string>>(); const into = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, v: string) => { let s = m.get(k); if (!s) m.set(k, (s = new Set())); s.add(v); };
  for (const e of payload.edges) {
    if (!HYPERLANE_KINDS.has(e.kind)) continue;
    const a = fileOf(e.from); const b = fileOf(e.to);
    if (a === b || !starIndex.has(a) || !starIndex.has(b)) continue;
    add(out, a, b); add(into, b, a);
  }
  const dependsOn = (file: string) => new Set(out.get(file) ?? []);
  const usedBy = (file: string) => new Set(into.get(file) ?? []);
  const lanesOf = (file: string): Lane[] => [
    ...[...(out.get(file) ?? [])].map((to) => ({ from: file, to })),
    ...[...(into.get(file) ?? [])].map((from) => ({ from, to: file })),
  ];

  const cycleFiles = new Set<string>();
  const cycleLanes: Lane[] = [];
  for (const cycle of payload.cycles) {
    const members = new Set(cycle);
    for (const f of cycle) { cycleFiles.add(f); for (const t of out.get(f) ?? []) if (members.has(t)) cycleLanes.push({ from: f, to: t }); }
  }

  return {
    payload, stars, starIndex, systems,
    maxStarR: stars.reduce((m, s) => Math.max(m, s.r), 0),
    planetsOf, lanesOf, dependsOn, usedBy, cycleFiles, cycleLanes,
    hiddenPairs: payload.coupling.filter((c) => c.hidden).map((c) => ({ a: c.a, b: c.b })),
  };
}
