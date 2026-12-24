/**
 * AC-3 — When there is no baseline, the system shall not write a check-in and the goal shall say why.
 * (What the goal page says: dashboard/src/acceptance/goal-reads-its-number/ac-3-page-no-baseline.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/goal-reads-its-number-ac-3-no-baseline.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, accepted, goal, serve, open, record } from './helpers/goal-reads-its-number.ts';

test("AC-3 · 2 epics accepted, no baseline: no check-in, now stays empty, the goal says 'no baseline yet (2 of 3)'", () => {
  const w = world();
  const g = goal();
  serve(g, w);
  at('2026-11-05T00:00:00Z');
  assert.deepEqual(open(g).reading, { baselineEpics: [], why: 'no baseline yet (0 of 3)' }, 'nothing accepted yet');

  accepted(w, 'Ten', '2026-11-01T00:00:00Z', 10, 1, 1);      // accepted 2026-11-11
  accepted(w, 'Twelve', '2026-11-02T00:00:00Z', 12, 1, 1);   // accepted 2026-11-14
  at('2026-11-15T00:00:00Z');
  const n = open(g);
  assert.deepEqual(n.checkins, [], 'no check-in on the goal');
  assert.equal(n.now, null, 'now stays empty');
  assert.equal(record(g).currentValue, null);
  assert.equal(n.start, null);
  assert.deepEqual(n.reading, { baselineEpics: [], why: 'no baseline yet (2 of 3)' });
});
