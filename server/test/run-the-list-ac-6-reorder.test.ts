/**
 * AC-6 — When the list is reordered or a feature added during a run, the system shall follow the new
 * order from the next feature.
 * Expected: F1 under way, F5 moved to the top of the list → when F1 is delivered, F5 starts next; a new
 * feature F6 added at the top during F5 → F6 starts after F5.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/run-the-list-ac-6-reorder.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, epic, feature, finish, moveTo, started, sweeps } from './helpers/run-the-list.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

test('AC-6 · F5 moved to the top during F1 starts next; F6 added at the top during F5 starts after it', async () => {
  const lr = await import('../src/lib/list-run.ts');
  const { pid, agent } = setup();
  const e = epic(pid, 'Work');
  const [f1, f2, f3, f4, f5] = ['F1', 'F2', 'F3', 'F4', 'F5'].map((n) => feature(pid, e, n));
  assert.equal(lr.startListRun(pid, agent).started, f1);

  moveTo(f5, -1);            // F5 to the top, F1 under way
  finish(f1);
  await sweeps(1, lr);
  assert.equal(lr.listRunOf(pid).current, f5, 'F5, moved to the top, did not start next');
  assert.deepEqual(started([f2, f3, f4]), []);

  const f6 = feature(pid, e, 'F6');
  moveTo(f6, -2);            // a new feature at the top, F5 under way
  await sweeps(1, lr);
  assert.equal(lr.listRunOf(pid).current, f5, 'F5 was left before it finished');
  finish(f5);
  await sweeps(1, lr);
  assert.equal(lr.listRunOf(pid).current, f6, 'F6, added at the top, did not start after F5');
  assert.deepEqual(started([f2, f3, f4]), []);
  stopGoalPilotRunner();
});
