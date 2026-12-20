/**
 * THE QA RUN — docs/plans/qa-section.md, "Run flow".
 *
 *   run       each test in turn: cached → replay with the runner (no AI). Passed → passed. A step
 *             failed → a REPAIR request to the cartridge; its answer is validated (validateRepair),
 *             replayed, and a passing replay is `passed_with_repair` with a repair to review.
 *             `impossible`, or a replay that still fails → failed. Uncached → an AUTHOR request,
 *             then a replay. ai_calls counts every request answered: 0 when all replay from cache.
 *   explore   one EXPLORE request; its findings are deduplicated (findings.ts) and each new one
 *             gets a reproduction test.
 *   generate  the recorder's top journeys become tests (recorder.ts) — no AI.
 *
 * One test at a time, in order: the cartridge is one terminal, and a run's results read in order.
 *
 * A target that ISOLATES (instances.ts) gives every replay a fresh instance of the app with the
 * test's own setup data, and the cartridge an instance of its own while it writes, repairs or
 * explores (held until its request ends). A test there needs its setup written as well as its actions.
 *
 * A FEATURE'S TEST RUNS OFF THE FEATURE'S BRANCH (checkout.ts): wherever the app is started for it
 * — a replay, the cartridge writing or repairing it, a shared app — it is started in the checkout
 * that holds the feature's work, test by test (an epic's run holds several features).
 */
import path from 'path';
import db from '../../db.js';
import { cleanSetup, createTest, getResult, getRun, getTarget, getTest, insertRepair, insertRun, listTests, nothingForBrowser, resultsOf, setTestCache, setTestNotBrowser, setTestSetup, updateResult, updateRun, type QaResult, type QaRun, type QaTarget, type QaTest } from './store.js';
import { hold, isolates, release, startInstance, type Instance } from './instances.js';
import { parseAuthored, parseSentenceActions, validateRepair } from './actions.js';
import { recordFinding } from './findings.js';
import { completeRequest, dispatchRequest, failRequest, getRequest, onQaRequestFailed, requestsOf, sweepQaRequests, type QaRequest } from './dispatch.js';
import { authorPrompt, explorePrompt, repairPrompt } from './prompts.js';
import { qaRunner, runDir } from './runner.js';
import { generateFromJourneys } from './recorder.js';
import { ensureApp } from './app-start.js';
import { checkoutForTest } from './checkout.js';
import { submitTargetAnswer, sweepTargetSetups, targetRequestFailed } from './target-setup.js';
import { QaError, RUN_KINDS, type QaAction, type RunKind, type RunnerResult, type RunnerSpec } from './types.js';

const nowIso = () => new Date().toISOString();
/** Repairs one test may take in one run before it is called failed. */
export const MAX_REPAIRS_PER_TEST = 3;

function specFor(t: QaTarget, sentences: string[], cache: QaAction[][]): RunnerSpec {
  const env = Object.values(t.credentialsEnv).flatMap((c) => [c.user, c.pass]);
  return { baseUrl: t.baseUrl, allowHosts: t.allowHosts, denyActions: t.denyActions, env, sentences, cache, budget: { minutes: t.budgets.minutes } };
}

/** Start a run. Returns at once; the run moves on its own (and on submissions). */
export function startRun(body: { targetId?: unknown; kind?: unknown; testIds?: unknown; goal?: unknown; limit?: unknown }): QaRun {
  const target = getTarget(String(body.targetId ?? ''));
  if (!target) throw new QaError('target not found', 404);
  const kind = String(body.kind ?? 'run') as RunKind;
  if (!(RUN_KINDS as readonly string[]).includes(kind)) throw new QaError(`kind must be one of ${RUN_KINDS.join(', ')}`);
  let testIds: string[] = [];
  if (kind === 'run') {
    const all = listTests(target.id);
    testIds = Array.isArray(body.testIds) && body.testIds.length ? body.testIds.map(String) : all.map((t) => t.id);
    for (const id of testIds) if (!all.some((t) => t.id === id)) throw new QaError(`test ${id} is not a test of this target`);
    if (testIds.length === 0) throw new QaError('this target has no tests to run');
  }
  const run = insertRun(target.id, kind, testIds, String(body.goal ?? ''), target.agentId);
  if (kind === 'explore') {
    updateRun(run.id, { status: 'waiting' });
    const ask = (t: QaTarget, inst: Instance | null) => ended(run.id) ? void inst?.stop() : held(dispatchRequest({ runId: run.id, kind: 'explore', agentId: target.agentId, prompt: (id) => explorePrompt(id, t, run.goal, inst) }), inst);
    // The app first (lib/qa/app-start.ts): the cartridge is asked to explore only once it answers.
    // A target QA does not start asks at once, as it always did. An isolating one: a fresh instance.
    if (isolates(target)) void advanceRun(run.id, async () => { const inst = await startInstance(target, ''); ask(inst.target, inst); });
    else if (target.startCommand) void advanceRun(run.id, async () => { await ensureApp(target); ask(target, null); });
    else ask(target, null);
  } else if (kind === 'generate') {
    const out = generateFromJourneys(target.id, Number(body.limit) || 5);
    updateRun(run.id, { status: 'completed', finishedAt: nowIso(), summary: `${out.created.length} test(s) generated from ${out.journeys} journey(s)` });
  } else {
    void advanceRun(run.id);   // the app is started test by test (step): each from its feature's checkout
  }
  return getRun(run.id)!;
}

const driving = new Map<string, Promise<void>>();
/**
 * Move a run as far as it can go without waiting on a cartridge. Serialised per run: `first`
 * (a replay after a submission) runs in the same queue, so two replays of one run never overlap.
 */
export function advanceRun(runId: string, first?: () => Promise<void>): Promise<void> {
  const prev = driving.get(runId) ?? Promise.resolve();
  const next = prev.then(async () => { if (first) await first(); await step(runId); }).catch((err) => {
    console.error(`[qa] run ${runId.slice(0, 8)} failed to advance:`, err);
    updateRun(runId, { status: 'error', error: String(err instanceof Error ? err.message : err), finishedAt: nowIso() });
  });
  driving.set(runId, next);
  void next.finally(() => { if (driving.get(runId) === next) driving.delete(runId); });
  return next;
}

/** Settles when every run being driven has stopped moving (tests). */
export async function qaSettled(): Promise<void> {
  while (driving.size > 0) await Promise.all([...driving.values()]);
}

async function step(runId: string): Promise<void> {
  const run = getRun(runId);
  if (!run || run.kind !== 'run' || run.finishedAt) return;
  const target = getTarget(run.targetId);
  if (!target) { updateRun(runId, { status: 'error', error: 'the target was deleted', finishedAt: nowIso() }); return; }
  for (;;) {
    if (ended(runId)) return;   // cancelled while the last test ran
    const results = resultsOf(runId);
    if (results.some((r) => r.status === 'authoring' || r.status === 'repairing')) { updateRun(runId, { status: 'waiting' }); return; }
    const next = results.find((r) => r.status === 'pending');
    if (!next) { finish(runId); return; }
    updateRun(runId, { status: 'running' });
    const test = getTest(next.testId);
    if (!test) { updateResult(next.id, { status: 'failed', error: 'the test was deleted' }); continue; }
    // Its cartridge said of every sentence that no browser can do it: nothing to start, nothing to
    // drive, and no verdict — it neither passes nor fails.
    if (test.cache && nothingForBrowser(test)) { updateResult(next.id, { status: 'not_browser', error: notBrowserWhy(test) }); continue; }
    // A shared app: up, and from this test's checkout, before anything drives it. (It cannot be
    // started → the run is an error, as it always was.)
    if (!isolates(target)) {
      await ensureApp(target, checkoutForTest(target, test.id), runId);
      if (ended(runId)) return;
    }
    if (!test.cache || (isolates(target) && test.setup === null)) {
      let inst: Instance | null = null;
      if (isolates(target)) {
        // Its own instance to work on: empty, or with the setup it already has.
        try { inst = await startInstance(target, test.setup ?? '', checkoutForTest(target, test.id)); }
        catch (err) { if (ended(runId)) return; updateResult(next.id, { status: 'failed', error: err instanceof Error ? err.message : String(err) }); continue; }
        if (ended(runId)) { await inst.stop(); return; }
      }
      updateResult(next.id, { status: 'authoring' });
      const t = inst?.target ?? target;
      held(dispatchRequest({ runId, resultId: next.id, kind: 'author', agentId: target.agentId, context: { testId: test.id }, prompt: (id) => authorPrompt(id, t, test, inst) }), inst);
      continue;
    }
    await replayAndJudge(run, target, next, test.sentences, test.cache);
  }
}

/** Hold a request's instance until the request ends — or stop it now if the request never started. */
function held(req: QaRequest, inst: Instance | null): QaRequest {
  if (!inst) return req;
  if (req.status === 'pending') hold(req.id, inst); else void inst.stop();
  return req;
}

const blockedRun = (error: string): RunnerResult => ({ status: 'blocked', steps: [], console: [], network: [], trace: '', durationMs: 0, error });

/** Why none of a test's sentences is a browser check, sentence by sentence. */
const notBrowserWhy = (test: QaTest) => `nothing a browser can check: ${test.sentences.map((_, i) => `${i + 1}. ${test.notBrowser[i] ?? ''}`).join(' · ')}`;

/**
 * Replay a test: the browser is given only the sentences it can do. The ones the authoring
 * cartridge named as not a browser check are left out, and come back as steps that say so — at
 * their own place, so a step's index is always the sentence's.
 */
async function replay(run: QaRun, target: QaTarget, result: QaResult, sentences: string[], cache: QaAction[][]): Promise<RunnerResult> {
  const notBrowser = getTest(result.testId)?.notBrowser ?? {};
  const keep = sentences.map((_, i) => i).filter((i) => notBrowser[i] === undefined);
  if (keep.length === sentences.length) return drive(run, target, result, sentences, cache);
  const r = await drive(run, target, result, keep.map((i) => sentences[i]), keep.map((i) => cache[i]));
  const steps = [
    ...r.steps.map((s) => ({ ...s, index: keep[s.index] ?? s.index })),
    ...sentences.map((sentence, index) => ({ index, sentence, status: 'skipped' as const, notBrowser: notBrowser[index] })).filter((s) => s.notBrowser !== undefined),
  ].sort((a, b) => a.index - b.index);
  return { ...r, steps };
}

async function drive(run: QaRun, target: QaTarget, result: QaResult, sentences: string[], cache: QaAction[][]): Promise<RunnerResult> {
  const out = path.join(runDir(run.id), `${result.position + 1}-${result.testId.slice(0, 8)}-${result.repairs}`);
  if (!isolates(target)) return qaRunner()(specFor(target, sentences, cache), out, abortOf(run.id).signal);
  // A fresh instance with the test's own data, every time: nothing an earlier attempt did carries over.
  let inst: Instance;
  try { inst = await startInstance(target, getTest(result.testId)?.setup ?? '', checkoutForTest(target, result.testId)); }
  catch (err) { return blockedRun(err instanceof Error ? err.message : String(err)); }
  try { return await qaRunner()(specFor(inst.target, sentences, cache), out, abortOf(run.id).signal); }
  finally { await inst.stop(); }
}

function failedIndex(r: RunnerResult): number {
  const s = r.steps.find((x) => x.status === 'failed');
  return s ? s.index : -1;
}

/** Replay a test's cache and decide: passed, needs a repair, or failed. */
async function replayAndJudge(run: QaRun, target: QaTarget, result: QaResult, sentences: string[], cache: QaAction[][]): Promise<void> {
  const r = await replay(run, target, result, sentences, cache);
  if (ended(run.id)) return;   // cancelled during the replay: what it saw is not recorded
  const fresh = getResult(result.id)!;
  if (r.status === 'passed') {
    updateResult(result.id, { status: fresh.repairs > 0 ? 'passed_with_repair' : 'passed', evidence: r as unknown as Record<string, unknown>, error: '', failedStep: null });
    return;
  }
  const idx = failedIndex(r);
  const error = r.steps.find((s) => s.status === 'failed')?.error ?? r.error ?? 'the replay failed';
  if (r.status === 'blocked' || idx < 0) {
    updateResult(result.id, { status: 'failed', evidence: r as unknown as Record<string, unknown>, error, failedStep: idx >= 0 ? idx : null });
    return;
  }
  if (fresh.repairs >= MAX_REPAIRS_PER_TEST) {
    updateResult(result.id, { status: 'failed', evidence: r as unknown as Record<string, unknown>, error: `${error} (after ${fresh.repairs} repairs)`, failedStep: idx });
    return;
  }
  const test = getTest(result.testId)!;
  let inst: Instance | null = null;
  if (isolates(target)) {
    try { inst = await startInstance(target, test.setup ?? '', checkoutForTest(target, test.id)); }
    catch (err) { if (ended(run.id)) return; updateResult(result.id, { status: 'failed', evidence: r as unknown as Record<string, unknown>, error: err instanceof Error ? err.message : String(err), failedStep: idx }); return; }
    if (ended(run.id)) { await inst.stop(); return; }
  }
  updateResult(result.id, { status: 'repairing', evidence: r as unknown as Record<string, unknown>, error, failedStep: idx });
  const t = inst?.target ?? target;
  held(dispatchRequest({
    runId: run.id, resultId: result.id, kind: 'repair', agentId: target.agentId,
    context: { testId: test.id, sentenceIndex: idx, before: cache[idx], cache, error },
    prompt: (id) => repairPrompt(id, t, test, idx, cache[idx], error, inst),
  }), inst);
}

// ── cancelling ──────────────────────────────────────────────────────────────────────────

/** One abort per run, shared by its replays: cancelling tells the browser to stop. */
const aborts = new Map<string, AbortController>();
function abortOf(runId: string): AbortController {
  let a = aborts.get(runId);
  if (!a) { a = new AbortController(); aborts.set(runId, a); }
  return a;
}
/** The run ended (cancelled, or finished) while something was still in flight. */
const ended = (runId: string) => !!getRun(runId)?.finishedAt;

/**
 * CANCEL A RUN, wherever it is: tests not yet done are marked cancelled; a replay in progress is
 * told to stop and what it returns is not recorded; a request out with the cartridge fails (its late
 * answer is refused) and any app instance held for it is stopped. A finished run is left as it is.
 */
export function cancelRun(runId: string): QaRun {
  const run = getRun(runId);
  if (!run) throw new QaError('run not found', 404);
  if (run.finishedAt) throw new QaError(`this run already ended (${run.status})`, 409);
  const results = resultsOf(runId);
  const open = results.filter((r) => r.status === 'pending' || r.status === 'authoring' || r.status === 'repairing');
  for (const r of open) updateResult(r.id, { status: 'cancelled', error: 'the run was cancelled' });
  updateRun(runId, {
    status: 'cancelled', finishedAt: nowIso(),
    summary: run.kind === 'run' ? `Cancelled — ${results.length - open.length}/${results.length} test(s) had finished` : 'Cancelled',
  });
  aborts.get(runId)?.abort();
  aborts.delete(runId);
  for (const q of requestsOf(runId).filter((x) => x.status === 'pending')) failRequest(q.id, 'the run was cancelled');
  return getRun(runId)!;
}

function finish(runId: string): void {
  const results = resultsOf(runId);
  const failed = results.filter((r) => r.status === 'failed').length;
  const repaired = results.filter((r) => r.status === 'passed_with_repair').length;
  // A test with nothing a browser can check is not counted: it did not pass and did not fail.
  const unchecked = results.filter((r) => r.status === 'not_browser').length;
  const checked = results.length - unchecked;
  const passed = checked - failed;
  aborts.delete(runId);
  if (checked === 0 && unchecked > 0) {
    // Nothing ran, so there is no verdict to give: the run ends "completed", like an exploration.
    updateRun(runId, { status: 'completed', finishedAt: nowIso(), summary: `Nothing a browser can check — ${unchecked === 1 ? 'the test has' : `${unchecked} tests have`} no sentence a page can do` });
    return;
  }
  const status = failed > 0 ? 'failed' : repaired > 0 ? 'passed_with_repair' : 'passed';
  updateRun(runId, { status, finishedAt: nowIso(), summary: `${passed}/${checked} passed${repaired ? `, ${repaired} with repair` : ''}${failed ? `, ${failed} failed` : ''}${unchecked ? `, ${unchecked} with nothing a browser can check` : ''}` });
}

// ── submissions ─────────────────────────────────────────────────────────────────────────

export interface SubmitOutcome { ok: true; request: QaRequest; message: string }

/**
 * A cartridge's answer. Invalid → QaError, and the request stays pending so it can submit again.
 * Valid → stored, and the run moves on (asynchronously: the reply does not wait for the replay).
 */
export function submitQaResult(requestId: string, raw: unknown): SubmitOutcome {
  const req = getRequest(requestId);
  if (!req) throw new QaError('request not found', 404);
  if (req.status !== 'pending') throw new QaError(`this request is already ${req.status}`, 409);
  // A target request belongs to a project, not a run: there is no target yet — it is the answer.
  if (req.kind === 'target') {
    const out = submitTargetAnswer(req, raw);
    return { ok: true, request: getRequest(req.id)!, message: out.message };
  }
  const run = getRun(req.runId);
  const target = run ? getTarget(run.targetId) : null;
  if (!run || !target) throw new QaError('the run for this request is gone', 410);
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  if (req.kind === 'explore') {
    if (!Array.isArray(body.findings)) throw new QaError('an explore result needs findings: [] (empty when nothing was found)');
    let created = 0; let repeats = 0;
    for (const f of body.findings as Record<string, unknown>[]) {
      const out = recordFinding(target.id, run.id, f);
      if (out.created) created++; else repeats++;
    }
    completeRequest(req.id, body);
    void release(req.id);
    const pages = Array.isArray((body.coverage as { pages?: unknown } | undefined)?.pages) ? ((body.coverage as { pages: unknown[] }).pages.length) : 0;
    updateRun(run.id, { status: 'completed', finishedAt: nowIso(), addAiCall: true, summary: `${created} new finding(s), ${repeats} repeat(s)${pages ? `, ${pages} page(s) covered` : ''}` });
    return { ok: true, request: getRequest(req.id)!, message: `${created} new finding(s) recorded, ${repeats} already known.` };
  }

  const result = resultsOf(run.id).find((r) => r.id === req.resultId);
  const test = result ? getTest(result.testId) : null;
  if (!result || !test) throw new QaError('the test for this request is gone', 410);

  if (req.kind === 'author') {
    // "A browser cannot do this" is an ANSWER — PER SENTENCE. A cartridge that could not write
    // actions for a sentence (a criterion only a unit test can reach: a load made to fail partway)
    // once had nothing the server would accept and the run waited out its budget; then it could
    // say "impossible", which failed the whole test for one sentence (2026-12-17, gridlight-work:
    // two features kept from their testers by criteria no page shows). Now it names the sentences
    // (`notBrowser`): those are not run and not counted, the others are.
    if (body.cache === undefined && body.notBrowser === undefined && typeof body.impossible === 'string' && body.impossible.trim()) {
      throw new QaError('say WHICH sentences a browser cannot do, so the others still run: { "cache": [[actions], [], …], "notBrowser": [{ "sentence": <number>, "reason": "why no page can do it" }] } — an empty list for each sentence you name, actions for every other one');
    }
    const { cache, notBrowser } = parseAuthored(body, test.sentences);
    const none = test.sentences.every((_, i) => notBrowser[i] !== undefined);
    // On an isolating target the test's data comes with its actions: '' when it needs none — and
    // none is needed when no sentence runs.
    const setup = isolates(target) ? (none ? '' : body.setup === undefined ? missingSetup() : cleanSetup(body.setup)) : null;
    setTestCache(test.id, cache);
    setTestNotBrowser(test.id, notBrowser);
    if (setup !== null) setTestSetup(test.id, setup);
    completeRequest(req.id, body);
    void release(req.id);
    updateRun(run.id, { addAiCall: true });
    if (none) {
      updateResult(result.id, { status: 'not_browser', error: notBrowserWhy(getTest(test.id)!) });
      void advanceRun(run.id);
      return { ok: true, request: getRequest(req.id)!, message: 'Recorded: nothing in this test is a browser check. That is not a failure — your reasons are shown to the person.' };
    }
    void advanceRun(run.id, () => replayAndJudgeAuthored(run.id, result.id));
    const named = Object.keys(notBrowser).length;
    return { ok: true, request: getRequest(req.id)!, message: `Actions stored; NeonCore is replaying the test now.${named ? ` ${named} sentence${named === 1 ? ' is' : 's are'} recorded as not a browser check and will not be run.` : ''}` };
  }

  // repair
  if (typeof body.impossible === 'string' && body.impossible.trim()) {
    completeRequest(req.id, body);
    void release(req.id);
    updateRun(run.id, { addAiCall: true });
    updateResult(result.id, { status: 'failed', error: `cannot be done any more: ${body.impossible.trim()}` });
    void advanceRun(run.id);
    return { ok: true, request: getRequest(req.id)!, message: 'Recorded: the test fails, as it should when its intent cannot be met.' };
  }
  const idx = Number(req.context.sentenceIndex);
  if (body.sentenceIndex !== undefined && Number(body.sentenceIndex) !== idx) throw new QaError(`this request is for sentence ${idx}, not ${body.sentenceIndex}`);
  const before = (req.context.before ?? []) as QaAction[];
  const after = parseSentenceActions(body.actions, test.sentences[idx], `sentence ${idx + 1}`);
  const verdict = validateRepair(test.sentences[idx], before, after);
  if (!verdict.ok) throw new QaError(`repair rejected: ${verdict.reason}`);
  const prevCache = (req.context.cache ?? test.cache ?? []) as QaAction[][];
  const cache = prevCache.map((list, i) => (i === idx ? after : list));
  completeRequest(req.id, body);
  updateRun(run.id, { addAiCall: true });
  updateResult(result.id, { addRepair: true });
  setTestCache(test.id, cache);
  insertRepair(run.id, test.id, idx, test.sentences[idx], before, after, prevCache);
  void release(req.id);
  void advanceRun(run.id, async () => {
    const r = getRun(run.id)!; const t = getTarget(r.targetId)!;
    await replayAndJudge(r, t, getResult(result.id)!, test.sentences, cache);
  });
  return { ok: true, request: getRequest(req.id)!, message: 'Repair accepted for review; NeonCore is replaying the test now.' };
}

function missingSetup(): never {
  throw new QaError('this target gives every test its own data: send "setup" with the actions — the command that creates the data the sentences describe, run after the app answers ("" when the test needs no data)');
}

/** After authoring: a replay that fails is a failed test, not another AI round. */
async function replayAndJudgeAuthored(runId: string, resultId: string): Promise<void> {
  const run = getRun(runId)!; const target = getTarget(run.targetId)!;
  const result = getResult(resultId)!; const test = getTest(result.testId)!;
  const r = await replay(run, target, result, test.sentences, test.cache ?? []);
  if (ended(runId)) return;
  if (r.status === 'passed') updateResult(resultId, { status: 'passed', evidence: r as unknown as Record<string, unknown>, error: '', failedStep: null });
  else updateResult(resultId, { status: 'failed', evidence: r as unknown as Record<string, unknown>, failedStep: failedIndex(r) >= 0 ? failedIndex(r) : null, error: `the written actions did not pass: ${r.steps.find((s) => s.status === 'failed')?.error ?? r.error ?? ''}` });
}

// A request that failed without an answer: the test it was for fails; an explore run errors.
onQaRequestFailed((req) => {
  if (req.kind === 'target') { targetRequestFailed(req); return; }
  void release(req.id);
  const run = getRun(req.runId);
  if (!run || run.finishedAt) return;   // a cancelled run's requests fail with it — nothing more to do
  if (req.kind === 'explore') { updateRun(run.id, { status: 'error', error: req.error, finishedAt: nowIso() }); return; }
  if (req.resultId) updateResult(req.resultId, { status: 'failed', error: `${req.kind === 'author' ? 'writing the actions' : 'the repair'} failed: ${req.error}` });
  void advanceRun(run.id);
});

/** A test written from an explorer finding or a journey, ready to run (helper for routes). */
export { createTest };

// ── the sweep ───────────────────────────────────────────────────────────────────────────

let timer: NodeJS.Timeout | null = null;
export function startQaEngine(intervalMs = 15_000): void {
  if (timer) return;
  const budgetOf = (req: QaRequest) => { const run = getRun(req.runId); const t = run ? getTarget(run.targetId) : null; return t?.budgets.minutes ?? 60; };
  timer = setInterval(() => {
    try { sweepQaRequests(Date.now(), budgetOf); } catch (err) { console.error('[qa] sweep failed:', err); }
    // Every project with repos and no target gets one asked for — whichever code made the project.
    try { sweepTargetSetups(); } catch (err) { console.error('[qa] target sweep failed:', err); }
  }, intervalMs);
  timer.unref?.();
  resumeRuns();
}

/**
 * After a restart: a test whose request was answered but whose replay was lost mid-way would wait
 * forever — put it back in line (its cache is what the cartridge wrote), and move every unfinished run on.
 */
export function resumeRuns(): void {
  const open = db.prepare(`SELECT id FROM qa_runs WHERE kind = 'run' AND finished_at IS NULL`).all() as { id: string }[];
  for (const { id } of open) {
    const run = getRun(id);
    const target = run ? getTarget(run.targetId) : null;
    for (const r of resultsOf(id)) {
      if (r.status !== 'authoring' && r.status !== 'repairing') continue;
      const pending = requestsOf(id).filter((q) => q.resultId === r.id && q.status === 'pending');
      // On an isolating target the instance the cartridge was given died with NeonCore: ask again, on a new one.
      if (target && isolates(target)) {
        for (const q of pending) db.prepare(`UPDATE qa_requests SET status = 'failed', error = ?, completed_at = ? WHERE id = ?`).run('NeonCore restarted and the test\'s own app instance went with it — asked again on a new one', nowIso(), q.id);
        updateResult(r.id, { status: 'pending' });
        continue;
      }
      if (!pending.length) updateResult(r.id, { status: 'pending' });
    }
    void advanceRun(id);
  }
  // An explore run on an isolating target: its instance is gone too — the run errors, saying why.
  const exploring = db.prepare(`SELECT r.id AS run_id FROM qa_runs r WHERE r.kind = 'explore' AND r.finished_at IS NULL`).all() as { run_id: string }[];
  for (const { run_id } of exploring) {
    const run = getRun(run_id); const target = run ? getTarget(run.targetId) : null;
    if (!target || !isolates(target)) continue;
    for (const q of requestsOf(run_id).filter((x) => x.status === 'pending')) failRequest(q.id, 'NeonCore restarted and the app instance this exploration used went with it — start the exploration again');
  }
}

export { failRequest, requestsOf };
