/**
 * AC-1 — When the switch is turned on, the system shall start the first feature in list order that is
 * not done and not waiting on another.
 * Expected: 5 open features F1-F5 in list order, F2 depends on F4 → turning on starts F1; as each is
 * delivered the run starts F3, then F4, then F2, then F5.
 *
 * The list crosses epics: F1-F3 are in the first epic, F4-F5 in the second.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/run-the-list-ac-1-order.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, epic, feature, finish, started } from './helpers/run-the-list.ts';
import { stopGoalPilotRunner } from '../src/lib/goal-pilot-runner.ts';

test('AC-1 · F1 starts first; then F3, F4, F2 (once F4 is delivered), F5 — one at a time, across epics', async () => {
  const { startListRun, sweepListRuns, listRunOf } = await import('../src/lib/list-run.ts');
  const { pid, agent } = setup();
  const e1 = epic(pid, 'First');
  const e2 = epic(pid, 'Second');
  const f1 = feature(pid, e1, 'F1');
  const f2 = feature(pid, e1, 'F2');
  const f3 = feature(pid, e1, 'F3');
  const f4 = feature(pid, e2, 'F4');
  const f5 = feature(pid, e2, 'F5');
  // F2 waits on F4.
  const { planFeature } = await import('../src/lib/roadmap.ts');
  planFeature(f2, { epicId: e1, dependsOn: [f4] });
  const all = [f1, f2, f3, f4, f5];
  const names: Record<string, string> = { [f1]: 'F1', [f2]: 'F2', [f3]: 'F3', [f4]: 'F4', [f5]: 'F5' };

  const out = startListRun(pid, agent);
  assert.equal(out.started, f1, 'turning the switch on did not start F1');
  assert.deepEqual(started(all).map((g) => names[g]), ['F1'], 'more than the first feature started');
  assert.equal(listRunOf(pid).current, f1);
  assert.equal(listRunOf(pid).running, true);

  const order = ['F1'];
  for (let i = 0; i < 4; i++) {
    finish(listRunOf(pid).current);
    sweepListRuns();
    sweepListRuns();   // a second sweep must not start a second feature
    const cur = listRunOf(pid).current;
    assert.ok(cur, `nothing started after ${order.join(', ')}`);
    order.push(names[cur]);
    assert.equal(started(all).length, order.length, `after ${order.join(', ')}: ${started(all).length} features have pilots`);
  }
  assert.deepEqual(order, ['F1', 'F3', 'F4', 'F2', 'F5']);
  stopGoalPilotRunner();
});
