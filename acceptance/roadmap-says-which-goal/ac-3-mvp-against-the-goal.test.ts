/**
 * AC-3 (server half): the chart counts the MVP against the goal. 4 MVP features, 1 of them in an
 * epic marked "no goal" → mvp { total: 4, serving: 3 }; all 4 serving → { total: 4, serving: 4 }.
 * A project with no goal names no goal and no epic of it serves one.
 *
 *   cd server && NODE_ENV=test node --import tsx --test ../acceptance/roadmap-says-which-goal/ac-3-mvp-against-the-goal.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { epic, feature, project, serveGoal, withApp } from './helpers.ts';

function plan(name: string): { p: string; side: string } {
  const p = project(name);
  const core = epic(p, 'Core');
  const side = epic(p, 'Side quest');
  for (const f of ['Sign in', 'Checkout', 'Receipts']) feature(p, f, { epicId: core, mvp: true });
  feature(p, 'Confetti', { epicId: side, mvp: true });
  feature(p, 'Later', { epicId: core });
  return { p, side };
}

test('AC-3: the chart returns the MVP count against the goal (4 total, 3 serving; then 4 of 4), and nothing of a goal for a project that serves none', async () => {
  const { p, side } = plan('Shop');
  serveGoal(p);
  const bare = plan('No goal here').p;

  await withApp(async (api) => {
    await api.markEpic(side, false);
    assert.deepEqual((await api.chart(p)).mvp, { total: 4, serving: 3 });

    await api.markEpic(side, true);
    assert.deepEqual((await api.chart(p)).mvp, { total: 4, serving: 4 });

    const none = await api.chart(bare);
    assert.equal(none.goal ?? null, null, 'a project with no goal names none');
    assert.deepEqual(none.epics.map((e) => e.serves === true), [false, false], 'no epic of it serves a goal');
    assert.equal(none.mvp?.serving ?? 0, 0, 'none of its MVP serves a goal');
  });
});
