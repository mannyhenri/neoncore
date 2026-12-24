/**
 * AC-2 — When an epic is accepted after the baseline, the system shall write a check-in with the new
 * percent of baseline, naming the epics it was computed from.
 * (The check-in on the goal page: dashboard/src/acceptance/goal-reads-its-number/ac-2-page-checkin.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/goal-reads-its-number-ac-2-checkin.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, accepted, goal, serve, open, record, readRoadmap, DELIVERY_SCORE } from './helpers/goal-reads-its-number.ts';

test('AC-2 · baseline 12; Eight then Ten B accepted: check-ins 67 then 75 (median 9 of Eight and Ten B), now 75, never written twice', () => {
  const w = world();
  const g = goal();
  serve(g, w);
  accepted(w, 'Ten', '2026-11-01T00:00:00Z', 10, 1, 1);      // accepted 2026-11-11
  accepted(w, 'Twelve', '2026-11-02T00:00:00Z', 12, 1, 1);   // accepted 2026-11-14
  accepted(w, 'Twenty', '2026-11-03T00:00:00Z', 20, 1, 1);   // accepted 2026-11-23
  at('2026-11-24T00:00:00Z');
  assert.equal(open(g).start, 100, 'the baseline (12) is fixed');

  // Accepted 2027-01-09: the 30 days ending then hold only Eight (8) → 8 / 12 = 67%.
  accepted(w, 'Eight', '2027-01-01T00:00:00Z', 8, 1, 1);
  at('2027-01-10T00:00:00Z');
  let n = open(g);
  assert.deepEqual(n.checkins.map((c) => c.value), [67]);
  assert.equal(n.checkins[0].source, DELIVERY_SCORE);
  assert.deepEqual(n.checkins[0].epics, ['Eight']);
  assert.equal(n.now, 67);

  // Accepted 2027-01-12: the 30 days ending then hold Eight and Ten B → median 9 → 9 / 12 = 75%.
  accepted(w, 'Ten B', '2027-01-02T00:00:00Z', 10, 1, 1);
  at('2027-01-13T00:00:00Z');
  n = open(g);
  assert.deepEqual(n.checkins.map((c) => c.value), [67, 75], 'one check-in per acceptance');
  assert.equal(n.checkins[1].source, DELIVERY_SCORE);
  assert.deepEqual(n.checkins[1].epics, ['Eight', 'Ten B'], 'naming the epics it was computed from, earliest accepted first');
  assert.equal(n.now, 75, "the goal's now is 75");
  assert.equal(record(g).currentValue, 75);

  readRoadmap(w);
  readRoadmap(w);
  at('2027-01-14T00:00:00Z');
  n = open(g);
  assert.deepEqual(n.checkins.map((c) => c.value), [67, 75], 'reading the roadmap and the goal again writes no second check-in');
  assert.equal(n.now, 75);
});

test('AC-2 · the epics that fixed the baseline still count while they are within the 30 days: Six accepted 2026-11-30 → median of 6, 10, 12, 20 = 11 → 92', () => {
  const w = world();
  const g = goal();
  serve(g, w);
  accepted(w, 'Ten', '2026-11-01T00:00:00Z', 10, 1, 1);
  accepted(w, 'Twelve', '2026-11-02T00:00:00Z', 12, 1, 1);
  accepted(w, 'Twenty', '2026-11-03T00:00:00Z', 20, 1, 1);
  at('2026-11-24T00:00:00Z');
  open(g);
  // Accepted 2026-11-30: Ten, Twelve, Twenty and Six are all within the 30 days → median of 6, 10, 12, 20 = 11 → 92%.
  accepted(w, 'Six', '2026-11-24T00:00:00Z', 6, 1, 1);
  at('2026-12-01T00:00:00Z');
  const n = open(g);
  assert.deepEqual(n.checkins.map((c) => c.value), [92]);
  assert.deepEqual(n.checkins[0].epics, ['Ten', 'Twelve', 'Twenty', 'Six']);
});
