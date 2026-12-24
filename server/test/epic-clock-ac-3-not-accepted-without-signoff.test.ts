/**
 * AC-3 — While an epic has no tester sign-off on the latest delivery of every feature that reached
 * testers, the system shall show no acceptance time and no number of days for it, with the reason.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/epic-clock-ac-3-not-accepted-without-signoff.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, clockOf, world, feature, deliver, sign, passQa, qaOf, signoffRows, WAITING } from './helpers/epic-clock.ts';

const verdict = (p: string, e: string) => { const c = clockOf(p, e); return { acceptedAt: c.acceptedAt, days: c.days, reason: c.reason }; };
const WAITS = { acceptedAt: null, days: null, reason: WAITING };

test('AC-3 · two epics with features and QA passed in November, no sign-off at all: not accepted, no days, the reason', () => {
  const w = world();
  at('2026-11-03T00:00:00Z');
  const epics = ['Phase 0: Setup', 'Phase 1: Cartridges'].map((name) => createEpic(w.projectId, { name, outcome: `${name} works` }).id);
  for (const [i, e] of epics.entries()) {
    const fs = [feature(w, e, `Feature ${i}a`, '2026-11-10T00:00:00.000Z'), feature(w, e, `Feature ${i}b`, '2026-11-10T00:00:00.000Z')];
    for (const f of fs) deliver(w, f, `2026-11-11T0${i}:00:00Z`);
    passQa(e, '2026-11-20T00:00:00Z');
  }
  at('2026-12-23T00:00:00Z');
  assert.equal(signoffRows(w.projectId), 0);
  assert.deepEqual(epics.map((e) => qaOf(w.projectId, e)), ['passed', 'passed']);
  assert.deepEqual(epics.map((e) => verdict(w.projectId, e)), [WAITS, WAITS]);
});

test('AC-3 · an epic whose features never reached testers: the same', () => {
  const w = world();
  at('2026-11-03T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Phase 2: Workflows', outcome: 'A workflow runs end to end' }).id;
  feature(w, e, 'Run a workflow', '2026-11-10T00:00:00.000Z');
  feature(w, e, 'See its steps', '2026-11-10T00:00:00.000Z');
  passQa(e, '2026-11-20T00:00:00Z');
  at('2026-12-23T00:00:00Z');
  assert.equal(qaOf(w.projectId, e), 'passed');
  assert.deepEqual(verdict(w.projectId, e), WAITS);
});

test('AC-3 · a sign-off on an earlier round only, the newer delivery not signed: still not accepted', () => {
  const w = world();
  at('2026-11-03T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Phase 3: Testers', outcome: 'A tester signs off a round' }).id;
  const f = feature(w, e, 'Sign off a round', '2026-11-10T00:00:00.000Z');
  deliver(w, f, '2026-11-11T00:00:00Z');
  sign(w, f, '2026-11-12T00:00:00Z');
  deliver(w, f, '2026-11-15T00:00:00Z');
  passQa(e, '2026-11-20T00:00:00Z');
  at('2026-12-23T00:00:00Z');
  assert.equal(signoffRows(w.projectId), 1, 'the earlier sign-off is on record');
  assert.equal(qaOf(w.projectId, e), 'passed');
  assert.deepEqual(verdict(w.projectId, e), WAITS);
});
