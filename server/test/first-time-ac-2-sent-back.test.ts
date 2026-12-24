/**
 * AC-2 — When a feature fails QA or a tester reports a failure before signing off, the system shall
 * mark it sent back, for good.
 * (The card's "Sent back": dashboard/src/acceptance/first-time-or-sent-back/ac-2-card-sent-back.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/first-time-ac-2-sent-back.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, world, feature, deliver, sign, reopen, qaRun, secondTester, answerNo, reportBug, sheetFailure, firstTimeOf, FIRST_TIME, SENT_BACK, type World } from './helpers/first-time.ts';

function epicWith(name: string): { w: World; e: string; f: string } {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  return { w, e, f: feature(w, e, name, '2026-12-02T00:00:00.000Z') };
}
/** A new delivery of the feature, signed off: what must NOT turn a sent-back feature into first-time. */
function deliveredAgainAndSigned(w: World, f: string): void {
  qaRun(w, f, 'passed', '2026-12-10T00:00:00Z');
  deliver(w, f, '2026-12-11T00:00:00Z');
  sign(w, f, '2026-12-12T00:00:00Z');
  at('2026-12-23T00:00:00Z');
}

test('AC-2 · Feature A: first own QA run failed, fix, second run passed, 1 sign-off: sent-back, and it stays', () => {
  const { w, e, f } = epicWith('Feature A');
  qaRun(w, f, 'failed', '2026-12-02T06:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK, 'the first run failed');
  qaRun(w, f, 'passed', '2026-12-03T06:00:00Z');
  deliver(w, f, '2026-12-04T00:00:00Z');
  sign(w, f, '2026-12-05T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK, 'fixed, passed, signed off');
  deliveredAgainAndSigned(w, f);
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK, 'a new delivery with a sign-off');
});

test('AC-2 · Feature B: first run passed, tester 1 signs off, tester 2 answers "no" on the same delivery: sent-back, and it stays', () => {
  const { w, e, f } = epicWith('Feature B');
  const ben = secondTester(w);
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  deliver(w, f, '2026-12-03T00:00:00Z');
  sign(w, f, '2026-12-04T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), FIRST_TIME, 'one sign-off, no failure yet');
  answerNo(w, ben, f, '2026-12-05T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK, 'a "no" from another tester, after the sign-off');
  deliveredAgainAndSigned(w, f);
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK, 'a new delivery with a sign-off');
});

test('AC-2 · a "no" before anyone signed off: sent-back', () => {
  const { w, e, f } = epicWith('Feature B2');
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  deliver(w, f, '2026-12-03T00:00:00Z');
  answerNo(w, w.testerId, f, '2026-12-04T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK);
});

test('AC-2 · Feature C: first run passed, a tester signs off then presses Reopen: sent-back, and it stays', () => {
  const { w, e, f } = epicWith('Feature C');
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  deliver(w, f, '2026-12-03T00:00:00Z');
  sign(w, f, '2026-12-04T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), FIRST_TIME);
  reopen(w, f, '2026-12-05T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK, 'Reopen on the sign-off');
  sign(w, f, '2026-12-06T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK, 'signed again on the same delivery');
  deliveredAgainAndSigned(w, f);
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK, 'a new delivery with a sign-off');
});

test('AC-2 · a feedback item on the feature classified as a bug, from another tester on the first delivery: sent-back', () => {
  const { w, e, f } = epicWith('Feature D');
  const ben = secondTester(w);
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  deliver(w, f, '2026-12-03T00:00:00Z');
  sign(w, f, '2026-12-04T00:00:00Z');
  reportBug(w, ben, f, '2026-12-05T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), SENT_BACK);
});

test('AC-2 · a failed item on a test build sheet alone does not make it sent-back', () => {
  const { w, e, f } = epicWith('Feature E');
  qaRun(w, f, 'passed', '2026-12-02T06:00:00Z');
  deliver(w, f, '2026-12-03T00:00:00Z');
  sheetFailure(w, f, '2026-12-03T12:00:00Z');
  sign(w, f, '2026-12-04T00:00:00Z');
  assert.equal(firstTimeOf(w.projectId, e, f), FIRST_TIME);
});
