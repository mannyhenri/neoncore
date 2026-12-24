/**
 * AC-2 — When an epic has passed QA and a tester has signed off the latest delivery of every one of
 * its features that reached testers, the system shall record the epic as accepted at the later of
 * those two moments and show the days from outcome time to acceptance time, to one decimal.
 * (The card's "5.0 days": dashboard/src/acceptance/epic-clock/ac-2-card-shows-the-days.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/epic-clock-ac-2-accepted-and-days.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, T, clockOf, world, feature, deliver, sign, passQa, qaOf } from './helpers/epic-clock.ts';

const accepted = (p: string, e: string) => { const c = clockOf(p, e); return { acceptedAt: c.acceptedAt, days: c.days }; };
const NOT_ACCEPTED = { acceptedAt: null, days: null };

test('AC-2 · QA alone is not acceptance, one feature signed is not either; the sign-off that completes the set is, and the days are counted', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const f1 = feature(w, e, 'Sign in with a link', '2026-12-02T00:00:00.000Z');
  const f2 = feature(w, e, 'Stay signed in', '2026-12-02T00:00:00.000Z');
  deliver(w, f1, '2026-12-03T00:00:00Z');
  deliver(w, f2, '2026-12-03T01:00:00Z');
  assert.equal(clockOf(w.projectId, e).outcomeAt, T('2026-12-01T00:00:00Z'));

  passQa(e, '2026-12-04T00:00:00Z');
  assert.equal(qaOf(w.projectId, e), 'passed');
  assert.deepEqual(accepted(w.projectId, e), NOT_ACCEPTED, 'QA passed, no tester has signed off');

  sign(w, f1, '2026-12-05T00:00:00Z');
  assert.deepEqual(accepted(w.projectId, e), NOT_ACCEPTED, 'one of two features signed off');

  sign(w, f2, '2026-12-06T00:00:00Z');
  at('2026-12-20T00:00:00Z');
  assert.deepEqual(clockOf(w.projectId, e), { outcomeAt: T('2026-12-01T00:00:00Z'), outcomeEstimated: false, acceptedAt: T('2026-12-06T00:00:00Z'), days: 5, reason: '' });
});

test('AC-2 · the later of the two moments: testers signed first, QA passed after', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const f1 = feature(w, e, 'Sign in with a link', '2026-12-02T00:00:00.000Z');
  deliver(w, f1, '2026-12-03T00:00:00Z');
  sign(w, f1, '2026-12-05T00:00:00Z');
  assert.deepEqual(accepted(w.projectId, e), NOT_ACCEPTED, 'signed off, QA not passed');
  passQa(e, '2026-12-08T12:00:00Z');
  assert.deepEqual(accepted(w.projectId, e), { acceptedAt: T('2026-12-08T12:00:00Z'), days: 7.5 });
});
