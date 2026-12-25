/**
 * AC-2 — When a running feature passes its checks and QA, the system shall mark it done and start the
 * next without being asked.
 * Expected: F1's pipeline finishes with checks and QA passed at 14:02 → F1 delivered; F2 has a Goal Pilot
 * started by 14:03 with no action from the person.
 *
 * "Passed its QA": its QA gate is 'sent' (given to the testers). While its QA is still 'testing' the run
 * waits and F1 is not marked done. The live sweep runs at least once a minute (LIST_RUN_SWEEP_MS).
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/run-the-list-ac-2-done-next.test.ts
 */
import './helpers/isolated-db.ts';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setup, epic, feature, finish, gate, goalRow, started, pilotsOf } from './helpers/run-the-list.ts';
import { needsYou } from '../src/lib/needs-you.ts';
import { chartOf } from '../src/lib/roadmap.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

test('AC-2 · F1 passes its checks and QA at 14:02 → F1 done; F2 started by 14:03, with nothing pressed', async () => {
  const lr = await import('../src/lib/list-run.ts');
  assert.ok(lr.LIST_RUN_SWEEP_MS > 0 && lr.LIST_RUN_SWEEP_MS <= 60_000, `the sweep runs every ${lr.LIST_RUN_SWEEP_MS} ms: the next feature could start more than a minute late`);

  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-24T13:00:00.000Z') });
  try {
    const { pid, agent } = setup();
    const e = epic(pid, 'Work');
    const f1 = feature(pid, e, 'F1');
    const f2 = feature(pid, e, 'F2');
    feature(pid, e, 'F3');
    assert.equal(lr.startListRun(pid, agent).started, f1);

    // The pipeline finished at 14:00, its QA still running: not done, nothing else starts.
    mock.timers.setTime(Date.parse('2026-12-24T14:00:00.000Z'));
    const p1 = finish(f1, '2026-12-24T14:00:00.000Z');
    gate(f1, p1, 'testing');
    lr.sweepListRuns();
    assert.notEqual(goalRow(f1).status, 'achieved', 'F1 was marked done while its QA was still running');
    assert.deepEqual(pilotsOf(f2), [], 'F2 started before F1 passed its QA');

    // QA passes at 14:02.
    mock.timers.setTime(Date.parse('2026-12-24T14:02:00.000Z'));
    gate(f1, p1, 'sent');
    mock.timers.setTime(Date.parse('2026-12-24T14:02:40.000Z'));
    lr.sweepListRuns();

    const g1 = goalRow(f1);
    assert.equal(g1.status, 'achieved', 'F1 was not marked done');
    assert.ok(g1.done_at && g1.done_at <= '2026-12-24T14:03:00.000Z', `F1 done_at is ${g1.done_at}`);
    const f1Chart = chartOf(pid)!.epics[0].features.find((f) => f.id === f1)!;
    assert.equal(f1Chart.state, 'delivered');
    assert.equal(needsYou().filter((i) => i.goalId === f1 && i.kind === 'mark-done').length, 0, 'the person is still asked to mark F1 done');

    const p2 = pilotsOf(f2);
    assert.equal(p2.length, 1, 'F2 has no Goal Pilot');
    assert.ok(p2[0].createdAt <= '2026-12-24T14:03:00.000Z', `F2 started at ${p2[0].createdAt}`);
    assert.equal(p2[0].plannerAgentId, agent);
    assert.equal(p2[0].involvement, 'balanced');
    assert.equal(started([f1, f2]).length, 2);
  } finally {
    mock.timers.reset();
    stopGoalPilotRunner();
  }
});
