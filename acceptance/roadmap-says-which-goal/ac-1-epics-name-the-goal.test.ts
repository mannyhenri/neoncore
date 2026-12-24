/**
 * AC-1 (server half): when a project serves a goal, the chart the roadmap draws says, for every
 * epic, that it serves that goal, and carries the goal's name and measure to print on the card.
 *
 *   cd server && NODE_ENV=test node --import tsx --test ../acceptance/roadmap-says-which-goal/ac-1-epics-name-the-goal.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOAL_MEASURE, GOAL_NAME, epic, epicNamed, feature, project, serveGoal, withApp } from './helpers.ts';

test('AC-1: every epic of a project that serves a goal says it serves it, and the chart names the goal and its measure', async () => {
  const p = project('Neoncore');
  const goals = epic(p, 'Goals above projects');
  const score = epic(p, 'The delivery score');
  const f1 = feature(p, 'Every epic and feature says which goal it serves', { epicId: goals });
  const f2 = feature(p, 'The score of one feature', { epicId: score });
  const loose = feature(p, 'In no epic');
  serveGoal(p);

  await withApp(async (api) => {
    const chart = await api.chart(p);
    assert.equal(chart.goal?.name, GOAL_NAME);
    assert.ok(chart.goal?.measure.includes(GOAL_MEASURE), `the chart carries the goal's measure: ${chart.goal?.measure}`);
    assert.deepEqual(
      chart.epics.map((e) => [e.name, e.serves]),
      [['Goals above projects', true], ['The delivery score', true]],
      'each epic carries serves: true',
    );
    assert.equal(epicNamed(chart, 'Goals above projects').features.find((f) => f.id === f1)?.serves, true);
    assert.equal(epicNamed(chart, 'The delivery score').features.find((f) => f.id === f2)?.serves, true);
    // A feature in no epic follows the project: the whole project serves the goal.
    assert.equal(chart.unassigned.find((f) => f.id === loose)?.serves, true);
  });
});
