/**
 * AC-4 — When the third epic of a project is accepted, the system shall fix the baseline as the
 * median of the three and never change it unless a person resets it.
 * (The line's "Reset baseline": dashboard/src/acceptance/delivery-score/ac-4-line-reset.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/delivery-score-ac-4-baseline.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, accepted, reading, reset, chartReading } from './helpers/delivery-score.ts';

const ALL = { from: '2026-01-01', to: '2027-12-31' };
const T = (iso: string): string => new Date(iso).toISOString();

test('AC-4 · scores 8, 12, 20 accepted in that order: baseline 12; a fourth scoring 30 leaves it at 12; a reset makes it 20 and keeps the 12 on record', async () => {
  const w = world();
  const other = world();
  accepted(other, 'Elsewhere 1', '2026-12-01T00:00:00Z', 5, 1, 1);
  accepted(other, 'Elsewhere 2', '2026-12-02T00:00:00Z', 7, 1, 1);

  accepted(w, 'One', '2026-12-01T00:00:00Z', 8, 1, 1);      // accepted 2026-12-09
  accepted(w, 'Two', '2026-12-02T00:00:00Z', 12, 1, 1);     // accepted 2026-12-14
  at('2026-12-15T00:00:00Z');
  assert.deepEqual((await reading(w.projectId, ALL)).baseline, { value: null, accepted: 2, resets: [] });

  accepted(w, 'Three', '2026-12-03T00:00:00Z', 20, 1, 1);   // accepted 2026-12-23
  at('2026-12-24T00:00:00Z');
  assert.deepEqual((await reading(w.projectId, ALL)).baseline, { value: 12, accepted: 3, resets: [] });

  accepted(w, 'Four', '2026-12-04T00:00:00Z', 30, 1, 1);    // accepted 2027-01-03
  at('2027-01-04T00:00:00Z');
  assert.deepEqual((await reading(w.projectId, ALL)).baseline, { value: 12, accepted: 4, resets: [] }, 'a fourth accepted epic does not move it');
  assert.deepEqual(chartReading(w.projectId).baseline, { value: 12, accepted: 4, resets: [] }, 'the roadmap data carries the same baseline');
  assert.deepEqual((await reading(w.projectId, { from: '2027-01-01', to: '2027-01-31' })).baseline, { value: 12, accepted: 4, resets: [] }, 'whatever the period read');

  at('2027-01-05T09:00:00Z');
  await reset(w.projectId);
  const after = { value: 20, accepted: 4, resets: [{ previous: 12, at: T('2027-01-05T09:00:00Z') }] };
  assert.deepEqual((await reading(w.projectId, ALL)).baseline, after, 'the median of the 3 most recently accepted: 12, 20, 30');

  accepted(w, 'Five', '2027-01-06T00:00:00Z', 4, 1, 1);     // accepted 2027-01-10
  at('2027-01-20T00:00:00Z');
  assert.deepEqual((await reading(w.projectId, ALL)).baseline, { ...after, accepted: 5 }, 'fixed again: a fifth accepted epic does not move it');

  assert.deepEqual((await reading(other.projectId, ALL)).baseline, { value: null, accepted: 2, resets: [] }, 'another project keeps its own');
});

test('AC-4 · four epics accepted before anything was read: the baseline is the median of the FIRST three by acceptance, 12', async () => {
  const w = world();
  accepted(w, 'Four', '2026-12-04T00:00:00Z', 30, 1, 1);    // accepted 2027-01-03, made first
  accepted(w, 'One', '2026-12-01T00:00:00Z', 8, 1, 1);      // accepted 2026-12-09
  accepted(w, 'Three', '2026-12-03T00:00:00Z', 20, 1, 1);   // accepted 2026-12-23
  accepted(w, 'Two', '2026-12-02T00:00:00Z', 12, 1, 1);     // accepted 2026-12-14
  at('2027-01-04T00:00:00Z');
  assert.deepEqual((await reading(w.projectId, ALL)).baseline, { value: 12, accepted: 4, resets: [] });
});

test('AC-4 · first three scoring 8, all sent back, all sent back: no baseline yet; a fourth scoring 12: still none; a fifth scoring 10: baseline 12, and it stays', async () => {
  const w = world();
  accepted(w, 'One', '2026-12-01T00:00:00Z', 8, 1, 1);      // accepted 2026-12-09
  accepted(w, 'Two', '2026-12-02T00:00:00Z', 9, 0, 1);      // accepted 2026-12-11, all sent back
  accepted(w, 'Three', '2026-12-03T00:00:00Z', 9, 0, 2);    // accepted 2026-12-12, all sent back
  at('2026-12-13T00:00:00Z');
  let r = await reading(w.projectId, ALL);
  assert.deepEqual(r.baseline, { value: null, accepted: 3, resets: [] }, 'the median of the three is all sent back');
  assert.equal(r.percent, null);

  accepted(w, 'Four', '2026-12-04T00:00:00Z', 12, 1, 1);    // accepted 2026-12-16
  at('2026-12-17T00:00:00Z');
  r = await reading(w.projectId, ALL);
  assert.deepEqual(r.baseline, { value: null, accepted: 4, resets: [] }, '8, 12, all sent back, all sent back: the median is still all sent back');
  assert.equal(r.percent, null);

  accepted(w, 'Five', '2026-12-10T00:00:00Z', 10, 1, 1);    // accepted 2026-12-20
  at('2026-12-21T00:00:00Z');
  assert.deepEqual((await reading(w.projectId, ALL)).baseline, { value: 12, accepted: 5, resets: [] }, '8, 10, 12, all sent back, all sent back: the median of all accepted so far');

  accepted(w, 'Six', '2026-12-21T00:00:00Z', 3, 1, 1);      // accepted 2026-12-24
  at('2026-12-25T00:00:00Z');
  assert.deepEqual((await reading(w.projectId, ALL)).baseline, { value: 12, accepted: 6, resets: [] }, 'fixed: a sixth accepted epic does not move it');
});
