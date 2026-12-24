/**
 * AC-2 — When no feature of an accepted epic was first-time, the system shall show its score as
 * 'all sent back' and count it as worst in a median, without dividing by zero.
 * (The card's "all sent back": dashboard/src/acceptance/delivery-score/ac-2-card-all-sent-back.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/delivery-score-ac-2-all-sent-back.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, accepted, scoreOf, reading, medianOf, csv, SENT_BACK_SCORE, ALL_SENT_BACK } from './helpers/delivery-score.ts';

const DECEMBER = { from: '2026-12-01', to: '2026-12-31' };

test('AC-2 · accepted after 6 days, 3 features, 0 first-time: all sent back; no Infinity, no NaN, no error', async () => {
  const w = world();
  const e = accepted(w, 'Sign in', '2026-12-01T00:00:00Z', 6, 0, 3);
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(scoreOf(w.projectId, e), SENT_BACK_SCORE);
  const r = await reading(w.projectId, DECEMBER);
  assert.deepEqual(r.epics.map((x) => [x.id, x.days, x.firstTime, x.total, x.score]), [[e, 6, 0, 3, SENT_BACK_SCORE]]);
  assert.deepEqual(medianOf(r), { value: null, allSentBack: true }, 'the only epic of the period');
  assert.equal(r.percent, null);
  const file = await csv(w.projectId, DECEMBER);
  assert.equal(file.rows.length, 1);
  assert.equal(file.rows[0].score, ALL_SENT_BACK);
});

test('AC-2 · a period with scores 8, all sent back, 12: it counts as worst, the median is 12', async () => {
  const w = world();
  accepted(w, 'One', '2026-12-01T00:00:00Z', 8, 1, 1);
  accepted(w, 'Two', '2026-12-02T00:00:00Z', 9, 0, 2);
  accepted(w, 'Three', '2026-12-03T00:00:00Z', 12, 1, 1);
  at('2026-12-23T00:00:00Z');
  const r = await reading(w.projectId, DECEMBER);
  assert.deepEqual(r.epics.map((x) => x.score.value), [8, null, 12]);
  assert.deepEqual(medianOf(r), { value: 12, allSentBack: false });
});

test('AC-2 · a period with scores 8, all sent back, all sent back: the median is all sent back, and there is no percent', async () => {
  const w = world();
  accepted(w, 'One', '2026-12-01T00:00:00Z', 8, 1, 1);
  accepted(w, 'Two', '2026-12-02T00:00:00Z', 9, 0, 2);
  accepted(w, 'Three', '2026-12-03T00:00:00Z', 12, 0, 1);
  at('2026-12-23T00:00:00Z');
  const r = await reading(w.projectId, DECEMBER);
  assert.deepEqual(medianOf(r), { value: null, allSentBack: true });
  assert.equal(r.percent, null);
});

test('AC-2 · an even count whose middle holds an all-sent-back epic: 8 and all sent back is all sent back', async () => {
  const w = world();
  accepted(w, 'One', '2026-12-01T00:00:00Z', 8, 1, 1);
  accepted(w, 'Two', '2026-12-02T00:00:00Z', 9, 0, 2);
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(medianOf(await reading(w.projectId, DECEMBER)), { value: null, allSentBack: true });
});
