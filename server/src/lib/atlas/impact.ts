/**
 * CHANGE IMPACT — the one service every surface calls (docs/codeatlas-impact/plan.md D1, D8): the atlas
 * routes, the MCP tool neoncore_atlas_impact (through POST /api/atlas/impact) and the Plan-stage section.
 *   the map   by id, or by repo path (created when there is none — createMap reuses by source). A map
 *             that is not ready, whose atlas file is gone, or whose builtFrom commit is not the repo's
 *             HEAD is (re)mapped first through startMap, which joins a job already running: one repo is
 *             never mapped twice at once. A dirty working tree alone never triggers a re-map (D4).
 *   the wait  at most IMPACT_MAP_WAIT_MS — below the 240 s a cartridge's MCP call waits — then 503
 *             "still mapping — ask again" (the job keeps going).
 *   the rest  the engine (packages/codeatlas): resolveChange → computeImpact, plus the `map` block.
 * Read-only: git reads only, through the engine; nothing in the repo is run or written.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { checkSource, createMap, getMap, type AtlasMap } from './store.js';
import { jobFor, REPO_ROOT } from './jobs.js';
import { localRepoOf } from './sources.js';
import { startMap } from './start.js';

// ── the engine, reached like meaning-access.ts reaches it (src under tsx, dist when built) ──────
type ChangeInput = { symbol: string } | { file: string } | { workingTree: true } | { range: string } | { diff: string };
export interface ImpactCore {
  changed: string[];
  affected: { id: string; distance: number; path: string[] }[];
  alsoCheck: { file: string; together: number }[];
  risk: { score: number; band: 'Low' | 'Medium' | 'High'; coverage: 'known' | 'unknown'; summary: string; breakdown: { factor: string; points: number; detail: string }[] };
  retest: { file: string; why: 'graph' | 'history' | 'both' }[];
  warnings: string[];
}
export interface ImpactResult extends ImpactCore { map: { id: string; madeAt: string; commit: string | null } }
interface ImpactEngine {
  resolveChange(atlas: string, repo: string, input: ChangeInput): Promise<{ changed: string[]; warnings: string[] }>;
  computeImpact(atlas: string, repo: string, changed: string[]): Promise<ImpactCore>;
  ImpactInputError: new (message: string) => Error;
  MAX_DIFF_BYTES: number;
  gitRead(cwd: string, args: string[]): Promise<string>;
  readImpactGraph(atlas: string): { files: { path: string }[]; symbols: { id: string; name: string }[] };
}
let engineP: Promise<ImpactEngine> | null = null;
function impactEngine(): Promise<ImpactEngine> {
  const pkg = path.join(REPO_ROOT, 'packages', 'codeatlas');
  const fromSource = fileURLToPath(import.meta.url).endsWith('.ts');
  const file = (name: string) => (fromSource ? path.join(pkg, 'src', `${name}.ts`) : path.join(pkg, 'dist', `${name}.js`));
  return (engineP ??= Promise.all(['impact', 'impact-diff', 'files', 'store'].map((n) => import(pathToFileURL(file(n)).href)))
    .then(([impact, diff, files, store]) => ({
      computeImpact: impact.computeImpact, resolveChange: diff.resolveChange, ImpactInputError: diff.ImpactInputError,
      MAX_DIFF_BYTES: diff.MAX_DIFF_BYTES, gitRead: files.gitRead, readImpactGraph: store.readImpactGraph,
    })));
}

// ── errors the routes turn into statuses ─────────────────────────────────────────────────────
export class ImpactError extends Error { constructor(public status: number, message: string) { super(message); } }
/** The HTTP status for an error from impactFor: its own, 400 for a bad change input, else 500. */
export async function impactStatus(err: unknown): Promise<number> {
  if (err instanceof ImpactError) return err.status;
  const e = await impactEngine();
  return err instanceof e.ImpactInputError ? 400 : 500;
}

/** How long a caller waits for a map to be made or refreshed before "still mapping". */
export const IMPACT_MAP_WAIT_MS = 200_000;
let mapWaitMs = IMPACT_MAP_WAIT_MS;
/** Tests: a shorter wait; null restores the default. */
export function setImpactMapWait(ms: number | null): void { mapWaitMs = ms ?? IMPACT_MAP_WAIT_MS; }

const KEYS = ['symbol', 'file', 'workingTree', 'range', 'diff'] as const;
/** The change input of a request body: its change keys only (repoPath / mapId are not part of it). */
function changeOf(body: Record<string, unknown>): ChangeInput {
  const out: Record<string, unknown> = {};
  for (const k of KEYS) if (k in body) out[k] = body[k];
  return out as ChangeInput;
}

async function headOf(repo: string): Promise<string | null> {
  try { return (await (await impactEngine()).gitRead(repo, ['rev-parse', 'HEAD'])).trim() || null; } catch { return null; }
}

/** The map, ready, built from the repo's HEAD — mapping or refreshing it first, within the wait. */
async function readyMap(target: { mapId: string } | { repoPath: string }): Promise<{ map: AtlasMap; repo: string }> {
  let map: AtlasMap | null;
  if ('mapId' in target) map = getMap(target.mapId);
  else {
    try { map = createMap(checkSource({ kind: 'path', path: target.repoPath })); } catch (err) { throw new ImpactError(400, (err as Error).message); }
  }
  if (!map) throw new ImpactError(404, 'no such map');
  const repo = localRepoOf(map);
  if (!repo) throw new ImpactError(409, 'this map\'s repo is on another machine: impact needs the code here');
  const head = map.source.kind === 'path' ? await headOf(repo) : null;
  const behind = map.status !== 'ready' || !fs.existsSync(map.atlasFile) || (head !== null && map.builtFrom?.commit !== head);
  if (behind) {
    const job = jobFor(map.id) ?? startMap(map);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), mapWaitMs); });
    const done = await Promise.race([job.then((m) => m, () => null), timeout]);
    clearTimeout(timer);
    if (done === 'timeout') throw new ImpactError(503, 'still mapping this repo — ask again in a moment');
    map = getMap(map.id);
    if (!map) throw new ImpactError(404, 'the map was removed');
  }
  if (map.status !== 'ready') throw new ImpactError(409, `the map is ${map.status}${map.error ? `: ${map.error}` : ''}`);
  return { map, repo };
}

/** What a change affects, for a map (by id) or a repo (by path) — the result every surface returns. */
export async function impactFor(target: { mapId: string } | { repoPath: string }, body: Record<string, unknown>): Promise<ImpactResult> {
  const e = await impactEngine();
  if (typeof body.diff === 'string' && Buffer.byteLength(body.diff) > e.MAX_DIFF_BYTES) throw new ImpactError(413, `the diff is over ${e.MAX_DIFF_BYTES} bytes`);
  const { map, repo } = await readyMap(target);
  const { changed, warnings } = await e.resolveChange(map.atlasFile, repo, changeOf(body));
  const core = await e.computeImpact(map.atlasFile, repo, changed);
  return { ...core, warnings: [...warnings, ...core.warnings], map: { id: map.id, madeAt: map.updatedAt, commit: map.builtFrom?.commit ?? null } };
}

/** The target of POST /api/atlas/impact: a repo path or a map id. */
export function targetOf(body: Record<string, unknown>): { mapId: string } | { repoPath: string } {
  if (typeof body.mapId === 'string' && body.mapId) return { mapId: body.mapId };
  if (typeof body.repoPath === 'string' && body.repoPath) return { repoPath: body.repoPath };
  throw new ImpactError(400, 'give repoPath (the repo\'s folder) or mapId');
}

// ── for the Plan stage (lib/atlas/impact-brief.ts): the map of a repo, its names, and the impact of several items ──
/** The ready map of a repo folder — mapped or refreshed first, within the wait (as impactFor). */
export async function readyMapOf(repoPath: string): Promise<{ map: AtlasMap; repo: string }> {
  return readyMap({ repoPath });
}
/** Every file path and symbol (id, name) of a map. */
export async function namesOfMap(map: AtlasMap): Promise<{ files: string[]; symbols: { id: string; name: string }[] }> {
  const g = (await impactEngine()).readImpactGraph(map.atlasFile);
  return { files: g.files.map((f) => f.path), symbols: g.symbols.map((s) => ({ id: s.id, name: s.name })) };
}
/** The impact of several changed items at once (they come from the map, so nothing to resolve). */
export async function impactOfItems(map: AtlasMap, repo: string, changed: string[]): Promise<ImpactResult> {
  const core = await (await impactEngine()).computeImpact(map.atlasFile, repo, changed);
  return { ...core, map: { id: map.id, madeAt: map.updatedAt, commit: map.builtFrom?.commit ?? null } };
}
