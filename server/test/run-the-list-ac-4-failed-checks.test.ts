/**
 * AC-4 — When a feature fails its checks after its fix attempts, the system shall stop the run on it and
 * not mark it done.
 * Expected: F1's pipeline ends with its checks failed after its fix attempts → F1 not delivered, the run
 * starts no other feature, and the note shown with the switch reads 'Paused: F1 failed its checks' with
 * the reason.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/run-the-list-ac-4-failed-checks.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, epic, feature, failChecks, goalRow, started, sweeps } from './helpers/run-the-list.ts';
import { chartOf } from '../src/lib/roadmap.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

const REASON = 'AC-2 still fails after 3 attempts: expected "Paid", got "Due"';

test("AC-4 · F1's checks fail after its fix attempts → F1 stays open, nothing else starts, 'Paused: F1 failed its checks' with the reason", async () => {
  const lr = await import('../src/lib/list-run.ts');
  const { pid, agent } = setup();
  const e = epic(pid, 'Work');
  const f1 = feature(pid, e, 'F1');
  const f2 = feature(pid, e, 'F2');
  const f3 = feature(pid, e, 'F3');
  assert.equal(lr.startListRun(pid, agent).started, f1);

  failChecks(f1, REASON);
  await sweeps(3, lr);

  assert.notEqual(goalRow(f1).status, 'achieved', 'F1 was marked done');
  const state = chartOf(pid)!.epics[0].features.find((f) => f.id === f1)!.state;
  assert.notEqual(state, 'delivered', 'F1 shows as delivered');
  assert.deepEqual(started([f2, f3]), [], 'the run moved on past a feature that failed its checks');

  const run = lr.listRunOf(pid);
  assert.ok(run.note.startsWith('Paused: F1 failed its checks'), `the note reads "${run.note}"`);
  assert.ok(run.note.includes(REASON), `the note does not give the reason: "${run.note}"`);
  assert.equal(run.current, f1);
  stopGoalPilotRunner();
});
