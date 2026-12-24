/**
 * AC-1 — When an epic's outcome is first saved with text, the system shall record that moment as the
 * epic's outcome time and shall not change it afterwards.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/epic-clock-ac-1-outcome-time.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/db.ts';
import { createEpic, updateEpic } from '../src/lib/roadmap.ts';
import { at, T, clockOf, world } from './helpers/epic-clock.ts';

const outcome = (p: string, e: string) => { const c = clockOf(p, e); return { outcomeAt: c.outcomeAt, outcomeEstimated: c.outcomeEstimated }; };

test('AC-1 · an epic created with an empty outcome has no outcome time', () => {
  const w = world();
  at('2026-12-20T09:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in' }).id;
  assert.deepEqual(outcome(w.projectId, e), { outcomeAt: null, outcomeEstimated: false });
});

test('AC-1 · the first save with text is the outcome time; editing, or clearing and rewriting, never moves it', () => {
  const w = world();
  at('2026-12-20T09:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in' }).id;
  const FIRST = { outcomeAt: T('2026-12-23T10:00:00Z'), outcomeEstimated: false };

  at('2026-12-23T10:00:00Z');
  updateEpic(e, { outcome: 'Testers can sign in' });
  assert.deepEqual(outcome(w.projectId, e), FIRST, 'saved with text for the first time');

  at('2026-12-27T09:00:00Z');
  updateEpic(e, { outcome: 'Testers can sign in with a link' });
  assert.deepEqual(outcome(w.projectId, e), FIRST, 'edited four days later');

  updateEpic(e, { outcome: '' });
  at('2026-12-28T09:00:00Z');
  updateEpic(e, { outcome: 'Testers can sign in' });
  assert.deepEqual(outcome(w.projectId, e), FIRST, 'cleared, then written again a day later');

  at('2026-12-29T09:00:00Z');
  updateEpic(e, { name: 'Signing in' });
  assert.deepEqual(outcome(w.projectId, e), FIRST, 'a save that does not touch the outcome');
});

test('AC-1 · an epic created with its outcome already written: the outcome time is that moment', () => {
  const w = world();
  at('2026-12-23T10:00:00Z');
  const e = createEpic(w.projectId, { name: 'Sign in', outcome: 'Testers can sign in' }).id;
  assert.deepEqual(outcome(w.projectId, e), { outcomeAt: T('2026-12-23T10:00:00Z'), outcomeEstimated: false });
});

test('AC-1 · an epic whose outcome is older than this record: its creation time, flagged as an estimate', () => {
  const w = world();
  at('2026-12-23T10:00:00Z');
  // As every epic row was written before the clock existed: an outcome, and no time for it.
  db.prepare(`INSERT INTO epics (id, project_id, name, outcome, icon, position, created_at, updated_at) VALUES (?, ?, 'Phase 1', 'The owner sees every cartridge', '', 0, ?, ?)`)
    .run('ec-old-epic', w.projectId, '2026-11-02T08:00:00.000Z', '2026-11-20T08:00:00.000Z');
  assert.deepEqual(outcome(w.projectId, 'ec-old-epic'), { outcomeAt: T('2026-11-02T08:00:00Z'), outcomeEstimated: true });
});
