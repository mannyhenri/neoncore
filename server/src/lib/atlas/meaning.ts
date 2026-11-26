/**
 * MEANING RUNS — estimate, confirm, run, submit (docs/codeatlas-meaning/plan.md; the wire contract is
 * the header of acceptance/codeatlas-meaning/helpers.ts).
 *
 *   estimate ─▶ pending items (missing or stale summaries), counts, tokens, minutes. Starts nothing.
 *   cancel   ─▶ that estimate can never run.
 *   run      ─▶ re-reads what is pending NOW, plans bottom-up batches, and for each batch:
 *
 *       build prompt (repo text + child summaries in <repo-data>) ─▶ tokens
 *       tokensUsed + tokens > cap ? ─── yes ─▶ stop: 'stopped' / 'cap' / "<n> items left"
 *       send ─▶ wait for neoncore_submit_atlas_meaning (BATCH_TIMEOUT) ─ none ─▶ 'failed' / 'timeout'
 *       submit validated (exactly this batch's items, four non-empty texts) ─▶ stored with the
 *       hash the item had when the run began ─▶ next batch
 *
 *     The cartridge is started only when the first batch fits, through withCartridge, so it is
 *     stopped exactly once however the run ends. Nothing pending → 'done' with no cartridge.
 *   Every summary already submitted is kept, whatever stops the run. One run per map at a time.
 *   The end of a run is announced on the socket as atlas_meaning_updated {mapId, stale, run}.
 */
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { tokenCap } from './meaning-settings.js';
import { getIO } from '../../ws.js';
import { getMap, type AtlasMap } from './store.js';
import { atlasSpec, withCartridge } from './cartridges.js';
import { meaningBatchPrompt, type ChildSummary } from './prompt.js';
import { planBatches, estimateRun, type PlannedBatch } from './meaning-plan.js';
import { itemKey, type Item, type SummaryText } from './meaning-types.js';
import { fromAtlas, idsInMap, meaningEngine, MeaningError, meaningMap, meaningRetention, OLD_ATLAS, registerSweep, sweepMeaningMemory, type Concept, type EngineMeaning, type StoredSummary } from './meaning-access.js';

// Re-exported: routes and tests reach the shared access through the run module as before.
export { idsInMap, meaningEngine, MeaningError, meaningMap, setMeaningRetention } from './meaning-access.js';

// ── settings and timeouts ────────────────────────────────────────────────────────────────────
export { DEFAULT_TOKEN_CAP, tokenCap } from './meaning-settings.js';
const DEFAULT_TIMEOUTS = { batchMs: 10 * 60_000 };
let timeouts = { ...DEFAULT_TIMEOUTS };
/** Tests shorten the wait for a batch; null restores the default (10 minutes). */
export function setMeaningTimeouts(t: Partial<typeof DEFAULT_TIMEOUTS> | null): void { timeouts = { ...DEFAULT_TIMEOUTS, ...(t ?? {}) }; }

// ── estimates ────────────────────────────────────────────────────────────────────────────────
export interface Estimate {
  id: string; mapId: string;
  items: { functions: number; files: number; folders: number; repository: number };
  pending: Item[]; estimatedTokens: number; estimatedMinutes: number; tokenCap: number;
}
const estimates = new Map<string, { mapId: string; state: 'open' | 'cancelled'; at: number }>();

/** Drop old estimates and ended runs (review P2: nothing is kept in memory forever). */
registerSweep((now) => {
  const keep = meaningRetention();
  for (const [id, e] of estimates) if (now - e.at >= keep) estimates.delete(id);
  for (const [id, r] of runs) if (r.endedAt !== undefined && now - r.endedAt >= keep) runs.delete(id);
});
/** What the meaning layer holds in memory right now (for tests and diagnostics). */
export function meaningMemory(): { estimates: number; runs: number } { return { estimates: estimates.size, runs: runs.size }; }

const fileChars = (repo: string, files: string[]) =>
  new Map(files.map((f) => { let n = 0; try { n = fs.statSync(path.join(repo, f)).size; } catch { /* gone: 0 */ } return [f, n]; }));
const filesOf = (items: Item[]) => [...new Set(items.filter((i) => i.level === 'file' || i.level === 'function').map((i) => i.id.split('#')[0]))];

export async function estimate(mapId: string): Promise<Estimate> {
  const { map, repo } = meaningMap(mapId);
  const engine = await meaningEngine();
  const state = fromAtlas(() => engine.meaningState(map.atlasFile, engine.meaningFileOf(map.atlasFile)));
  const all = state.current.map((c) => c.item);
  const pending = state.pending.map((p) => ({ level: p.level, id: p.id }));
  const e = estimateRun({ all, pending, fileChars: fileChars(repo, filesOf(pending)) });
  const id = randomUUID();
  sweepMeaningMemory();
  estimates.set(id, { mapId, state: 'open', at: Date.now() });
  return { id, mapId, items: e.items, pending, estimatedTokens: e.estimatedTokens, estimatedMinutes: e.estimatedMinutes, tokenCap: tokenCap() };
}

export function cancelEstimate(mapId: string, estimateId: string): void {
  const e = estimates.get(estimateId);
  if (!e || e.mapId !== mapId) throw new MeaningError(404, 'no such estimate for this map');
  if (e.state === 'open') e.state = 'cancelled';
}

// ── runs ─────────────────────────────────────────────────────────────────────────────────────
export interface MeaningRun {
  id: string; mapId: string; status: 'running' | 'done' | 'stopped' | 'failed';
  stopReason: 'cap' | 'timeout' | 'failed' | null;
  itemsTotal: number; itemsDone: number; itemsLeft: number; tokensUsed: number; tokenCap: number; message: string;
}
interface Waiting { batchId: string; items: (Item & { hash: string })[]; withConcepts: boolean; resolve: () => void; reject: (err: Error) => void }
interface LiveRun {
  run: MeaningRun; map: AtlasMap; waiting: Waiting | null; done: Promise<MeaningRun>; removed: boolean; endedAt?: number;
  /** The map's summaries, read ONCE per run and kept up to date by each accepted batch (review P2). */
  known: Map<string, StoredSummary> | null;
}
const runs = new Map<string, LiveRun>();
const runningByMap = new Map<string, string>();

export function getRun(mapId: string, runId: string): MeaningRun {
  const r = runs.get(runId);
  if (!r || r.run.mapId !== mapId) throw new MeaningError(404, 'no such run for this map');
  return { ...r.run };
}

class Stop extends Error { constructor(public reason: 'cap' | 'timeout', message: string) { super(message); } }

/** Confirm an estimate: the run starts now; the promise settles when it ends. */
export async function startRun(mapId: string, estimateId: unknown): Promise<{ run: MeaningRun; done: Promise<MeaningRun> }> {
  if (typeof estimateId !== 'string' || !estimateId) throw new MeaningError(400, 'estimateId is required: ask for an estimate first');
  const { map, repo } = meaningMap(mapId);
  const e = estimates.get(estimateId);
  if (!e || e.mapId !== mapId) throw new MeaningError(409, 'that estimate is not for this map, already ran or has expired — ask for a new one');
  if (e.state !== 'open') throw new MeaningError(409, 'that estimate was cancelled');
  if (runningByMap.has(mapId)) throw new MeaningError(409, 'a meaning run is already going for this map');
  estimates.delete(estimateId); // an estimate runs once: drop it now
  sweepMeaningMemory();

  const engine = await meaningEngine();
  const meaningFile = engine.meaningFileOf(map.atlasFile);
  const { pending, current } = fromAtlas(() => engine.meaningState(map.atlasFile, meaningFile));
  const all = current.map((c) => c.item);
  const batches = planBatches({ all, pending, fileChars: fileChars(repo, filesOf(pending)) });
  const hashOf = new Map(pending.map((p) => [itemKey(p), p.hash]));
  // The content hash the map recorded for each file: what a summary is stored against.
  const mappedHash = new Map(current.filter((c) => c.item.level === 'file').map((c) => [c.item.id, c.hash]));

  const run: MeaningRun = {
    id: randomUUID(), mapId, status: 'running', stopReason: null,
    itemsTotal: pending.length, itemsDone: 0, itemsLeft: pending.length, tokensUsed: 0, tokenCap: tokenCap(), message: '',
  };
  const live: LiveRun = { run, map, waiting: null, done: Promise.resolve(run), removed: false, known: null };
  runs.set(run.id, live);
  runningByMap.set(mapId, run.id);

  const known = () => {
    if (!live.known) {
      const store = engine.openMeaning(meaningFile);
      try { live.known = new Map(store.summaries().map((s) => [itemKey(s), s])); } finally { store.close(); }
    }
    return live.known;
  };
  const prompt = (n: number) => buildBatchPrompt({ runId: run.id, repo, known: known(), mappedHash, hashOf }, batches[n]);
  const fits = (tokens: number) => run.tokensUsed + tokens <= run.tokenCap;
  const stopForCap = () => { throw new Stop('cap', `${run.itemsLeft} items left — the per-run token cap (${run.tokenCap.toLocaleString('en-US')} tokens) was reached`); };

  // Runs live in memory only: the server log is their trail (review P2).
  console.log(`[atlas] meaning run ${run.id} start on map ${mapId}: ${run.itemsTotal} items in ${batches.length} batches, cap ${run.tokenCap} tokens`);
  const work = async () => {
    if (!batches.length) { run.message = 'Nothing to explain: every summary is up to date.'; return; }
    let next = prompt(0);
    if (!fits(next.tokens)) stopForCap();
    await withCartridge(atlasSpec('meaning', mapId, repo), async (send) => {
      for (let n = 0; n < batches.length; n++) {
        if (live.removed) throw new Error(MAP_REMOVED);
        if (n > 0) { next = prompt(n); if (!fits(next.tokens)) stopForCap(); }
        const current = next;
        let timer: NodeJS.Timeout | undefined;
        const answered = new Promise<void>((resolve, reject) => {
          live.waiting = { batchId: current.batchId, items: current.items, withConcepts: current.withConcepts, resolve, reject };
          timer = setTimeout(() => reject(new Stop('timeout', `the cartridge did not answer a batch within ${Math.round(timeouts.batchMs / 1000)} s — ${run.itemsLeft} items left`)), timeouts.batchMs);
        });
        answered.catch(() => undefined); // observed below; never an unhandled rejection
        run.tokensUsed += current.tokens; // sent is spent
        try {
          await send(current.prompt);
          await answered;
        } finally {
          clearTimeout(timer);
          live.waiting = null;
        }
        run.itemsDone += current.items.length;
        run.itemsLeft = run.itemsTotal - run.itemsDone;
      }
    });
    run.message = `Explained ${run.itemsDone} items.`;
  };

  live.done = work().then(
    () => { run.status = 'done'; },
    (err) => {
      if (err instanceof Stop && err.reason === 'cap') { run.status = 'stopped'; run.stopReason = 'cap'; }
      else if (err instanceof Stop) { run.status = 'failed'; run.stopReason = 'timeout'; }
      else { run.status = 'failed'; run.stopReason = 'failed'; }
      run.message = err instanceof Error ? err.message : String(err);
    },
  ).then(async () => {
    live.waiting = null;
    run.itemsLeft = run.itemsTotal - run.itemsDone;
    runningByMap.delete(mapId);
    live.endedAt = Date.now();
    console.log(`[atlas] meaning run ${run.id} ${run.status}${run.stopReason ? `/${run.stopReason}` : ''} on map ${mapId}: ${run.itemsDone}/${run.itemsTotal} items, ${run.tokensUsed} tokens — ${run.message}`);
    await announce(map, run);
    return { ...run };
  });
  return { run: { ...run }, done: live.done };
}

/**
 * One batch's prompt: the source of its files (each checked against the map's hash) and the stored
 * summaries of its folders' and repository's children, with the hash each item is stored against.
 */
function buildBatchPrompt(
  ctx: { runId: string; repo: string; known: Map<string, StoredSummary>; mappedHash: Map<string, string>; hashOf: Map<string, string> },
  b: PlannedBatch,
) {
  const children: ChildSummary[] = b.children.flatMap((k) => {
    const s = ctx.known.get(k);
    return s ? [{ level: s.level, id: s.id, summary: { purpose: s.purpose, inputsOutputs: s.inputsOutputs, sideEffects: s.sideEffects, surprises: s.surprises } }] : [];
  });
  const files = b.files.map((f) => ({ path: f, text: quotedSource(ctx.repo, f, ctx.mappedHash.get(f)) }));
  const batchId = randomUUID();
  const withConcepts = b.items.some((i) => i.level === 'repository');
  const built = meaningBatchPrompt({ runId: ctx.runId, batchId, items: b.items, files, children, withConcepts });
  return { ...built, batchId, withConcepts, items: b.items.map((i) => ({ ...i, hash: ctx.hashOf.get(itemKey(i))! })) };
}

/**
 * A file's source exactly as the map recorded it (review P1, provenance). Its summary is stored with
 * the map's hash, so the quoted bytes must BE those bytes: a file edited or removed since the map was
 * built stops the run — a summary is never written for code other than the code it is stored against.
 */
function quotedSource(repo: string, file: string, mapped: string | undefined): string {
  let text: string;
  try { text = fs.readFileSync(path.join(repo, file), 'utf8'); } catch {
    throw new Error(`${file} is missing — it changed since the map was built. Refresh the map, then Explain again.`);
  }
  if (createHash('sha256').update(text).digest('hex') !== mapped) {
    throw new Error(`${file} changed since the map was built — Refresh the map, then Explain again.`);
  }
  return text;
}

// ── the meaning state, cached (review P2) ────────────────────────────────────────────────────
// Computing it reads every hash and every summary (≈130 ms at 5,000 files). It changes only when the
// atlas is rebuilt (its mtime/size change — store.ts renames a new atlas over the old) or when this
// server writes the sidecar (the only writer): so it is cached per map on exactly those two facts.
type MeaningStateResult = ReturnType<EngineMeaning['meaningState']>;
const stateCache = new Map<string, { stamp: string; state: MeaningStateResult }>();
const sidecarWrites = new Map<string, number>();
async function cachedState(map: AtlasMap): Promise<MeaningStateResult> {
  const engine = await meaningEngine();
  const st = fs.statSync(map.atlasFile);
  const stamp = `${st.mtimeMs}:${st.size}:${sidecarWrites.get(map.id) ?? 0}`;
  const hit = stateCache.get(map.id);
  if (hit?.stamp === stamp) return hit.state;
  const state = fromAtlas(() => engine.meaningState(map.atlasFile, engine.meaningFileOf(map.atlasFile)));
  stateCache.set(map.id, { stamp, state });
  return state;
}

async function announce(map: AtlasMap, run?: MeaningRun): Promise<void> {
  let stale = 0;
  try {
    const engine = await meaningEngine();
    // A map never explained has no summaries to be stale: nothing to compute.
    if (fs.existsSync(engine.meaningFileOf(map.atlasFile))) stale = (await cachedState(map)).stale;
  } catch { /* the map went away */ }
  try { getIO().emit('atlas_meaning_updated', { mapId: map.id, stale, ...(run ? { run: { ...run } } : {}) }); } catch { /* no socket server (tests, tools) */ }
}

// ── submissions (neoncore_submit_atlas_meaning) ──────────────────────────────────────────────
const TEXT_FIELDS = ['purpose', 'inputsOutputs', 'sideEffects', 'surprises'] as const;
export const MAX_SUMMARY_FIELD = 2000;

export async function submitBatch(body: Record<string, unknown>): Promise<{ accepted: number; concepts: number }> {
  const live = runs.get(String(body?.runId ?? ''));
  if (!live) throw new MeaningError(404, 'no such meaning run');
  if (live.run.status !== 'running' || !live.waiting) throw new MeaningError(409, 'that run is not waiting for a batch');
  const w = live.waiting;
  if (body.batchId !== w.batchId) throw new MeaningError(409, 'that is not the batch this run is waiting for');

  const summaries = Array.isArray(body.summaries) ? body.summaries as Record<string, unknown>[] : null;
  if (!summaries) throw new MeaningError(400, 'summaries must be a list');
  const want = new Map(w.items.map((i) => [itemKey(i), i]));
  const seen = new Set<string>();
  const rows: (Item & SummaryText & { hash: string; runId: string })[] = [];
  for (const s of summaries) {
    const key = `${s?.level} ${s?.id}`;
    const item = want.get(key);
    if (!item) throw new MeaningError(400, `${key} is not an item of this batch`);
    if (seen.has(key)) throw new MeaningError(400, `${key} is listed twice`);
    seen.add(key);
    for (const f of TEXT_FIELDS) {
      const v = s[f];
      if (typeof v !== 'string' || !v.trim()) throw new MeaningError(400, `${key}: ${f} must be a non-empty text`);
      if (v.length > MAX_SUMMARY_FIELD) throw new MeaningError(400, `${key}: ${f} is longer than ${MAX_SUMMARY_FIELD} characters`);
    }
    rows.push({ level: item.level, id: item.id, purpose: String(s.purpose), inputsOutputs: String(s.inputsOutputs), sideEffects: String(s.sideEffects), surprises: String(s.surprises), hash: item.hash, runId: live.run.id });
  }
  const missing = [...want.keys()].filter((k) => !seen.has(k));
  if (missing.length) throw new MeaningError(400, `summaries missing for: ${missing.join(', ')}`);

  if (body.concepts !== undefined && !w.withConcepts) throw new MeaningError(400, 'concepts come with the repository batch only');
  // Required on the repository batch (review P1): once the repository is summarized it is no longer
  // pending, so concepts left out here would never be written by a later run.
  if (w.withConcepts && !Array.isArray(body.concepts)) throw new MeaningError(400, 'the repository batch must include concepts: a list of {name, meaning, links} — an empty list when the code has none');
  const engine = await meaningEngine();
  let concepts: Concept[] | null = null;
  if (body.concepts !== undefined) concepts = checkConcepts(body.concepts, await idsInMap(live.map.atlasFile));
  // Checked again after the awaits: a map removed meanwhile must not get its sidecar back.
  if (live.removed || live.waiting !== w) throw new MeaningError(409, 'that run ended while the batch was being checked');
  const store = engine.openMeaning(engine.meaningFileOf(live.map.atlasFile));
  try {
    store.upsert(rows);
    if (concepts) store.setConcepts(concepts, live.run.id);
  } finally { store.close(); }
  for (const r of rows) live.known?.set(itemKey(r), { ...r }); // later batches quote these without re-reading
  sidecarWrites.set(live.map.id, (sidecarWrites.get(live.map.id) ?? 0) + 1); // the cached state is out of date
  w.resolve();
  return { accepted: rows.length, concepts: concepts?.length ?? 0 };
}

export const CONCEPT_LIMITS = { count: 50, name: 80, meaning: 300, links: 30 };

/**
 * Concepts as submitted (repository batch only). Over a limit, unnamed or named twice (any case) →
 * refused whole; each link is kept only when it is a file or symbol id of the map, once.
 */
function checkConcepts(raw: unknown, inMap: Set<string>): Concept[] {
  if (!Array.isArray(raw)) throw new MeaningError(400, 'concepts must be a list');
  if (raw.length > CONCEPT_LIMITS.count) throw new MeaningError(400, `at most ${CONCEPT_LIMITS.count} concepts`);
  const names = new Set<string>();
  return raw.map((c: Record<string, unknown>, i) => {
    const at = `concept ${i + 1}`;
    if (typeof c?.name !== 'string' || !c.name.trim()) throw new MeaningError(400, `${at}: name must be a non-empty text`);
    const name = c.name.trim();
    if (name.length > CONCEPT_LIMITS.name) throw new MeaningError(400, `${at}: a name is at most ${CONCEPT_LIMITS.name} characters`);
    if (names.has(name.toLowerCase())) throw new MeaningError(400, `${at}: "${name}" is named twice`);
    names.add(name.toLowerCase());
    if (typeof c.meaning !== 'string') throw new MeaningError(400, `${at}: meaning must be a text`);
    if (c.meaning.length > CONCEPT_LIMITS.meaning) throw new MeaningError(400, `${at}: a meaning is at most ${CONCEPT_LIMITS.meaning} characters`);
    if (c.links !== undefined && !Array.isArray(c.links)) throw new MeaningError(400, `${at}: links must be a list`);
    const raw = (c.links ?? []) as unknown[];
    if (raw.length > CONCEPT_LIMITS.links) throw new MeaningError(400, `${at}: at most ${CONCEPT_LIMITS.links} links`);
    const links = raw.filter((l): l is string => typeof l === 'string' && inMap.has(l));
    return { name, meaning: c.meaning, links: [...new Set(links)] };
  });
}

const MAP_REMOVED = 'the map was removed';

/**
 * The map is being removed: its run (if any) ends now — the batch it waits for is failed, no further
 * batch is sent, the cartridge is stopped — and this settles once it has, so the caller can delete
 * the map's files with nothing left that could write them again.
 */
export async function endMeaningFor(mapId: string): Promise<void> {
  stateCache.delete(mapId); sidecarWrites.delete(mapId);
  const runId = runningByMap.get(mapId);
  const live = runId ? runs.get(runId) : undefined;
  if (!live) return;
  live.removed = true;
  live.waiting?.reject(new Error(MAP_REMOVED));
  await live.done.catch(() => undefined);
}

// ── what the Atlas shows ─────────────────────────────────────────────────────────────────────
export async function meaningOf(mapId: string): Promise<{ mapId: string; summaries: (Item & SummaryText & { stale: boolean })[]; concepts: Concept[]; stale: number; staleItems: Item[]; run?: MeaningRun }> {
  const map = getMap(mapId);
  if (!map) throw new MeaningError(404, 'no such map');
  if (map.status !== 'ready' || !fs.existsSync(map.atlasFile)) return { mapId, summaries: [], concepts: [], stale: 0, staleItems: [] };
  let s: MeaningStateResult;
  try { s = await cachedState(map); } catch (err) {
    // Built by an older CodeAtlas: no meaning to show until it is mapped again (Explain says so).
    if (err instanceof MeaningError && err.message === OLD_ATLAS) return { mapId, summaries: [], concepts: [], stale: 0, staleItems: [] };
    throw err;
  }
  // The run in progress, if any (review P2): a reloaded or second dashboard picks up its progress.
  const runId = runningByMap.get(mapId);
  const running = runId ? runs.get(runId)?.run : undefined;
  return { mapId, summaries: s.summaries, concepts: s.concepts, stale: s.stale, staleItems: s.staleItems, ...(running ? { run: { ...running } } : {}) };
}

/** A map was refreshed: tell the Atlas its stale count. Nothing runs. */
export async function announceMeaning(mapId: string): Promise<void> {
  const map = getMap(mapId);
  if (map && map.status === 'ready') await announce(map);
}
