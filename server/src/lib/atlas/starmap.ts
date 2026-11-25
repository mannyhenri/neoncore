/**
 * CODEATLAS 2 — THE STARMAP PAYLOAD (docs/codeatlas-starmap/plan.md; the locked shape is
 * acceptance/codeatlas-starmap/contract.ts). One ready map's atlas, read read-only, plus where each
 * star sits (layout.ts, kept in NeonCore's own database). The mapped repo is never opened: no git, no
 * fingerprint, no re-map. Paths, symbol names and author emails are data for the dashboard to show as text.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { REPO_ROOT } from './jobs.js';
import { layoutFor } from './layout.js';
import type { AtlasMap } from './store.js';

export interface StarmapFile {
  path: string; language: string; loc: number; complexity: number;
  commits: number; authors: number; mainAuthor: string | null; mainAuthorShare: number;
  firstSeen: number | null; lastChanged: number | null; fanIn: number; fanOut: number;
  x: number; y: number; r: number;
}
export interface StarmapSystem { path: string; parent: string | null; x: number; y: number; r: number }
export interface StarmapSymbol { id: string; file: string; name: string; kind: string; line: number; loc: number; complexity: number }
export interface StarmapEdge { from: string; to: string; kind: string; certainty: 'resolved' }
export interface StarmapPayload {
  mapId: string;
  builtFrom: { commit: string | null };
  files: StarmapFile[];
  systems: StarmapSystem[];
  symbols: StarmapSymbol[];
  edges: StarmapEdge[];
  unresolvedEdges: number;
  cycles: string[][];
  hotspots: { file: string; score: number }[];
  coupling: { a: string; b: string; together: number; support: number; hidden: boolean }[];
}

/** A map that cannot be drawn yet: the HTTP status and a reason the person can act on. */
export class StarmapUnavailable extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

interface EngineAtlas {
  builtFrom: { commit: string | null };
  files: Omit<StarmapFile, 'mainAuthor' | 'x' | 'y' | 'r'>[];
  symbols: StarmapSymbol[];
  edges: { from: string; to: string | null; kind: string; certainty: 'resolved' | 'unresolved' }[];
  cycles: string[][];
  hotspots: { file: string; score: number }[];
  hiddenCoupling: { a: string; b: string; support: number; together: number }[];
}
interface EngineStore {
  readAtlas(atlasPath: string): EngineAtlas;
  readOwnership(atlasPath: string): Map<string, { mainAuthor: string; share: number }>;
}

/** The codeatlas store module only (no parser): its source under tsx, its build under plain node. */
let store: Promise<EngineStore> | null = null;
function engineStore(): Promise<EngineStore> {
  const pkg = path.join(REPO_ROOT, 'packages', 'codeatlas');
  const file = fileURLToPath(import.meta.url).endsWith('.ts') ? path.join(pkg, 'src', 'store.ts') : path.join(pkg, 'dist', 'store.js');
  return (store ??= import(pathToFileURL(file).href) as Promise<EngineStore>);
}

export async function buildStarmap(map: AtlasMap): Promise<StarmapPayload> {
  if (map.status !== 'ready') throw new StarmapUnavailable(`the map is ${map.status}, not ready`);
  if (!fs.existsSync(map.atlasFile)) throw new StarmapUnavailable('the atlas file is missing — Refresh to map it again');
  const engine = await engineStore();
  let atlas: EngineAtlas; let owners: Map<string, { mainAuthor: string; share: number }>;
  try {
    atlas = engine.readAtlas(map.atlasFile);
    owners = engine.readOwnership(map.atlasFile);
  } catch (err) {
    throw new StarmapUnavailable(`the atlas cannot be read (${(err as Error).message}) — Refresh to map it again`);
  }
  const layout = layoutFor(map.id, atlas.files.map((f) => ({ path: f.path, loc: f.loc })));
  const files: StarmapFile[] = atlas.files.map((f) => {
    const at = layout.files.get(f.path)!;
    return {
      path: f.path, language: f.language, loc: f.loc, complexity: f.complexity,
      commits: f.commits, authors: f.authors, mainAuthor: owners.get(f.path)?.mainAuthor ?? null, mainAuthorShare: f.mainAuthorShare,
      firstSeen: f.firstSeen, lastChanged: f.lastChanged, fanIn: f.fanIn, fanOut: f.fanOut,
      x: at.x, y: at.y, r: at.r,
    };
  });
  const systems: StarmapSystem[] = [...layout.systems].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([p, s]) => ({ path: p, parent: s.parent, x: s.x, y: s.y, r: s.r }));
  return {
    mapId: map.id,
    builtFrom: { commit: atlas.builtFrom.commit },
    files,
    systems,
    symbols: atlas.symbols.map((s) => ({ id: s.id, file: s.file, name: s.name, kind: s.kind, line: s.line, loc: s.loc, complexity: s.complexity })),
    edges: atlas.edges.filter((e) => e.certainty === 'resolved' && e.to !== null).map((e) => ({ from: e.from, to: e.to!, kind: e.kind, certainty: 'resolved' as const })),
    unresolvedEdges: atlas.edges.filter((e) => e.certainty === 'unresolved').length,
    cycles: atlas.cycles,
    hotspots: atlas.hotspots,
    // The atlas keeps the hidden pairs (the ones a lens draws); coupling the code already explains is not stored.
    coupling: atlas.hiddenCoupling.map((c) => ({ a: c.a, b: c.b, together: c.together, support: c.support, hidden: true })),
  };
}
