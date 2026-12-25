/**
 * AC-5 — When the switch is turned off, the system shall let the feature under way finish and start no other.
 * Expected: F1 under way, switch turned off → F1's pilot is not cancelled and finishes; after F1 is
 * delivered and 3 sweeps, no pilot exists for F2-F5 and the note reads 'Stopped'.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/run-the-list-ac-5-switch-off.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, epic, feature, finish, started, sweeps, pilotsOf } from './helpers/run-the-list.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

test("AC-5 · switched off with F1 under way: F1 carries on and finishes, F2-F5 never start, the note reads 'Stopped'", async () => {
  const lr = await import('../src/lib/list-run.ts');
  const { pid, agent } = setup();
  const e = epic(pid, 'Work');
  const f1 = feature(pid, e, 'F1');
  const rest = ['F2', 'F3', 'F4', 'F5'].map((n) => feature(pid, e, n));
  assert.equal(lr.startListRun(pid, agent).started, f1);

  lr.stopListRun(pid);
  const p = pilotsOf(f1);
  assert.equal(p.length, 1);
  assert.notEqual(p[0].phase, 'cancelled', "turning the switch off cancelled F1's pilot");
  assert.equal(lr.listRunOf(pid).running, false);

  finish(f1);
  assert.equal(pilotsOf(f1)[0].phase, 'completed', 'F1 did not finish');
  await sweeps(3, lr);

  assert.deepEqual(started(rest), [], 'a feature started after the switch was turned off');
  const run = lr.listRunOf(pid);
  assert.equal(run.running, false);
  assert.equal(run.note, 'Stopped');
  stopGoalPilotRunner();
});
