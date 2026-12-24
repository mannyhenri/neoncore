/**
 * AC-1 — When a feature's first QA run passes and its first tester answer is a sign-off, the system
 * shall mark it first-time.
 * (The card's "First time": dashboard/src/acceptance/first-time-or-sent-back/ac-1-card-first-time.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/first-time-ac-1-first-time.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, world, feature, deliver, sign, qaRun, secondTester, firstTimeOf, shareOf, FIRST_TIME } from './helpers/first-time.ts';

test('AC-1 · 1 own QA run passed, delivered once, 1 sign-off, no tester failure: first-time', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const f = feature(w, e, 'Sign in with a link', '2026-12-02T00:00:00.000Z');
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  deliver(w, f, '2026-12-03T00:00:00Z');
  sign(w, f, '2026-12-05T00:00:00Z');
  at('2026-12-23T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), FIRST_TIME);
  assert.deepEqual(shareOf(w.projectId, e), { firstTime: 1, total: 1, percent: 100 });
});

test('AC-1 · two testers both sign off the first delivery: still first-time', () => {
  const w = world();
  const ben = secondTester(w);
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const f = feature(w, e, 'Stay signed in', '2026-12-02T00:00:00.000Z');
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  deliver(w, f, '2026-12-03T00:00:00Z');
  sign(w, f, '2026-12-05T00:00:00Z');
  sign({ ...w, testerId: ben }, f, '2026-12-06T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), FIRST_TIME);
});
