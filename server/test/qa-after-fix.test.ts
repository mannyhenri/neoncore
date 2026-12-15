/**
 * AFTER AN AUTOMATIC FIX (the owner's choice: "auto-done, merge after QA").
 *
 * The fix loop (lib/qa/fix-loop.ts) reopens a feature and adds a fix stage. SCOPE — what happens next:
 *   1. its pipeline completes → the feature is marked done again by itself, at the moment the fix
 *      finished (so the preview that finish started counts) — QA re-runs for that finish;
 *   2. QA passes for that finish → its PR is merged (shipOnDone) — and only then;
 *   3. QA fails → nothing merged (the fix loop sends it back, at most MAX_QA_FIXES times);
 *   4. QA could not run (error) → held, the owner told; no QA at all within 30 min → merged, said so;
 *   5. a feature reopened BY A PERSON is never marked done by itself; marking done by hand clears it;
 *   6. a feature the fix loop reopened before this existed is caught up.
 */
import './helpers/isolated-db.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { createPilotRow, getPilot, stagesOf, setPhase } from '../src/lib/goal-pilot.js';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.js';
import { sendFeatureBack } from '../src/lib/qa/fix-loop.js';
import { sweepAfterFix, setShipperForTests, fixStateOf, NO_QA_SHIP_MS, backfillFixStates } from '../src/lib/qa/after-fix.js';
import { epicFinishedAt } from '../src/lib/qa/epic-qa-store.js';
import { needsYou } from '../src/lib/needs-you.js';

installStubIO();
after(() => stopGoalPilotRunner());
const shipped: string[] = [];
setShipperForTests(async (goalId) => { shipped.push(goalId); });

const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
let n = 0;
const P = 'af-proj';
db.prepare(`INSERT INTO projects (id, name, primary_repo, created_at, updated_at) VALUES (?, 'Shop', '/code/shop', ?, ?)`).run(P, iso(), iso());

/** A done feature in no epic, whose pipeline completed: build + review. */
function feature() {
  const goalId = `af-g-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, status, created_at, updated_at, project_id, origin, done_at) VALUES (?, ?, 'achieved', ?, ?, ?, 'planned', ?)`)
    .run(goalId, `Feature ${n}`, iso(), iso(), P, iso(3_600_000));
  const pilot = createPilotRow({ goalId, plannerAgentId: 'nobody', intake: { goal: 'x' } });
  const add = (position: number, kind: string, key: string) => db.prepare(`INSERT INTO goal_pilot_stages (id, pilot_id, position, kind, stage_key, template_id, template_name, title, why, focus, repo_path, agent_type, project_id, status, participants, skip_steps)
    VALUES (?, ?, ?, ?, ?, '', 'Feature: Build', ?, '', '', '/code/shop', 'claude', ?, 'completed', '[]', '[]')`).run(randomUUID(), pilot.id, position, kind, key, key, P);
  add(0, 'workflow', 's1'); add(1, 'review', 'review');
  setPhase(pilot.id, 'completed');
  return { goalId, pilotId: pilot.id };
}
const goal = (id: string) => db.prepare('SELECT status, done_at FROM goals WHERE id = ?').get(id) as { status: string; done_at: string };
/** The fix's stages finish and the pipeline completes, `msAgo`. */
function fixFinishes(pilotId: string, msAgo = 0) {
  for (const s of stagesOf(pilotId)) db.prepare(`UPDATE goal_pilot_stages SET status = 'completed' WHERE id = ?`).run(s.id);
  db.prepare(`UPDATE goal_pilots SET phase = 'completed', completed_at = ?, updated_at = ? WHERE id = ?`).run(iso(msAgo), iso(msAgo), pilotId);
}
function epicRun(goalId: string, status: string) {
  db.prepare(`INSERT INTO epic_qa_runs (id, epic_id, project_id, for_finished_at, status, checks, summary, error, started_at, finished_at) VALUES (?, ?, ?, ?, ?, '[]', '', '', ?, ?)`)
    .run(randomUUID(), goalId, P, epicFinishedAt(goalId), status, iso(), status === 'running' ? '' : iso());
}
const sendBack = (goalId: string) => sendFeatureBack(goalId, 'Epic QA', [{ criterionId: 'AC-1', text: 'The total is right', error: 'got 11.99' }]);

test('1/2 · the fix completes → done again by itself, at the fix\'s finish; merged once QA passes for that finish', async () => {
  const f = feature();
  assert.equal(sendBack(f.goalId), 'sent');
  assert.equal(fixStateOf(f.goalId), 'fixing');
  await sweepAfterFix();
  assert.equal(goal(f.goalId).status, 'active', 'still being fixed: nothing happens');

  fixFinishes(f.pilotId, 30_000);
  await sweepAfterFix();
  const g = goal(f.goalId);
  assert.equal(g.status, 'achieved');
  assert.equal(g.done_at, getPilot(f.pilotId)!.completedAt, 'done at the moment the fix finished');
  assert.equal(fixStateOf(f.goalId), 'awaiting_qa');
  assert.deepEqual(shipped, [], 'nothing merged before QA');

  epicRun(f.goalId, 'running');
  await sweepAfterFix();
  assert.deepEqual(shipped, [], 'QA still running');
  epicRun(f.goalId, 'passed');
  await sweepAfterFix();
  assert.deepEqual(shipped, [f.goalId], 'QA passed: merged');
  assert.equal(fixStateOf(f.goalId), '');
  await sweepAfterFix();
  assert.equal(shipped.length, 1, 'once');
});

test('3 · QA fails again → nothing merged; the loop sends it back', async () => {
  shipped.length = 0;
  const f = feature();
  sendBack(f.goalId);
  fixFinishes(f.pilotId, 30_000);
  await sweepAfterFix();
  epicRun(f.goalId, 'failed');
  await sweepAfterFix();
  assert.deepEqual(shipped, []);
  assert.equal(sendBack(f.goalId), 'sent', 'the fix loop takes it from here');
  assert.equal(fixStateOf(f.goalId), 'fixing');
  assert.equal(stagesOf(f.pilotId).filter((s) => s.key.startsWith('qa-fix')).length, 2);
});

test('4 · QA could not run → held and the owner told; no QA at all for 30 min → merged, and said', async () => {
  shipped.length = 0;
  const e = feature();
  sendBack(e.goalId); fixFinishes(e.pilotId, 30_000); await sweepAfterFix();
  epicRun(e.goalId, 'error');
  await sweepAfterFix();
  assert.deepEqual(shipped, []);
  assert.match(getPilot(e.pilotId)!.attention, /QA could not run/);
  assert.ok(JSON.stringify(needsYou()).includes('QA could not run for the fixed feature'), 'it waits on the owner in Needs you');

  const q = feature();
  sendBack(q.goalId); fixFinishes(q.pilotId, NO_QA_SHIP_MS + 60_000); await sweepAfterFix();
  assert.equal(goal(q.goalId).status, 'achieved');
  await sweepAfterFix();
  assert.deepEqual(shipped, [q.goalId], 'nothing checked it for 30 minutes: merged, as marking it done would have');
});

test('5 · a feature a PERSON reopened is never marked done by itself', async () => {
  shipped.length = 0;
  const f = feature();
  db.prepare(`UPDATE goals SET status = 'active', done_at = '' WHERE id = ?`).run(f.goalId);
  await sweepAfterFix();
  assert.equal(goal(f.goalId).status, 'active');
  assert.equal(fixStateOf(f.goalId), '');
});

test('6 · caught up: a feature the fix loop reopened before this existed, its fix already finished', async () => {
  shipped.length = 0;
  const f = feature();
  sendBack(f.goalId);
  db.prepare(`UPDATE goals SET qa_fix_state = '' WHERE id = ?`).run(f.goalId);   // as it was before
  fixFinishes(f.pilotId, 60_000);
  backfillFixStates();
  assert.equal(fixStateOf(f.goalId), 'fixing');
  await sweepAfterFix();
  assert.equal(goal(f.goalId).status, 'achieved');
});
