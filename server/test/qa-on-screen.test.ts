/**
 * WHAT A BROWSER CAN CHECK IS SAID AT SCOPING, AND SCORED PER CRITERION.
 *
 * REPORTED (2026-12-17, Gridlight Work): "why are the last two features failing on QA? Are we not
 * setting up the test properly at the beginning of the task and it's almost always failing?"
 * Every criterion not proven by a command went to browser QA word for word — stubs, request
 * bodies and internal events included — and one sentence a browser could not do failed the whole
 * feature ("impossible"), and with it the delivery to testers.
 *
 *   scoping        each criterion says `onScreen`: true (a person does X on a page and sees Y) or false
 *   browser QA     takes the criteria not marked false; one from before the marking is sent once more,
 *                  and the cartridge's answer per sentence is remembered on the test
 *   scoring        a sentence the cartridge names as not a browser check does not run and does not
 *                  count; the others run and decide. None left to run = "nothing a browser can check"
 *   testers        nothing a browser can check is not a failure: the feature goes out
 *
 * SET-BASED:
 *   A  the criterion shape      verify × 3 (test, checklist, command) × mark × 3 (true, false, not said)
 *   B  what a scoper may submit verify × 2 that a browser could see × 4 (not said, true + expected, true without, false)
 *   C  what browser QA takes    the same 9 of A
 *   D  the author's answer      × 6 (all actions · some not-browser · all not-browser · bare "impossible" · 4 malformed)
 *   E  where a feature ends up  × 4 (others pass · another fails · nothing checkable · marked by a person)
 */
import './helpers/isolated-db.ts';
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import db from '../src/db.ts';
import { installStubIO } from './helpers/stub-io.ts';
import type { QaAction, RunnerResult, RunnerSpec } from '../src/lib/qa/types.ts';
import { createTarget, getRun, getTarget, getTest, listRuns, resultsOf, createTest } from '../src/lib/qa/store.ts';
import { submitQaResult, qaSettled, startRun } from '../src/lib/qa/engine.ts';
import { setQaRunner } from '../src/lib/qa/runner.ts';
import { setQaSender, requestsOf } from '../src/lib/qa/dispatch.ts';
import { authorPrompt, repairPrompt } from '../src/lib/qa/prompts.ts';
import { createPilotRow, setPhase, stagesOf, getPilot, normalizeScopeResult } from '../src/lib/goal-pilot.ts';
import { buildScopePrompt } from '../src/lib/goal-pilot-prompts.ts';
import { finishWithReport, onFeatureDelivered, stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { createContract, getContract, normalizeCriteria, acceptedCriteria, criteriaHash, type Criterion } from '../src/lib/acceptance-contract.ts';
import { browserCriteriaOf, featureQaOf, runFeatureQa, syncFeatureTest, markOnScreen } from '../src/lib/qa/feature-link.ts';
import { gateOf, settleGate } from '../src/lib/qa/delivery-gate.ts';

installStubIO();
after(() => stopGoalPilotRunner());
process.env.NEONCORE_QA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-onscreen-'));

const AGENT = 'qa-onscreen-cartridge';
db.prepare(`INSERT OR REPLACE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, 'box/app', 'box', '/tmp/app', 'app', 'idle', ?, 'claude')`)
  .run(AGENT, new Date().toISOString());
setQaSender(() => ({ ok: true }));
let broken = new Set<string>();
/** Every sentence list the browser was given, in order. */
let driven: string[][] = [];
setQaRunner(async (spec: RunnerSpec): Promise<RunnerResult> => {
  driven.push(spec.sentences);
  const steps: RunnerResult['steps'] = spec.cache.map((actions, index) => {
    const bad = actions.find((a) => a.do === 'expect' && a.target && broken.has(String(a.target.name)));
    return bad
      ? { index, sentence: spec.sentences[index], status: 'failed' as const, error: `expected ${(bad as { target: { name: string } }).target.name} to be visible`, screenshot: `step-${index}.png` }
      : { index, sentence: spec.sentences[index], status: 'passed' as const, screenshot: `step-${index}.png` };
  });
  return { status: steps.some((s) => s.status === 'failed') ? 'failed' : 'passed', steps, console: [], network: [], trace: '', durationMs: 1 };
});
let delivered: string[] = [];
onFeatureDelivered((pilotId) => { delivered.push(pilotId); });
beforeEach(() => { broken = new Set(); driven = []; delivered = []; });

const VERIFY = ['test', 'checklist', 'command'] as const;
const MARKS = [true, false, undefined] as const;
/** A × the 9 shapes a criterion can have, as a planner would send them. */
const NINE = VERIFY.flatMap((verify) => MARKS.map((onScreen) => ({
  text: `When ${verify} ${String(onScreen)} happens, the system shall answer.`, expect: `the page shows ${verify} ${String(onScreen)}`, verify,
  ...(verify === 'command' ? { command: 'npm test' } : {}), ...(onScreen === undefined ? {} : { onScreen }),
})));

/** The memory feature as it stands in the live database: three criteria from before the marking, only AC-2 visible. */
const MEMORY: Criterion[] = [
  { id: 'AC-1', text: 'When a turn is sent, the request body carries the saved memories.', expect: 'the stubbed model receives a system block listing both memories', verify: 'test' },
  { id: 'AC-2', text: 'When a memory is saved in Settings, the Work chat shows it under "What I know".', expect: 'save "likes tea" → the chat sidebar lists "likes tea"', verify: 'test' },
  { id: 'AC-3', text: 'When the memory load fails partway, a memory_load_failed event is logged.', expect: 'one memory_load_failed event with the reason', verify: 'test' },
];
const WHY = { 1: 'a request body is not on any page', 3: 'no page can make the load fail partway' } as const;

let n = 0;
/** A feature with a contract, in a project with a QA target. `built`: its pipeline has just completed. */
function feature(criteria: Criterion[], o: { built?: boolean } = {}) {
  const projectId = `os-p-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'','/tmp/app','#4af',?,?)`).run(projectId, `P${n}`, '2026-01-01', '2026-01-01');
  const targetId = createTarget({ name: 'App', projectId, baseUrl: 'http://localhost:4061', allowHosts: ['localhost:4061'], agentId: AGENT }).id;
  const goalId = `os-g-${n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, target_date, origin) VALUES (?,?,'','active',?,?,?,?,'','planned')`)
    .run(goalId, `Feature ${n}`, '2026-01-01', '2026-01-01', projectId, n);
  const pilot = createPilotRow({ goalId, plannerAgentId: AGENT, intake: { goal: 'x' } });
  createContract({ pilotId: pilot.id, goalId, criteria, repoPath: '/tmp/app', agentType: 'claude' });
  const add = (position: number, kind: string, key: string) => db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, template_id, template_name, title, why, focus, repo_path, agent_type, project_id, status, participants, skip_steps)
      VALUES (?, ?, ?, ?, ?, '', 'Build', ?, '', '', '/tmp/app', 'claude', ?, 'completed', '[]', '[]')`).run(randomUUID(), pilot.id, position, kind, key, key, projectId);
  add(0, 'workflow', 's1');
  if (o.built) { add(1, 'review', 'review'); setPhase(pilot.id, 'completed'); } else setPhase(pilot.id, 'running');
  return { projectId, targetId, goalId, pilotId: pilot.id };
}
const actionsFor = (id: string): QaAction[] => [{ do: 'goto', path: '/' }, { do: 'expect', kind: 'visible', target: { name: id } }];
const pendingAuthor = (runId: string) => requestsOf(runId).find((r) => r.kind === 'author' && r.status === 'pending');
/** The cartridge's answer for the memory feature: AC-2 has actions, AC-1 and AC-3 are named as not a browser check. */
const SOME = { cache: [[], actionsFor('AC-2'), []], notBrowser: [{ sentence: 1, reason: WHY[1] }, { sentence: 3, reason: WHY[3] }] };
const ALL = { cache: [[], [], []], notBrowser: [{ sentence: 1, reason: WHY[1] }, { sentence: 2, reason: 'the QA instance has no search engine' }, { sentence: 3, reason: WHY[3] }] };
const rows = (goalId: string) => featureQaOf(goalId)!.criteria.map((c) => `${c.id} ${c.status}`);

// ── A: the shape ─────────────────────────────────────────────────────────────────────────

test('A: a criterion keeps what was said about the screen — 9 shapes; a command never carries it; the contract hash does not move', () => {
  const out = normalizeCriteria(NINE);
  assert.equal(out.length, 9);
  const got = out.map((c) => `${c.verify} ${String((c as Criterion & { onScreen?: boolean }).onScreen)}`);
  assert.deepEqual(got, [
    'test true', 'test false', 'test undefined',
    'checklist true', 'checklist false', 'checklist undefined',
    'command undefined', 'command undefined', 'command undefined',
  ]);
  assert.ok(out.filter((c) => c.verify === 'command').every((c) => !('onScreen' in c)), 'a command criterion has no screen mark at all');
  // Marking a locked contract's criteria must not unlock it: the mark is not part of what the tests were written for.
  const bare = out.map(({ id, text, expect, verify, command }) => ({ id, text, expect, verify, ...(command ? { command } : {}) })) as Criterion[];
  assert.equal(criteriaHash(out), criteriaHash(bare));
  // The words "true"/"false" from a planner that quotes everything are understood; anything else is "not said".
  const words = normalizeCriteria([{ text: 'a', expect: 'x', verify: 'test', onScreen: 'true' }, { text: 'b', expect: 'x', verify: 'test', onScreen: 'false' }, { text: 'c', expect: 'x', verify: 'test', onScreen: 'maybe' }]);
  assert.deepEqual(words.map((c) => (c as Criterion & { onScreen?: boolean }).onScreen), [true, false, undefined]);
});

// ── B: what a scoper may submit ──────────────────────────────────────────────────────────

test('B: scoping must say, per criterion a browser could see, whether it is on screen — and an on-screen one needs what the person sees (2 × 4, + command)', () => {
  const BRIEF = { promise: 'The owner sees the month\'s profit without opening a spreadsheet', summary: 's' };
  const scope = (criteria: unknown[]) => normalizeScopeResult({ status: 'complete', size: 'large', brief: BRIEF, criteria });
  const wrong: string[] = [];
  for (const verify of ['test', 'checklist'] as const) {
    const cases: [string, Record<string, unknown>, RegExp | null][] = [
      ['not said', { expect: 'x → y' }, /AC-1.*onScreen/],
      ['true with what is seen', { expect: 'type 12.50, press Save → the list shows 12.50', onScreen: true }, null],
      ['true without it', { expect: '', onScreen: true }, /AC-1.*on screen.*(does|sees)/i],
      ['false', { expect: verify === 'test' ? 'the stub receives both memories' : '', onScreen: false }, null],
    ];
    for (const [name, extra, error] of cases) {
      const out = scope([{ text: 'When a thing happens, the system shall answer.', verify, ...extra }]);
      if (error ? !error.test(out.error) : out.error !== '' || out.value?.status !== 'complete') wrong.push(`${verify} / ${name}: ${out.error || 'accepted'}`);
    }
  }
  assert.deepEqual(wrong, []);
  // A command is its own check: nothing to say about a screen.
  assert.equal(scope([{ text: 'The build passes.', verify: 'command', command: 'npm test' }]).error, '');
  // Every unmarked one is named at once, not one per round.
  assert.match(scope([{ text: 'a', expect: 'x', verify: 'test' }, { text: 'b', expect: 'x', verify: 'test', onScreen: false }, { text: 'c', expect: 'x', verify: 'checklist' }]).error, /AC-1, AC-3/);
  // The mark arrives on the criteria the person is shown.
  const ok = scope([{ text: 'a', expect: 'click Save → "Saved" appears', verify: 'test', onScreen: true }, { text: 'b', expect: 'the stub got it', verify: 'test', onScreen: false }]);
  assert.deepEqual((ok.value as { criteria: (Criterion & { onScreen?: boolean })[] }).criteria.map((c) => c.onScreen), [true, false]);
});

test('B: the person may leave the mark unsaid, but "on screen" with nothing to see is refused; the mark survives accepting', () => {
  const kept = acceptedCriteria(NINE);
  assert.equal(kept.error, '');
  assert.deepEqual(kept.criteria.map((c) => (c as Criterion & { onScreen?: boolean }).onScreen), [true, false, undefined, true, false, undefined, undefined, undefined, undefined]);
  const blind = acceptedCriteria([{ text: 'The guide reads clearly.', expect: '', verify: 'checklist', onScreen: true }]);
  assert.match(blind.error, /AC-1.*on screen/i);
});

test('B: the scoper is told — the prompt, its answer shape and the submit tool all carry onScreen, and how to split a behaviour with a hidden half', () => {
  const f = feature(MEMORY);
  const prompt = buildScopePrompt(getPilot(f.pilotId)!, 'req-1');
  assert.match(prompt, /onScreen/);
  assert.match(prompt, /"onScreen": true\|false/, 'the answer shape shows it');
  assert.match(prompt, /what a person does on the page and what they then see/i);
  assert.match(prompt, /stub|request bod/i, 'what does NOT belong in an on-screen Expected is named');
  assert.match(prompt, /two criteria/i, 'a behaviour with an internal half and a visible half');
  const tool = fs.readFileSync(new URL('../src/mcp-server.ts', import.meta.url), 'utf8');
  assert.match(tool.slice(tool.indexOf("'neoncore_submit_goal_pilot'")), /onScreen/);
});

// ── C: what browser QA takes ─────────────────────────────────────────────────────────────

test('C: browser QA takes a criterion unless a command proves it or it is marked not on screen — the 9 shapes', () => {
  const f = feature(normalizeCriteria(NINE));
  // test: true ✓ false ✗ unsaid ✓ · checklist: true ✓ false ✗ unsaid ✓ · command: never
  assert.deepEqual(browserCriteriaOf(f.goalId).map((c) => c.id), ['AC-1', 'AC-3', 'AC-4', 'AC-6']);
  assert.equal(syncFeatureTest(f.goalId)!.test.sentences.length, 4);
  // The report still lists the ones marked not on screen, as that — a person can see why they were not run.
  const report = featureQaOf(f.goalId)!;
  assert.deepEqual(report.criteria.map((c) => `${c.id} ${c.status}`), ['AC-1 not-run', 'AC-2 not-browser', 'AC-3 not-run', 'AC-4 not-run', 'AC-5 not-browser', 'AC-6 not-run']);
  assert.deepEqual(report.criteria.map((c) => c.onScreen), [true, false, null, true, false, null]);
  assert.equal(report.total, 4, 'only what a browser checks is counted');
});

test('C: a feature whose every criterion is marked not on screen has nothing a browser can check — no test, no run, not a failure', () => {
  const f = feature(MEMORY.map((c) => ({ ...c, onScreen: false })) as Criterion[], { built: true });
  assert.equal(syncFeatureTest(f.goalId), null);
  const report = featureQaOf(f.goalId)!;
  assert.equal(report.state, 'no-criteria');
  assert.match(report.note, /nothing a browser can check/i);
  assert.equal(report.criteria.length, 3);
  finishWithReport(f.pilotId);
  assert.deepEqual(delivered, [f.pilotId], 'testers get it at once');
  assert.equal(listRuns(f.targetId).length, 0);
});

// ── D: the author's answer ───────────────────────────────────────────────────────────────

test('D: the cartridge is asked to name the sentences a browser cannot do — not to give up on the whole test', () => {
  const f = feature(MEMORY);
  const run = runFeatureQa(f.goalId);
  const t = getTest(syncFeatureTest(f.goalId)!.test.id)!;
  const target = getTarget(f.targetId)!;
  const prompt = authorPrompt('r', target, t);
  assert.match(prompt, /"notBrowser": \[\s*\{ "sentence": <number>, "reason"/);
  assert.match(prompt, /the other sentences still run/i);
  assert.doesNotMatch(prompt, /"impossible"/, 'the all-or-nothing answer is gone from authoring');
  assert.match(repairPrompt('r', target, t, 0, [], 'gone'), /impossible/, 'a repair may still say the intent cannot be met');
  const tool = fs.readFileSync(new URL('../src/mcp-server.ts', import.meta.url), 'utf8');
  assert.match(tool.slice(tool.indexOf("'neoncore_submit_qa'")).slice(0, 3000), /notBrowser/);
  void run;
});

test('D: an answer that does not say which sentences is refused and the request stays open (bare "impossible" + 4 malformed)', async () => {
  const f = feature(MEMORY);
  const run = runFeatureQa(f.goalId);
  await qaSettled();
  const req = pendingAuthor(run.id)!;
  const bad: [string, unknown, RegExp][] = [
    ['bare impossible', { impossible: 'AC-1 and AC-3 cannot be done in a browser' }, /notBrowser.*sentence/],
    ['a sentence that is not there', { cache: [[], actionsFor('AC-2'), []], notBrowser: [{ sentence: 1, reason: 'x' }, { sentence: 7, reason: 'x' }] }, /sentence 7/],
    ['no reason', { cache: [[], actionsFor('AC-2'), []], notBrowser: [{ sentence: 1, reason: '  ' }, { sentence: 3, reason: 'x' }] }, /sentence 1.*reason/],
    ['actions for a sentence named not-browser', { cache: [actionsFor('AC-1'), actionsFor('AC-2'), []], notBrowser: [{ sentence: 1, reason: 'x' }, { sentence: 3, reason: 'x' }] }, /sentence 1.*(both|empty)/],
    ['an empty list nobody explained', { cache: [[], actionsFor('AC-2'), []], notBrowser: [{ sentence: 1, reason: 'x' }] }, /sentence 3/],
  ];
  const wrong: string[] = [];
  for (const [name, body, why] of bad) {
    try { submitQaResult(req.id, body); wrong.push(`${name}: accepted`); }
    catch (err) { if (!why.test((err as Error).message)) wrong.push(`${name}: ${(err as Error).message}`); }
    if (pendingAuthor(run.id)?.id !== req.id) wrong.push(`${name}: the request did not stay open`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(resultsOf(run.id)[0].status, 'authoring', 'nothing failed meanwhile');
});

// ── E: where the feature ends up ─────────────────────────────────────────────────────────

test('E1: sentences named not-browser do not run and do not count — the others pass, so the feature passes and goes to testers; remembered next time', async () => {
  const f = feature(MEMORY, { built: true });
  finishWithReport(f.pilotId);
  await qaSettled();
  const run = listRuns(f.targetId)[0];
  submitQaResult(pendingAuthor(run.id)!.id, SOME);
  await qaSettled();
  assert.deepEqual(driven, [[syncFeatureTest(f.goalId)!.test.sentences[1]]], 'the browser was given AC-2 only');
  assert.equal(getRun(run.id)!.status, 'passed');
  assert.equal(resultsOf(run.id)[0].status, 'passed');
  const report = featureQaOf(f.goalId)!;
  assert.deepEqual(rows(f.goalId), ['AC-1 not-browser', 'AC-2 passed', 'AC-3 not-browser']);
  assert.deepEqual(report.criteria.map((c) => c.error), [WHY[1], '', WHY[3]], 'each says why, in the cartridge\'s words');
  assert.equal(`${report.passed}/${report.total}`, '1/1');
  assert.equal(report.state, 'passed');
  assert.match(report.criteria[1].screenshot, /step-/, 'AC-2 keeps its own screenshot');
  assert.deepEqual(delivered, [f.pilotId]);
  assert.equal(gateOf(f.goalId)?.state, 'sent');
  // The next run asks nobody: what the cartridge said about each sentence is kept on the test.
  driven = [];
  const again = runFeatureQa(f.goalId);
  await qaSettled();
  assert.equal(getRun(again.id)!.aiCalls, 0);
  assert.equal(getRun(again.id)!.status, 'passed');
  assert.equal(driven[0].length, 1);
  assert.deepEqual(rows(f.goalId), ['AC-1 not-browser', 'AC-2 passed', 'AC-3 not-browser']);
});

test('E2: a sentence that runs and fails still fails the feature — for that criterion alone', async () => {
  const f = feature(MEMORY, { built: true });
  broken = new Set(['AC-2']);
  finishWithReport(f.pilotId);
  await qaSettled();
  const run = listRuns(f.targetId)[0];
  submitQaResult(pendingAuthor(run.id)!.id, SOME);
  await qaSettled();
  assert.equal(getRun(run.id)!.status, 'failed');
  const report = featureQaOf(f.goalId)!;
  assert.deepEqual(rows(f.goalId), ['AC-1 not-browser', 'AC-2 failed', 'AC-3 not-browser']);
  assert.equal(report.state, 'failed');
  assert.equal(`${report.passed}/${report.total}`, '0/1');
  assert.deepEqual(delivered, [], 'not given to testers');
  assert.equal(gateOf(f.goalId)?.state, 'failed');
  // Sent back for AC-2 only: the fix stage is not asked to make a request body visible.
  const fix = stagesOf(f.pilotId).filter((s) => s.key.startsWith('qa-fix'));
  assert.equal(fix.length, 1);
  assert.match(JSON.stringify(fix[0]), /AC-2/);
  assert.doesNotMatch(JSON.stringify(fix[0]), /AC-1|AC-3/);
});

test('E3: every sentence not a browser check is NOT a failure — the test says so, the run ends without a verdict, testers get the feature', async () => {
  const f = feature(MEMORY, { built: true });
  finishWithReport(f.pilotId);
  await qaSettled();
  const run = listRuns(f.targetId)[0];
  submitQaResult(pendingAuthor(run.id)!.id, ALL);
  await qaSettled();
  assert.deepEqual(driven, [], 'no browser was started for nothing');
  assert.equal(resultsOf(run.id)[0].status, 'not_browser');
  assert.equal(getRun(run.id)!.status, 'completed');
  assert.match(getRun(run.id)!.summary, /nothing a browser can check/i);
  const report = featureQaOf(f.goalId)!;
  assert.equal(report.state, 'no-criteria');
  assert.match(report.note, /nothing a browser can check/i);
  assert.deepEqual(rows(f.goalId), ['AC-1 not-browser', 'AC-2 not-browser', 'AC-3 not-browser']);
  assert.equal(report.criteria[1].error, 'the QA instance has no search engine');
  assert.equal(`${report.passed}/${report.total}`, '0/0');
  assert.deepEqual(delivered, [f.pilotId], 'not held, not failed');
  assert.equal(gateOf(f.goalId)?.state, 'sent');
  assert.equal(stagesOf(f.pilotId).filter((s) => s.key.startsWith('qa-fix')).length, 0, 'nothing is sent back to be fixed');
  assert.doesNotMatch(getPilot(f.pilotId)!.attention, /QA/, 'nothing is asked of the person');
  // A hand-written test behaves the same: neither passed nor failed.
  const manual = createTest({ targetId: f.targetId, sentences: ['Verify the log has an entry'] });
  const mrun = startRun({ targetId: f.targetId, kind: 'run', testIds: [manual.id] });
  await qaSettled();
  submitQaResult(pendingAuthor(mrun.id)!.id, { cache: [[]], notBrowser: [{ sentence: 1, reason: 'a log file is not a page' }] });
  await qaSettled();
  assert.equal(getRun(mrun.id)!.status, 'completed');
});

test('E3: in a run of several tests, one with nothing a browser can check neither passes nor fails the run', async () => {
  const f = feature(MEMORY);
  const other = createTest({ targetId: f.targetId, sentences: ['Verify the title is shown'], cache: [actionsFor('title')] });
  const mine = syncFeatureTest(f.goalId)!.test;
  const run = startRun({ targetId: f.targetId, kind: 'run', testIds: [mine.id, other.id] });
  await qaSettled();
  submitQaResult(pendingAuthor(run.id)!.id, ALL);
  await qaSettled();
  assert.equal(getRun(run.id)!.status, 'passed');
  assert.match(getRun(run.id)!.summary, /1\/1 passed/);
  assert.match(getRun(run.id)!.summary, /1 with nothing a browser can check/);
});

test('E4: a person marks an old contract\'s criteria — the contract stays locked, QA stops sending those sentences, and a failed feature with nothing left to check goes out', async () => {
  const f = feature(MEMORY, { built: true });
  broken = new Set(['AC-1', 'AC-3']);
  finishWithReport(f.pilotId);
  await qaSettled();
  const run = listRuns(f.targetId)[0];
  submitQaResult(pendingAuthor(run.id)!.id, { cache: MEMORY.map((c) => actionsFor(c.id)) });
  await qaSettled();
  assert.equal(featureQaOf(f.goalId)!.state, 'failed');
  const before = getContract(f.pilotId)!;

  const marked = markOnScreen(f.goalId, { 'AC-1': false, 'AC-3': false, 'AC-2': true });
  const contract = getContract(f.pilotId)!;
  assert.deepEqual(contract.criteria.map((c) => (c as Criterion & { onScreen?: boolean }).onScreen), [false, true, false]);
  assert.equal(contract.criteriaHash, before.criteriaHash);
  assert.equal(contract.status, before.status);
  assert.equal(contract.version, before.version);
  assert.deepEqual(browserCriteriaOf(f.goalId).map((c) => c.id), ['AC-2']);
  assert.deepEqual(marked.criteria.map((c) => `${c.id} ${c.status}`), ['AC-1 not-browser', 'AC-2 not-run', 'AC-3 not-browser']);
  assert.equal(syncFeatureTest(f.goalId)!.test.sentences.length, 1);
  // Taking a mark back (null) makes it "not said" again.
  assert.deepEqual(markOnScreen(f.goalId, { 'AC-3': null }).criteria.map((c) => c.onScreen), [false, true, null]);
  // Refused: a criterion that is not there, a value that is not a mark, and "on screen" with nothing to see.
  assert.throws(() => markOnScreen(f.goalId, { 'AC-9': false }), /AC-9/);
  assert.throws(() => markOnScreen(f.goalId, { 'AC-1': 'yes' as never }), /true, false or null/);
  assert.throws(() => markOnScreen('nope', { 'AC-1': false }), /not found/);

  // Nothing left for a browser: no longer failed, and the testers get it.
  assert.deepEqual(delivered, []);
  const none = markOnScreen(f.goalId, { 'AC-1': false, 'AC-2': false, 'AC-3': false });
  assert.equal(none.state, 'no-criteria');
  settleGate(f.goalId);
  assert.deepEqual(delivered, [f.pilotId]);
  assert.equal(gateOf(f.goalId)?.state, 'sent');
});

test('E4: marking a criterion "on screen" makes the cartridge look at it again — what it said before is forgotten', async () => {
  const f = feature(MEMORY);
  const run = runFeatureQa(f.goalId);
  await qaSettled();
  submitQaResult(pendingAuthor(run.id)!.id, ALL);
  await qaSettled();
  assert.equal(featureQaOf(f.goalId)!.state, 'no-criteria');
  // The QA instance has a search engine now: the person says AC-2 is on screen.
  const row = markOnScreen(f.goalId, { 'AC-2': true });
  assert.notEqual(row.state, 'no-criteria');
  assert.deepEqual(row.criteria.map((c) => c.status), ['not-run', 'not-run', 'not-run']);
  const again = runFeatureQa(f.goalId);
  await qaSettled();
  assert.ok(pendingAuthor(again.id), 'the cartridge is asked again');
  submitQaResult(pendingAuthor(again.id)!.id, SOME);
  await qaSettled();
  assert.deepEqual(rows(f.goalId), ['AC-1 not-browser', 'AC-2 passed', 'AC-3 not-browser']);
});

test('E: a criterion scoping marked on screen that the cartridge could not check is not hidden — the note names it', async () => {
  const f = feature(MEMORY.map((c) => ({ ...c, onScreen: true })) as Criterion[]);
  const run = runFeatureQa(f.goalId);
  await qaSettled();
  submitQaResult(pendingAuthor(run.id)!.id, SOME);
  await qaSettled();
  const report = featureQaOf(f.goalId)!;
  assert.equal(report.state, 'passed');
  assert.match(report.note, /AC-1, AC-3.*marked on screen/i);
});
