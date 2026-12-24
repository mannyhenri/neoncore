/**
 * AC-1 — When an epic is accepted, the system shall compute its score as days divided by first-time share.
 * (The card's "20": dashboard/src/acceptance/delivery-score/ac-1-card-score.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/delivery-score-ac-1-score.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.ts';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, world, epic, accepted, scoreOf, finite } from './helpers/delivery-score.ts';

test('AC-1 · outcome 2026-12-01, accepted 2026-12-11 (10 days), 2 of 4 features first-time: score 20', () => {
  const w = world();
  const e = accepted(w, 'Sign in', '2026-12-01T00:00:00Z', 10, 2, 4);
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(scoreOf(w.projectId, e), finite(20));
});

test('AC-1 · the same 10 days with 4 of 4 first-time: score 10', () => {
  const w = world();
  const e = accepted(w, 'Sign in', '2026-12-01T00:00:00Z', 10, 4, 4);
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(scoreOf(w.projectId, e), finite(10));
});

test('AC-1 · 10 days with 1 of 3 first-time: score 30, from the counts and not from the rounded 33%', () => {
  const w = world();
  const e = accepted(w, 'Sign in', '2026-12-01T00:00:00Z', 10, 1, 3);
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(scoreOf(w.projectId, e), finite(30));
});

test('AC-1 · to one decimal: 7.5 days with 2 of 3 first-time is 11.3 (11.25)', () => {
  const w = world();
  const e = accepted(w, 'Sign in', '2026-12-01T00:00:00Z', 7.5, 2, 3);
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(scoreOf(w.projectId, e), finite(11.3));
});

test('AC-1 · an epic that is not accepted has no score, and neither has one with no feature; each epic keeps its own', () => {
  const w = world();
  const done = accepted(w, 'Sign in', '2026-12-01T00:00:00Z', 10, 2, 4);
  const waiting = epic(w, 'Sign out', '2026-12-02T00:00:00Z', 1, 1);
  at('2026-12-03T00:00:00Z');
  const empty = createEpic(w.projectId, { name: 'Later', outcome: 'Later works' }).id;
  at('2026-12-23T00:00:00Z');
  assert.equal(scoreOf(w.projectId, waiting), null, 'every feature signed off, QA not passed: not accepted');
  assert.equal(scoreOf(w.projectId, empty), null, 'no feature');
  assert.deepEqual(scoreOf(w.projectId, done), finite(20));
});

test('AC-1 · an epic whose outcome time is the clock\'s estimate gets its score, marked as estimated', () => {
  const w = world();
  const e = accepted(w, 'Sign in', '2026-12-01T00:00:00Z', 10, 1, 2);
  // An epic older than the clock's record: its outcome has no time, its creation time stands in.
  db.prepare(`UPDATE epics SET outcome_at = '', outcome_estimated = 0 WHERE id = ?`).run(e);
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(scoreOf(w.projectId, e), finite(20, true));
});
