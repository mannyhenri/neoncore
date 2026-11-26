/**
 * ASK — a question about a mapped repo, answered by a dedicated read-only cartridge with citations
 * the server checks (docs/codeatlas-meaning/plan.md; the wire contract is the header of
 * acceptance/codeatlas-meaning/helpers.ts).
 *
 *   POST /:id/ask {question} ─▶ Ask 'pending' ─▶ withCartridge(ask spec):
 *        send prompt (question + the map's summaries in <repo-data>) ─▶ wait ASK_TIMEOUT
 *        ◀── neoncore_submit_atlas_answer {askId, text, citations}
 *            kept = citations that are a file or symbol id of the map, in order, once
 *            none kept ─▶ evidence 'insufficient', text null (never shown as an answer)
 *   the cartridge is stopped (withCartridge) BEFORE the Ask is returned; no answer in time ─▶ 'failed'.
 *
 * Asks live in memory: answers are not cached and do not count against the meaning-run cap. One
 * answer per Ask; a second submit is refused.
 */
import { randomUUID } from 'crypto';
import { atlasSpec, withCartridge } from './cartridges.js';
import { askPrompt, type ChildSummary } from './prompt.js';
import { fromAtlas, idsInMap, meaningEngine, meaningMap, MeaningError, meaningRetention, registerSweep, sweepMeaningMemory } from './meaning-access.js';

export interface Ask {
  id: string; mapId: string; question: string; status: 'pending' | 'answered' | 'failed';
  evidence: 'cited' | 'insufficient' | null; text: string | null; citations: string[]; dropped: string[];
  summariesMissing: boolean; error?: string;
}

const DEFAULT_ASK_MS = 5 * 60_000;
let askMs = DEFAULT_ASK_MS;
/** Tests shorten the wait for an answer; null restores the default (5 minutes). */
export function setAskTimeout(ms: number | null): void { askMs = ms ?? DEFAULT_ASK_MS; }

export const MAX_QUESTION = 2000;
export const MAX_ANSWER = 8000;
/** Summaries quoted into an Ask prompt, at most (chars): the repository, folders and files first. */
const ASK_SUMMARY_CHARS = 120_000;

interface AskEntry { ask: Ask; atlasFile: string; resolve: (() => void) | null; reject: ((err: Error) => void) | null; done: Promise<Ask>; endedAt?: number; removed?: boolean }
const asks = new Map<string, AskEntry>();
/** Drop Asks that ended longer ago than the retention (review P2); an open question is kept. */
registerSweep((now) => {
  for (const [id, e] of asks) if (e.endedAt !== undefined && now - e.endedAt >= meaningRetention()) asks.delete(id);
});

export function getAsk(mapId: string, askId: string): Ask {
  const a = asks.get(askId);
  if (!a || a.ask.mapId !== mapId) throw new MeaningError(404, 'no such question for this map');
  return { ...a.ask };
}

const ORDER = { repository: 0, folder: 1, file: 2, function: 3 } as const;

export async function askQuestion(mapId: string, rawQuestion: unknown): Promise<{ ask: Ask; done: Promise<Ask> }> {
  sweepMeaningMemory();
  const question = typeof rawQuestion === 'string' ? rawQuestion.trim() : '';
  if (!question) throw new MeaningError(400, 'ask a question');
  if (question.length > MAX_QUESTION) throw new MeaningError(400, `a question is at most ${MAX_QUESTION} characters`);
  const { map, repo } = meaningMap(mapId);
  const engine = await meaningEngine();
  const state = fromAtlas(() => engine.meaningState(map.atlasFile, engine.meaningFileOf(map.atlasFile)));

  // The map's own summaries, broadest first, within a size the prompt can carry.
  const summaries: ChildSummary[] = [];
  let chars = 0;
  for (const s of [...state.summaries].sort((a, b) => ORDER[a.level] - ORDER[b.level] || a.id.localeCompare(b.id))) {
    const size = s.purpose.length + s.inputsOutputs.length + s.sideEffects.length + s.surprises.length + 80;
    if (chars + size > ASK_SUMMARY_CHARS) break;
    chars += size;
    summaries.push({ level: s.level, id: s.id, stale: s.stale, summary: { purpose: s.purpose, inputsOutputs: s.inputsOutputs, sideEffects: s.sideEffects, surprises: s.surprises } });
  }

  const ask: Ask = { id: randomUUID(), mapId, question, status: 'pending', evidence: null, text: null, citations: [], dropped: [], summariesMissing: state.summaries.length === 0 };
  const entry: AskEntry = { ask, atlasFile: map.atlasFile, resolve: null, reject: null, done: Promise.resolve(ask) };
  asks.set(ask.id, entry);

  const work = withCartridge(atlasSpec('ask', mapId, repo), async (send) => {
    let timer: NodeJS.Timeout | undefined;
    const answered = new Promise<void>((resolve, reject) => {
      entry.resolve = resolve;
      entry.reject = reject;
      timer = setTimeout(() => reject(new Error(`the cartridge did not answer within ${Math.round(askMs / 1000)} s`)), askMs);
    });
    answered.catch(() => undefined); // observed below; never an unhandled rejection
    try {
      // The map may have been removed while the cartridge was starting (review P2): send nothing.
      if (entry.removed) throw new Error('the map was removed');
      await send(askPrompt({ askId: ask.id, question, summaries, summariesMissing: ask.summariesMissing }));
      await answered;
    } finally {
      clearTimeout(timer);
      entry.resolve = null;
      entry.reject = null;
    }
  });
  const done = work.then(
    () => { entry.endedAt = Date.now(); return { ...ask }; },
    (err) => {
      if (ask.status === 'pending') { ask.status = 'failed'; ask.error = err instanceof Error ? err.message : String(err); }
      entry.endedAt = Date.now();
      console.error(`[atlas] Ask ${ask.id} on map ${mapId} failed: ${ask.error ?? (err instanceof Error ? err.message : String(err))}`);
      return { ...ask };
    },
  );
  entry.done = done;
  return { ask: { ...ask }, done };
}

/** neoncore_submit_atlas_answer: keep only citations of the map; none kept → not enough evidence. */
export async function submitAnswer(body: Record<string, unknown>): Promise<Ask> {
  const entry = asks.get(String(body?.askId ?? ''));
  if (!entry) throw new MeaningError(404, 'no such question');
  if (entry.ask.status !== 'pending' || !entry.resolve) throw new MeaningError(409, 'that question was already answered or has ended');
  if (typeof body.text !== 'string') throw new MeaningError(400, 'text must be a text');
  if (body.text.length > MAX_ANSWER) throw new MeaningError(400, `an answer is at most ${MAX_ANSWER} characters`);
  if (!Array.isArray(body.citations)) throw new MeaningError(400, 'citations must be a list');

  const inMap = await idsInMap(entry.atlasFile);
  const kept: string[] = []; const dropped: string[] = [];
  for (const c of body.citations as unknown[]) {
    const id = typeof c === 'string' ? c : String(c);
    if (typeof c === 'string' && inMap.has(c)) { if (!kept.includes(c)) kept.push(c); }
    else dropped.push(id);
  }
  const a = entry.ask;
  a.status = 'answered';
  a.citations = kept;
  a.dropped = dropped;
  a.evidence = kept.length ? 'cited' : 'insufficient';
  a.text = kept.length ? body.text : null;
  const resolve = entry.resolve;
  entry.resolve = null;
  resolve();
  return { ...a };
}

/** The map is being removed: every open question about it fails now and its cartridge is stopped. */
export async function endAsksFor(mapId: string): Promise<void> {
  const open = [...asks.values()].filter((e) => e.ask.mapId === mapId && e.ask.status === 'pending');
  for (const e of open) { e.removed = true; e.reject?.(new Error('the map was removed')); }
  await Promise.all(open.map((e) => e.done.catch(() => undefined)));
}
