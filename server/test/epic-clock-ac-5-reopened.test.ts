/**
 * AC-5 — When an accepted epic is reopened, the system shall clear its acceptance time, keep its
 * outcome time, and record a new acceptance time when it is accepted again.
 * Reopened = a feature of it is delivered to testers again, or a tester presses Reopen on a sign-off
 * and none is left on that feature's latest delivery.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/epic-clock-ac-5-reopened.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, T, clockOf, world, feature, deliver, sign, reopen, passQa, WAITING, type World } from './helpers/epic-clock.ts';

const OUTCOME = T('2026-12-01T00:00:00Z');
const FIRST = { outcomeAt: OUTCOME, outcomeEstimated: false, acceptedAt: T('2026-12-06T00:00:00Z'), days: 5, reason: '' };
const REOPENED = { outcomeAt: OUTCOME, outcomeEstimated: false, acceptedAt: null, days: null, reason: WAITING };
const AGAIN = { outcomeAt: OUTCOME, outcomeEstimated: false, acceptedAt: T('2026-12-10T00:00:00Z'), days: 9, reason: '' };

/** An epic accepted on 2026-12-06, five days after its outcome was written. */
function acceptedEpic(): { w: World; e: string; f1: string; f2: string } {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const f1 = feature(w, e, 'Sign in with a link', '2026-12-02T00:00:00.000Z');
  const f2 = feature(w, e, 'Stay signed in', '2026-12-02T00:00:00.000Z');
  deliver(w, f1, '2026-12-03T00:00:00Z');
  deliver(w, f2, '2026-12-03T01:00:00Z');
  passQa(e, '2026-12-04T00:00:00Z');
  sign(w, f1, '2026-12-05T00:00:00Z');
  sign(w, f2, '2026-12-06T00:00:00Z');
  assert.deepEqual(clockOf(w.projectId, e), FIRST);
  return { w, e, f1, f2 };
}

test('AC-5 · a new delivery of one feature clears the acceptance; signing it off sets a new one, the outcome time kept', () => {
  const { w, e, f2 } = acceptedEpic();
  deliver(w, f2, '2026-12-08T00:00:00Z');
  assert.deepEqual(clockOf(w.projectId, e), REOPENED);
  sign(w, f2, '2026-12-10T00:00:00Z');
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(clockOf(w.projectId, e), AGAIN);
});

test('AC-5 · a tester presses Reopen on the only sign-off of a feature, then signs again: the same', () => {
  const { w, e, f2 } = acceptedEpic();
  reopen(w, f2, '2026-12-08T00:00:00Z');
  assert.deepEqual(clockOf(w.projectId, e), REOPENED);
  sign(w, f2, '2026-12-10T00:00:00Z');
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(clockOf(w.projectId, e), AGAIN);
});
