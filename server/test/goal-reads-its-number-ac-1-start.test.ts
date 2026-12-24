/**
 * AC-1 — When the baseline of the goal's project is fixed, the system shall set the goal's start value
 * to 100 and say which 3 epics it came from.
 * (What the goal page shows: dashboard/src/acceptance/goal-reads-its-number/ac-1-page-start.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/goal-reads-its-number-ac-1-start.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, accepted, goal, serve, open, record, DELIVERY_SCORE } from './helpers/goal-reads-its-number.ts';

test('AC-1 · scores 10, 12, 20 accepted (baseline 12): the goal starts at 100 and names Ten, Twelve, Twenty', () => {
  const w = world();
  const g = goal();
  serve(g, w);
  assert.equal(record(g).measureSource, DELIVERY_SCORE, 'the goal reads the delivery score');

  accepted(w, 'Ten', '2026-11-01T00:00:00Z', 10, 1, 1);      // accepted 2026-11-11
  accepted(w, 'Twelve', '2026-11-02T00:00:00Z', 12, 1, 1);   // accepted 2026-11-14
  at('2026-11-15T00:00:00Z');
  let n = open(g);
  assert.equal(n.start, null, 'two accepted epics: no baseline, no start');
  assert.equal(record(g).startValue, null);
  assert.ok(n.reading, 'a goal reading the delivery score has a reading');
  assert.deepEqual(n.reading.baselineEpics, [], 'no baseline epics yet');

  accepted(w, 'Twenty', '2026-11-03T00:00:00Z', 20, 1, 1);   // accepted 2026-11-23: the baseline is fixed, 12
  at('2026-11-24T00:00:00Z');
  n = open(g);
  assert.equal(n.start, 100, "the goal page's start is 100");
  assert.equal(record(g).startValue, 100, "the goal's start value is stored as 100");
  assert.deepEqual(n.reading, { baselineEpics: ['Ten', 'Twelve', 'Twenty'], why: '' }, 'the 3 epics it came from, in the order they were accepted');

  accepted(w, 'Thirty', '2026-11-25T00:00:00Z', 30, 1, 1);   // accepted 2026-12-25
  at('2026-12-26T00:00:00Z');
  n = open(g);
  assert.equal(n.start, 100, 'a fourth accepted epic does not move the start');
  assert.deepEqual(n.reading?.baselineEpics, ['Ten', 'Twelve', 'Twenty'], 'nor the epics it came from');
});

test('AC-1 · a goal that does not read the delivery score keeps its own start, whatever its project does', () => {
  const w = world();
  const g = goal({ measureSource: 'typed', startValue: 40 });
  serve(g, w);
  accepted(w, 'Ten', '2026-11-01T00:00:00Z', 10, 1, 1);
  accepted(w, 'Twelve', '2026-11-02T00:00:00Z', 12, 1, 1);
  accepted(w, 'Twenty', '2026-11-03T00:00:00Z', 20, 1, 1);
  at('2026-11-24T00:00:00Z');
  const n = open(g);
  assert.equal(n.start, 40);
  assert.equal(record(g).startValue, 40);
  assert.equal(n.reading, null, 'it has no delivery-score reading');
  assert.deepEqual(n.checkins, [], 'and nothing is checked in for it');
});
