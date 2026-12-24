/**
 * AC-3 — When an epic is read, the system shall give the share of its features that were first-time.
 * (The card's "50%" and "2 of 4": dashboard/src/acceptance/first-time-or-sent-back/ac-3-card-share.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/first-time-ac-3-epic-share.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, world, feature, deliver, sign, qaRun, firstTimeOf, shareOf, FIRST_TIME, SENT_BACK, NO_TESTER_YET, type World } from './helpers/first-time.ts';

let hour = 0;
const stamp = (day: string) => `2026-12-${day}T${String(++hour % 24).padStart(2, '0')}:00:00Z`;
/** QA passed first time, delivered, signed off. */
function firstTime(w: World, e: string, name: string): string {
  const f = feature(w, e, name, '2026-12-02T00:00:00.000Z');
  qaRun(w, f, 'passed', stamp('03'));
  deliver(w, f, stamp('04'));
  sign(w, f, stamp('05'));
  return f;
}
/** First QA run failed, then passed, delivered, signed off. */
function sentBack(w: World, e: string, name: string): string {
  const f = feature(w, e, name, '2026-12-02T00:00:00.000Z');
  qaRun(w, f, 'failed', stamp('03'));
  qaRun(w, f, 'passed', stamp('04'));
  deliver(w, f, stamp('05'));
  sign(w, f, stamp('06'));
  return f;
}

test('AC-3 · 4 features, 2 first-time and 2 sent back: 50%', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const fs = [firstTime(w, e, 'One'), sentBack(w, e, 'Two'), firstTime(w, e, 'Three'), sentBack(w, e, 'Four')];
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(fs.map((f) => firstTimeOf(w.projectId, e, f)), [FIRST_TIME, SENT_BACK, FIRST_TIME, SENT_BACK]);
  assert.deepEqual(shareOf(w.projectId, e), { firstTime: 2, total: 4, percent: 50 });
});

test('AC-3 · 4 features, 2 first-time, 1 sent back, 1 no tester yet: 50%, the base stays 4', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const waiting = feature(w, e, 'Four', '2026-12-02T00:00:00.000Z');
  qaRun(w, waiting, 'passed', stamp('03'));
  const fs = [firstTime(w, e, 'One'), firstTime(w, e, 'Two'), sentBack(w, e, 'Three'), waiting];
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(fs.map((f) => firstTimeOf(w.projectId, e, f)), [FIRST_TIME, FIRST_TIME, SENT_BACK, NO_TESTER_YET]);
  assert.deepEqual(shareOf(w.projectId, e), { firstTime: 2, total: 4, percent: 50 });
});

test('AC-3 · a whole percent, per epic: 1 of 3 is 33%, and another epic of the project keeps its own share', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e1 = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  const e2 = createEpic(w.projectId, { name: 'Sign out', outcome: 'Testers can sign out' }).id;
  firstTime(w, e1, 'One'); sentBack(w, e1, 'Two'); sentBack(w, e1, 'Three');
  firstTime(w, e2, 'Alone');
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(shareOf(w.projectId, e1), { firstTime: 1, total: 3, percent: 33 });
  assert.deepEqual(shareOf(w.projectId, e2), { firstTime: 1, total: 1, percent: 100 });
});
