/**
 * AC-1: a goal waiting for its measure after a release is in Needs you WITH the goal's id, so the
 * item opens the goal (the dashboard links on objectiveId) and the project's Measure stage counts it.
 *
 *   cd server && NODE_ENV=test node --import tsx --test ../acceptance/measure-checkin-after-release/ac-1-needs-you-opens-the-goal.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, epic, feature, goal, project, withApp } from './helpers.ts';
import { stageReadings } from '../../dashboard/src/lib/projectStages.ts';

test('AC-1: the measure item in Needs you carries its goal, before and after the check-in, and the Measure stage counts it', async (t) => {
  const time = clock(t);
  const p = project('Neoncore');
  const a = epic(p, 'The delivery score');
  const f = feature(p, 'The score of one feature', a);
  const g = goal();

  await withApp(async (api) => {
    await api.attach(g, p, 'all');
    time.next();
    assert.deepEqual(await api.release(p, '1.1.0', f, 'The score of one feature'), { status: 200, shipped: 1 });
    time.next();

    let mine = await api.needsOf(g);
    assert.deepEqual(mine.map((i) => i.kind), ['measure-checkin'], 'one item: the ask for the number');
    assert.equal(mine[0].objectiveId, g, 'the ask carries the id of its goal');

    const measure = stageReadings({ projectId: p, features: [], needs: await api.needs() as never, serving: await api.serving(p) as never })
      .find((s) => s.stage === 'measure');
    assert.equal(measure?.you, 1, 'the Measure stage of the project counts 1 for you');

    await api.checkIn(g, 100);
    time.next();
    mine = await api.needsOf(g);
    assert.deepEqual(mine.map((i) => i.kind), ['measure-flat'], 'the number did not move (100 to 100)');
    assert.equal(mine[0].objectiveId, g, 'the flag carries the id of its goal');
  });
});
