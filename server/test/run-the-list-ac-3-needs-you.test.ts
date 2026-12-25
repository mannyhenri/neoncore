/**
 * AC-3 — When a feature needs the person, the system shall pause the run, put one item in Needs you
 * naming the feature and the question, and continue when it is answered.
 * Expected: F1's pilot asks 'Which planner?' → run note 'Paused: F1 needs you'; Needs you holds exactly
 * 1 item naming F1 and 'Which planner?' after 3 sweeps; no other feature starts; answering it → the item
 * is gone and the run continues on F1.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/run-the-list-ac-3-needs-you.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, epic, feature, ask, started, sweeps, pilotsOf } from './helpers/run-the-list.ts';
import { needsYou } from '../src/lib/needs-you.ts';
import { recordAnswers } from '../src/lib/goal-pilot.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

test("AC-3 · F1 asks 'Which planner?': the run pauses with one Needs you item; the answer lets it go on with F1", async () => {
  const lr = await import('../src/lib/list-run.ts');
  const { pid, agent } = setup();
  const e = epic(pid, 'Work');
  const f1 = feature(pid, e, 'F1');
  const f2 = feature(pid, e, 'F2');
  const f3 = feature(pid, e, 'F3');
  assert.equal(lr.startListRun(pid, agent).started, f1);

  const pilotId = ask(f1, 'planner', 'Which planner?');
  await sweeps(3, lr);

  const run = lr.listRunOf(pid);
  assert.equal(run.running, true, 'a pause is not the switch going off');
  assert.equal(run.note, 'Paused: F1 needs you');
  assert.equal(run.current, f1);

  const items = needsYou().filter((i) => i.goalId === f1);
  assert.equal(items.length, 1, `Needs you holds ${items.length} items for F1: ${items.map((i) => i.what).join(' | ')}`);
  assert.equal(items[0].title, 'F1');
  assert.ok(items[0].what.includes('Which planner?'), `the item does not name the question: "${items[0].what}"`);
  assert.deepEqual(started([f2, f3]), [], 'another feature started while F1 waits for the person');

  recordAnswers(pilotId, { planner: { value: 'The project cartridge' } });
  await sweeps(1, lr);

  assert.equal(needsYou().filter((i) => i.goalId === f1).length, 0, 'the item is still there after the answer');
  const after = lr.listRunOf(pid);
  assert.equal(after.running, true);
  assert.equal(after.current, f1, 'the run did not go on with F1');
  assert.equal(after.note, 'Running: F1');
  assert.equal(pilotsOf(f1).length, 1, 'F1 was started over instead of continued');
  assert.deepEqual(started([f2, f3]), []);
  stopGoalPilotRunner();
});
