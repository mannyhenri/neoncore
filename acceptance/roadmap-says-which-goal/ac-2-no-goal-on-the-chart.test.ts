/**
 * AC-2 (server half): "Mark no goal" on the epic "Reporting" in the Goal stage, and the chart the
 * roadmap draws says that epic and each of its 3 features serve no goal, while "The delivery score"
 * still serves it. "Mark as serving" takes it back.
 *
 *   cd server && NODE_ENV=test node --import tsx --test ../acceptance/roadmap-says-which-goal/ac-2-no-goal-on-the-chart.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOAL_NAME, epic, epicNamed, feature, project, serveGoal, withApp } from './helpers.ts';

test('AC-2: an epic marked "no goal" in the Goal stage, and its 3 features, say so on the chart; marking it as serving takes it back', async () => {
  const p = project('Neoncore');
  const score = epic(p, 'The delivery score');
  const reporting = epic(p, 'Reporting');
  feature(p, 'The score of one feature', { epicId: score });
  feature(p, 'The score of a release', { epicId: score });
  for (const name of ['The reporting page', 'Cost by goal', 'Export a report']) feature(p, name, { epicId: reporting });
  serveGoal(p);
  const read = (c: Awaited<ReturnType<Parameters<Parameters<typeof withApp>[0]>[0]['chart']>>, name: string) => {
    const e = epicNamed(c, name);
    return { epic: e.serves, features: e.features.map((f) => f.serves) };
  };

  await withApp(async (api) => {
    await api.markEpic(reporting, false);
    let chart = await api.chart(p);
    assert.deepEqual(read(chart, 'Reporting'), { epic: false, features: [false, false, false] });
    assert.deepEqual(read(chart, 'The delivery score'), { epic: true, features: [true, true] });
    assert.equal(chart.goal?.name, GOAL_NAME, 'the chart still names the goal the other epics serve');

    await api.markEpic(reporting, true);
    chart = await api.chart(p);
    assert.deepEqual(read(chart, 'Reporting'), { epic: true, features: [true, true, true] });
    assert.deepEqual(read(chart, 'The delivery score'), { epic: true, features: [true, true] });
  });
});
