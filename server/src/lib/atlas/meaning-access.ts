/**
 * SHARED ACCESS for the meaning layer (docs/codeatlas-meaning/plan.md): the codeatlas meaning store
 * (reached by dynamic import, like starmap.ts reaches the atlas store), the map checks every route
 * makes, the errors the routes turn into statuses, and the ONE map-id check used by both Ask
 * citations and concept links. meaning.ts (runs) and ask.ts (questions) both build on it; neither
 * depends on the other.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { getMap, type AtlasMap } from './store.js';
import { REPO_ROOT } from './jobs.js';
import { localRepoOf } from './sources.js';
import type { Item, SummaryText } from './meaning-types.js';

// ── the codeatlas meaning store, reached like starmap.ts reaches the atlas store ─────────────
export interface StoredSummary extends Item, SummaryText { hash: string }
export interface Concept { name: string; meaning: string; links: string[] }
export interface EngineMeaning {
  meaningFileOf(atlasFile: string): string;
  currentItems(atlasFile: string): { item: Item; hash: string }[];
  meaningState(atlasFile: string, meaningFile: string): {
    summaries: (Item & SummaryText & { stale: boolean })[]; concepts: Concept[]; stale: number; staleItems: Item[]; pending: (Item & { hash: string })[];
    current: { item: Item; hash: string }[];
  };
  openMeaning(meaningFile: string): {
    summaries(): StoredSummary[];
    upsert(rows: (Item & SummaryText & { hash: string; runId: string })[]): void;
    setConcepts(c: Concept[], runId: string): void;
    close(): void;
  };
  readHashes(atlasFile: string): { files: { path: string }[]; symbols: { id: string }[] };
}
let engineP: Promise<EngineMeaning> | null = null;
export function meaningEngine(): Promise<EngineMeaning> {
  const pkg = path.join(REPO_ROOT, 'packages', 'codeatlas');
  const fromSource = fileURLToPath(import.meta.url).endsWith('.ts');
  const file = (name: string) => (fromSource ? path.join(pkg, 'src', `${name}.ts`) : path.join(pkg, 'dist', `${name}.js`));
  return (engineP ??= Promise.all([import(pathToFileURL(file('meaning-store')).href), import(pathToFileURL(file('store')).href)])
    .then(([m, s]) => ({ ...m, readHashes: s.readHashes }) as EngineMeaning));
}

// ── errors the routes turn into statuses ─────────────────────────────────────────────────────
export class MeaningError extends Error { constructor(public status: number, message: string) { super(message); } }

/** The map, ready and on this machine — or why not. */
export function meaningMap(mapId: string): { map: AtlasMap; repo: string } {
  const map = getMap(mapId);
  if (!map) throw new MeaningError(404, 'no such map');
  if (map.status !== 'ready') throw new MeaningError(409, `the map is ${map.status}, not ready`);
  const repo = localRepoOf(map);
  if (!repo) throw new MeaningError(409, 'this map\'s repo is on another machine: explaining it needs the code here');
  if (!fs.existsSync(map.atlasFile)) throw new MeaningError(409, 'the atlas file is missing — Refresh to map it again');
  return { map, repo };
}

/**
 * The ids a cartridge may point at: every file id and symbol id of the map. ONE check for both Ask
 * citations (ask.ts) and concept links — a folder, the repository or anything invented is not one.
 */
export async function idsInMap(atlasFile: string): Promise<Set<string>> {
  const h = (await meaningEngine()).readHashes(atlasFile);
  return new Set([...h.files.map((f) => f.path), ...h.symbols.map((s) => s.id)]);
}

