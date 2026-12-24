/**
 * AC-4 — When a feature never reached a tester, the system shall say so and not count it as first-time.
 * (The card's "No tester yet": dashboard/src/acceptance/first-time-or-sent-back/ac-4-card-no-tester-yet.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/first-time-ac-4-no-tester-yet.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, world, feature, deliver, passQa, qaRun, firstTimeOf, shareOf, NO_TESTER_YET } from './helpers/first-time.ts';

test('AC-4 · first own QA run passed, no tester sign-off and no tester failure: no-tester-yet, 0% (0 of 1)', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const f = feature(w, e, 'Sign in with a link', '2026-12-02T00:00:00.000Z');
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  at('2026-12-23T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), NO_TESTER_YET);
  assert.deepEqual(shareOf(w.projectId, e), { firstTime: 0, total: 1, percent: 0 });
});

test('AC-4 · delivered to the testers, but none has answered: still no-tester-yet; the epic passing its own QA changes nothing', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const f = feature(w, e, 'Stay signed in', '2026-12-02T00:00:00.000Z');
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  deliver(w, f, '2026-12-03T00:00:00Z');
  passQa(e, '2026-12-04T00:00:00Z');
  at('2026-12-23T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), NO_TESTER_YET);
  assert.deepEqual(shareOf(w.projectId, e), { firstTime: 0, total: 1, percent: 0 });
});
