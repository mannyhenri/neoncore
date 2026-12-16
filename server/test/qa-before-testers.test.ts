/**
 * QA BEFORE TESTERS (lib/qa/delivery-gate.ts). REQUESTED (2026-12-16): "I want automated QA to
 * run after each feature, and then once proven working the testers have the published update to
 * test it with."
 *
 * A feature's pipeline finishes ─► its QA test runs, off its branch ─► passed: testers get it
 *                                                                   ─► failed: sent back to be fixed,
 *                                                                      QA again when the fix finishes
 *                                                                   ─► could not run: held, the owner told
 *
 * SET-BASED: every way a finished feature can stand towards QA × whether testers get it.
 *   1 no QA target                      delivered at once (nothing can prove it)
 *   2 no criteria a browser can check   delivered at once
 *   3 QA passes                         held while it runs, delivered once it passed
 *   4 QA fails                          not delivered; a fix stage; delivered after the fix passes QA
 *   5 QA fails at the fix limit         not delivered; the owner's call
 *   6 QA could not run                  not delivered; a run by hand that passes delivers it
 *   7 already delivered                 a later passing run does not deliver it again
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
import { createTarget, listRuns } from '../src/lib/qa/store.ts';
import { submitQaResult, qaSettled, cancelRun } from '../src/lib/qa/engine.ts';
import { setQaRunner } from '../src/lib/qa/runner.ts';
import { setQaSender, requestsOf } from '../src/lib/qa/dispatch.ts';
import { createPilotRow, setPhase, stagesOf, getPilot } from '../src/lib/goal-pilot.ts';
import { finishWithReport, onFeatureDelivered, stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';
import { createContract } from '../src/lib/acceptance-contract.ts';
import { runFeatureQa, featureQaReport } from '../src/lib/qa/feature-link.ts';
import { MAX_QA_FIXES } from '../src/lib/qa/fix-loop.ts';
import { gateOf, sweepDeliveryGates } from '../src/lib/qa/delivery-gate.ts';
import { needsYou } from '../src/lib/needs-you.ts';

installStubIO();
after(() => stopGoalPilotRunner());
process.env.NEONCORE_QA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-gate-'));

const AGENT = 'qa-gate-cartridge';
db.prepare(`INSERT OR REPLACE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, agent_type) VALUES (?, 'box/app', 'box', '/tmp/app', 'app', 'idle', ?, 'claude')`)
  .run(AGENT, new Date().toISOString());
setQaSender(() => ({ ok: true }));
let broken = new Set<string>();
setQaRunner(async (spec: RunnerSpec): Promise<RunnerResult> => {
  const steps: RunnerResult['steps'] = spec.cache.map((actions, index) => {
    const bad = actions.find((a) => a.do === 'expect' && a.target && broken.has(String(a.target.name)));
    return bad
      ? { index, sentence: spec.sentences[index], status: 'failed' as const, error: `expected ${(bad as { target: { name: string } }).target.name} to be visible`, screenshot: `step-${index}.png` }
      : { index, sentence: spec.sentences[index], status: 'passed' as const, screenshot: `step-${index}.png` };
  });
  return { status: steps.some((s) => s.status === 'failed') ? 'failed' : 'passed', steps, console: [], network: [], trace: '', durationMs: 1 };
});

/** What reached the testers: the pilots the runner's listeners (the tester loop's previews) were told of. */
let delivered: string[] = [];
onFeatureDelivered((pilotId) => { delivered.push(pilotId); });
beforeEach(() => { broken = new Set(); delivered = []; });

type Criteria = { id: string; text: string; expect: string; verify: 'test' | 'checklist' | 'command' }[];
const BROWSER: Criteria = [
  { id: 'AC-1', text: 'Saving an expense of 12.50 lists it.', expect: '12.50 in the list', verify: 'test' },
  { id: 'AC-2', text: 'The guide reads clearly.', expect: '', verify: 'checklist' },
];
const COMMAND_ONLY: Criteria = [{ id: 'AC-1', text: 'npm run check exits 0', expect: '', verify: 'command' }];

let n = 0;
/** A feature whose pipeline has just completed (not marked done by anyone), in a project with or without a QA target. */
function built(o: { target?: boolean; criteria?: Criteria; fixesSoFar?: number } = {}) {
  const projectId = `gt-p-${++n}`;
  db.prepare(`INSERT INTO projects (id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,?,'','/tmp/app','#4af',?,?)`).run(projectId, `P${n}`, '2026-01-01', '2026-01-01');
  const targetId = o.target === false ? '' : createTarget({ name: 'App', projectId, baseUrl: 'http://localhost:4061', allowHosts: ['localhost:4061'], agentId: AGENT }).id;
  const goalId = `gt-g-${n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, created_at, updated_at, project_id, position, target_date, origin) VALUES (?,?,'','active',?,?,?,?,'','planned')`)
    .run(goalId, `Feature ${n}`, '2026-01-01', '2026-01-01', projectId, n);
  const pilot = createPilotRow({ goalId, plannerAgentId: AGENT, intake: { goal: 'x' } });
  const criteria = o.criteria ?? BROWSER;
  if (criteria.length) createContract({ pilotId: pilot.id, goalId, criteria, repoPath: '/tmp/app', agentType: 'claude' });
  const add = (position: number, kind: string, key: string) => db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, template_id, template_name, title, why, focus, repo_path, agent_type, project_id, status, participants, skip_steps)
      VALUES (?, ?, ?, ?, ?, '', 'Build', ?, '', '', '/tmp/app', 'claude', ?, 'completed', '[]', '[]')`).run(randomUUID(), pilot.id, position, kind, key, key, projectId);
  add(0, 'workflow', 's1');
  for (let i = 0; i < (o.fixesSoFar ?? 0); i++) add(1 + i, 'workflow', `qa-fix-${i + 1}`);
  add(1 + (o.fixesSoFar ?? 0), 'review', 'review');
  setPhase(pilot.id, 'completed');
  return { projectId, targetId, goalId, pilotId: pilot.id };
}
const cacheFor = (ids: string[]): QaAction[][] => ids.map((id) => [{ do: 'goto', path: '/' }, { do: 'expect', kind: 'visible', target: { name: id } }]);
/** The newest run of the target is taken to its end: the cartridge answers the author request, if one is asked. */
async function settle(targetId: string) {
  await qaSettled();
  const run = listRuns(targetId)[0];
  const req = run ? requestsOf(run.id).find((r) => r.kind === 'author' && r.status === 'pending') : null;
  if (req) submitQaResult(req.id, { cache: cacheFor(['AC-1', 'AC-2']) });
  await qaSettled();
  return listRuns(targetId)[0];
}
/** What the needs-you list asks of the person for this feature. */
const asked = (pilotId: string) => needsYou().filter((i) => i.goalId === getPilot(pilotId)!.goalId && i.kind === 'qa-failed').map((i) => i.what);
const fixStages = (pilotId: string) => stagesOf(pilotId).filter((s) => s.key.startsWith('qa-fix'));
const rowOf = (f: { projectId: string; goalId: string }) => featureQaReport().find((p) => p.projectId === f.projectId)!.features.find((x) => x.goalId === f.goalId)!;

test('1+2 nothing can prove it (no QA target, or no criterion a browser can check): testers get it at once, as before', () => {
  const cases = { 'no target': built({ target: false }), 'no criteria': built({ criteria: [] }), 'command only': built({ criteria: COMMAND_ONLY }) };
  for (const [name, f] of Object.entries(cases)) {
    finishWithReport(f.pilotId);
    assert.deepEqual(delivered.filter((id) => id === f.pilotId), [f.pilotId], `${name}: delivered`);
    assert.equal(f.targetId ? listRuns(f.targetId).length : 0, 0, `${name}: no run`);
    assert.equal(gateOf(f.goalId), null, `${name}: nothing is held`);
  }
});

test('3 QA passes: testers get nothing while it runs, and get it once it passed — the QA page says so', async () => {
  const f = built();
  finishWithReport(f.pilotId);
  assert.deepEqual(delivered, [], 'held: QA has not passed yet');
  assert.equal(listRuns(f.targetId).length, 1, 'its QA run started by itself');
  assert.equal(gateOf(f.goalId)?.state, 'testing');
  assert.match(rowOf(f).testers, /testers get it once QA passes/i);
  const run = await settle(f.targetId);
  assert.equal(run.status, 'passed');
  assert.deepEqual(delivered, [f.pilotId], 'delivered once QA passed');
  assert.equal(gateOf(f.goalId)?.state, 'sent');
  assert.match(rowOf(f).testers, /sent to testers/i);
});

test('4 QA fails: testers do not get it; it is sent back, and after the fix QA runs again — passing delivers it', async () => {
  const f = built();
  broken = new Set(['AC-1']);
  finishWithReport(f.pilotId);
  const failed = await settle(f.targetId);
  assert.equal(failed.status, 'failed');
  assert.deepEqual(delivered, [], 'a failed feature never reaches testers');
  assert.equal(gateOf(f.goalId)?.state, 'failed');
  assert.match(rowOf(f).testers, /not sent to testers/i);
  const fix = fixStages(f.pilotId);
  assert.equal(fix.length, 1, 'a fix stage for the failed criterion');
  assert.match(fix[0].focus, /AC-1/);
  assert.equal(getPilot(f.pilotId)!.phase, 'running', 'its pipeline runs again');
  const g = db.prepare('SELECT status, qa_fix_state FROM goals WHERE id = ?').get(f.goalId) as { status: string; qa_fix_state: string };
  assert.deepEqual([g.status, g.qa_fix_state], ['active', ''], 'it was never done: nothing to reopen, nothing marked done by itself');

  // The fix stage finishes: the pipeline completes again.
  broken = new Set();
  db.prepare(`UPDATE goal_pilot_stages SET status = 'completed' WHERE pilot_id = ?`).run(f.pilotId);
  setPhase(f.pilotId, 'completed');
  finishWithReport(f.pilotId);
  assert.deepEqual(delivered, [], 'held again until QA has re-checked the fix');
  const again = await settle(f.targetId);
  assert.equal(again.status, 'passed');
  assert.notEqual(again.id, failed.id, 'a new run for the new finish');
  assert.deepEqual(delivered, [f.pilotId]);
});

test('5 QA still fails after the fix limit: not sent back again, not sent to testers — the owner is told', async () => {
  const f = built({ fixesSoFar: MAX_QA_FIXES });
  broken = new Set(['AC-2']);
  finishWithReport(f.pilotId);
  await settle(f.targetId);
  assert.deepEqual(delivered, []);
  assert.equal(fixStages(f.pilotId).length, MAX_QA_FIXES, 'no further fix stage');
  assert.match(getPilot(f.pilotId)!.attention, /still fails after/i);
  assert.ok(asked(f.pilotId).some((t) => /still fails after/i.test(t)), 'on the needs-you list');
  assert.equal(gateOf(f.goalId)?.state, 'failed');
});

test('6 QA could not run: testers do not get it and the owner is told; a run by hand that passes delivers it', async () => {
  const f = built();
  finishWithReport(f.pilotId);
  await qaSettled();
  cancelRun(listRuns(f.targetId)[0].id);
  await qaSettled();
  assert.deepEqual(delivered, []);
  assert.equal(gateOf(f.goalId)?.state, 'held');
  assert.match(getPilot(f.pilotId)!.attention, /testers have not got it/i);
  assert.ok(asked(f.pilotId).some((t) => /testers have not got it/i.test(t)), 'on the needs-you list');
  runFeatureQa(f.goalId);
  const run = await settle(f.targetId);
  assert.equal(run.status, 'passed');
  assert.deepEqual(delivered, [f.pilotId]);
  assert.equal(getPilot(f.pilotId)!.attention, '', 'the note is cleared once it went out');
  assert.ok(!asked(f.pilotId).some((t) => /testers have not got it/i.test(t)));
});

test('7 delivered once per finish: a later passing run by hand does not send it to testers again', async () => {
  const f = built();
  finishWithReport(f.pilotId);
  await settle(f.targetId);
  assert.deepEqual(delivered, [f.pilotId]);
  runFeatureQa(f.goalId);
  await settle(f.targetId);
  sweepDeliveryGates();
  assert.deepEqual(delivered, [f.pilotId]);
});

test('a run that ended while nobody was listening (a restart) is picked up by the sweep', async () => {
  const f = built();
  finishWithReport(f.pilotId);
  await qaSettled();
  const run = listRuns(f.targetId)[0];
  // The run ends without its listeners being told, as after a restart.
  db.prepare(`UPDATE qa_runs SET status = 'error', error = 'the server restarted', finished_at = ? WHERE id = ?`).run(new Date().toISOString(), run.id);
  db.prepare(`UPDATE qa_requests SET status = 'failed' WHERE run_id = ?`).run(run.id);
  sweepDeliveryGates();
  assert.equal(gateOf(f.goalId)?.state, 'held');
  assert.deepEqual(delivered, []);
});
