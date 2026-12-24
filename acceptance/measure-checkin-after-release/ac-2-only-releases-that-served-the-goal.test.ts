/**
 * AC-2: the ask for the measure, and the "did not move" flag, look only at releases that contained
 * work serving the goal. A release of work that serves no goal asks nothing and changes nothing.
 *
 *   cd server && NODE_ENV=test node --import tsx --test ../acceptance/measure-checkin-after-release/ac-2-only-releases-that-served-the-goal.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, epic, feature, goal, project, withApp } from './helpers.ts';

test('AC-2: only a release that contained work serving the goal asks for its measure or flags it', async (t) => {
  const time = clock(t);
  const p = project('Neoncore');
  const a = epic(p, 'The delivery score');
  const b = epic(p, 'Housekeeping');
  const a1 = feature(p, 'The score of one feature', a);
  const b1 = feature(p, 'Tidy the logs', b);
  const b2 = feature(p, 'Rename the settings page', b);
  const g = goal();

  await withApp(async (api) => {
    await api.attach(g, p, [a]);
    await api.markEpic(b, false);
    time.next();

    // 1.0.0: only work of the epic that serves no goal.
    assert.deepEqual(await api.release(p, '1.0.0', b1, 'Tidy the logs'), { status: 200, shipped: 1 });
    time.next();
    assert.deepEqual(await api.needsOf(g), [], '1.0.0 held nothing for the goal: nothing is asked');

    // 1.1.0: a feature of the epic that serves the goal.
    assert.deepEqual(await api.release(p, '1.1.0', a1, 'The score of one feature'), { status: 200, shipped: 1 });
    time.next();
    let mine = await api.needsOf(g);
    assert.deepEqual(mine.map((i) => [i.kind, i.key]), [['measure-checkin', `objective:${g}:checkin:1.1.0`]]);
    assert.match(mine[0].what, /1\.1\.0/, 'the ask names the release');

    // The number is read and has not moved: 100, from a start of 100.
    await api.checkIn(g, 100);
    time.next();
    mine = await api.needsOf(g);
    assert.deepEqual(mine.map((i) => i.kind), ['measure-flat']);
    assert.match(mine[0].what, /1\.1\.0/, 'the flag names the release that served the goal');
    const flatKey = mine[0].key;

    // 1.2.0: again only work that serves no goal.
    assert.deepEqual(await api.release(p, '1.2.0', b2, 'Rename the settings page'), { status: 200, shipped: 1 });
    time.next();
    mine = await api.needsOf(g);
    assert.deepEqual(mine.map((i) => [i.kind, i.key]), [['measure-flat', flatKey]], 'no new ask: the same flag, and nothing else');
    assert.match(mine[0].what, /1\.1\.0/, 'the flag still names 1.1.0');
    assert.doesNotMatch(mine[0].what, /1\.2\.0/);

    // A check-in now belongs to the last release that served the goal.
    await api.checkIn(g, 100);
    const { checkins } = await api.measure(g);
    assert.deepEqual(checkins.map((c) => [c.value, c.release]), [[100, '1.1.0'], [100, '1.1.0']]);
  });
});
