/**
 * AC-7 — When the server restarts during a run, the system shall keep the run and its place.
 * Expected: switch on, F2 under way, the server restarts (module state reset, the sweep started again) →
 * the switch is still on with the same cartridge, F2 is still the feature under way, and no second pilot
 * is started for F2 or any other feature.
 *
 * THE RESTART: a fresh copy of lib/list-run.ts is imported (its module state is new; the database is the
 * same), and its sweep is what moves the run from then on.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/run-the-list-ac-7-restart.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, epic, feature, finish, pilotsOf, sweeps } from './helpers/run-the-list.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

test('AC-7 · after a restart the switch is still on, same cartridge, F2 still under way, no second pilot', async () => {
  const before = await import('../src/lib/list-run.ts');
  const { pid, agent } = setup();
  const e = epic(pid, 'Work');
  const ids = ['F1', 'F2', 'F3', 'F4'].map((n) => feature(pid, e, n));
  const [f1, f2] = ids;
  assert.equal(before.startListRun(pid, agent).started, f1);
  finish(f1);
  before.sweepListRuns();
  assert.equal(before.listRunOf(pid).current, f2, 'F2 is not under way before the restart');
  const pilotsBefore = ids.map((id) => pilotsOf(id).length);

  const after = await import('../src/lib/list-run.ts?restart=1');
  assert.notEqual(after, before, 'the restart did not load a fresh module');
  await sweeps(3, after);

  const run = after.listRunOf(pid);
  assert.equal(run.running, true, 'the switch is off after the restart');
  assert.equal(run.agentId, agent, 'the cartridge changed across the restart');
  assert.equal(run.current, f2, 'F2 is no longer the feature under way');
  assert.deepEqual(ids.map((id) => pilotsOf(id).length), pilotsBefore, 'a pilot was started after the restart');
  assert.deepEqual(pilotsBefore, [1, 1, 0, 0]);
  stopGoalPilotRunner();
});
