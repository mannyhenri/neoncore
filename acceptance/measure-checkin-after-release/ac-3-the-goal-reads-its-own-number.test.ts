/**
 * AC-3: a goal with a measure command reads itself when a release that contains work serving it is
 * cut. Nobody presses "Run it now" (POST /api/objectives/:id/checkins/run is never called here).
 * A command that fails stores nothing and leaves the ask; a release with nothing for the goal runs nothing.
 *
 *   cd server && NODE_ENV=test node --import tsx --test ../acceptance/measure-checkin-after-release/ac-3-the-goal-reads-its-own-number.test.ts
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setMeasureRunner } from '../../server/src/lib/objectives.ts';
import { clock, epic, feature, goal, project, settle, withApp } from './helpers.ts';

const COMMAND = 'node scripts/delivery-score.mjs';

/** The shell, replaced: records every command it was asked to run. */
function stubCommand(t: TestContext, answer: () => Promise<string>): string[] {
  const calls: string[] = [];
  const prev = setMeasureRunner((command) => { calls.push(command); return answer(); });
  t.after(() => { setMeasureRunner(prev); });
  return calls;
}
function setup() {
  const p = project('Neoncore');
  const a = epic(p, 'The delivery score');
  const b = epic(p, 'Housekeeping');
  return { p, a, b, served: feature(p, 'The score of one feature', a), other: feature(p, 'Tidy the logs', b), g: goal({ measureCommand: COMMAND }) };
}

test('AC-3: the command prints 42 → the release stores the check-in 42 (command, 1.1.0) and nothing is asked', async (t) => {
  const time = clock(t);
  const calls = stubCommand(t, async () => 'delivery score\n42\n');
  const { p, a, b, served, g } = setup();

  await withApp(async (api) => {
    await api.attach(g, p, [a]);
    await api.markEpic(b, false);
    time.next();
    assert.deepEqual(await api.release(p, '1.1.0', served, 'The score of one feature'), { status: 200, shipped: 1 });
    await settle(async () => (await api.measure(g)).checkins.length > 0);

    const { now, checkins } = await api.measure(g);
    assert.deepEqual(checkins.map((c) => [c.value, c.source, c.release]), [[42, 'command', '1.1.0']]);
    assert.equal(now, 42, "the goal's current value");
    assert.deepEqual(calls, [COMMAND], 'the command ran once');
    assert.deepEqual((await api.needsOf(g)).filter((i) => i.kind === 'measure-checkin'), [], 'the number is read: nothing to ask');
  });
});

test('AC-3: the command fails → no check-in, the release still succeeds, and the ask for 1.1.0 waits', async (t) => {
  const time = clock(t);
  const calls = stubCommand(t, async () => { throw new Error('exit 1'); });
  const { p, a, b, served, g } = setup();

  await withApp(async (api) => {
    await api.attach(g, p, [a]);
    await api.markEpic(b, false);
    time.next();
    assert.deepEqual(await api.release(p, '1.1.0', served, 'The score of one feature'), { status: 200, shipped: 1 });
    await settle(() => calls.length > 0);
    await settle(() => false, 20);
    time.next();

    assert.deepEqual(calls, [COMMAND], 'the command was tried, once');
    assert.deepEqual((await api.measure(g)).checkins, [], 'a failed read stores nothing');
    assert.deepEqual((await api.needsOf(g)).map((i) => [i.kind, i.key]), [['measure-checkin', `objective:${g}:checkin:1.1.0`]]);
  });
});

test('AC-3: a release with only work that does not serve the goal → the command is not run', async (t) => {
  const time = clock(t);
  const calls = stubCommand(t, async () => '42\n');
  const { p, a, b, other, g } = setup();

  await withApp(async (api) => {
    await api.attach(g, p, [a]);
    await api.markEpic(b, false);
    time.next();
    assert.deepEqual(await api.release(p, '1.0.0', other, 'Tidy the logs'), { status: 200, shipped: 1 });
    await settle(() => calls.length > 0, 50);

    assert.deepEqual(calls, [], 'nothing shipped for the goal: its command stays untouched');
    assert.deepEqual((await api.measure(g)).checkins, []);
  });
});
