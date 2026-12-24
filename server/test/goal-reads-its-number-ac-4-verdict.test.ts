/**
 * AC-4 — When the target date passes, the system shall show the reading on that date against the target.
 * (What the goal page shows: dashboard/src/acceptance/goal-reads-its-number/ac-4-page-verdict.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/goal-reads-its-number-ac-4-verdict.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, goal, open, checkIn } from './helpers/goal-reads-its-number.ts';

test("AC-4 · start 100, target 70 by 2027-01-30, 82 on 2027-01-29: on 2027-02-01 'not reached, 82 against 70'; a later 65 does not change it", () => {
  const g = goal({ measureSource: 'typed', startValue: 100 });
  at('2027-01-10T09:00:00Z');
  checkIn(g, { value: 90, at: '2027-01-10T09:00:00Z' });
  at('2027-01-29T10:00:00Z');
  checkIn(g, { value: 82, at: '2027-01-29T10:00:00Z' });
  at('2027-01-29T12:00:00Z');
  assert.equal(open(g).verdict, '', 'before the date there is no verdict');

  at('2027-02-01T09:00:00Z');
  assert.equal(open(g).verdict, 'not reached, 82 against 70');

  at('2027-02-03T09:00:00Z');
  checkIn(g, { value: 65, at: '2027-02-03T09:00:00Z' });
  at('2027-02-05T09:00:00Z');
  assert.equal(open(g).verdict, 'not reached, 82 against 70', 'the reading on the date decides, not a later one');
});

test("AC-4 · 68 checked in on the target date itself: 'reached, 68 against 70'", () => {
  const g = goal({ measureSource: 'typed', startValue: 100 });
  at('2027-01-05T09:00:00Z');
  checkIn(g, { value: 75, at: '2027-01-05T09:00:00Z' });
  at('2027-01-30T15:00:00Z');
  checkIn(g, { value: 68, at: '2027-01-30T15:00:00Z' });
  at('2027-02-01T09:00:00Z');
  assert.equal(open(g).verdict, 'reached, 68 against 70');
});
