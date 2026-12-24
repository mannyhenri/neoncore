/**
 * AC-5 — When a period is read, the system shall give the median score of the epics accepted in it
 * and that median as a percent of the baseline.
 * (The line's "9" and "75%": dashboard/src/acceptance/delivery-score/ac-5-line-median-percent.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/delivery-score-ac-5-period.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, accepted, reading, chartReading, medianOf, type World } from './helpers/delivery-score.ts';

/** Baseline 12 (8, 12, 20 accepted in October), a 40 accepted on 2026-11-20, then 6, 9 and 15 in December. */
function project(): { w: World; nov: string; six: string; nine: string; fifteen: string } {
  const w = world();
  accepted(w, 'Base 8', '2026-10-01T00:00:00Z', 8, 1, 1);          // accepted 2026-10-09
  accepted(w, 'Base 12', '2026-10-02T00:00:00Z', 12, 1, 1);        // accepted 2026-10-14
  accepted(w, 'Base 20', '2026-10-03T00:00:00Z', 20, 1, 1);        // accepted 2026-10-23
  const nov = accepted(w, 'Forty', '2026-11-10T00:00:00Z', 10, 1, 4);     // accepted 2026-11-20, 10 / (1/4) = 40
  const six = accepted(w, 'Six', '2026-12-01T00:00:00Z', 3, 1, 2);        // accepted 2026-12-04, 3 / (1/2) = 6
  const nine = accepted(w, 'Nine', '2026-12-02T00:00:00Z', 6, 2, 3);      // accepted 2026-12-08, 6 / (2/3) = 9
  const fifteen = accepted(w, 'Fifteen', '2026-12-10T00:00:00Z', 5, 1, 3); // accepted 2026-12-15, 5 / (1/3) = 15
  at('2026-12-31T12:00:00Z');
  return { w, nov, six, nine, fifteen };
}

test('AC-5 · baseline 12, period 2026-12-01 to 2026-12-31 holding 6, 9 and 15 (the 40 of 2026-11-20 is outside): median 9, 75%', async () => {
  const p = project();
  const r = await reading(p.w.projectId, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(r.from, '2026-12-01');
  assert.equal(r.to, '2026-12-31');
  assert.equal(r.baseline.value, 12);
  assert.deepEqual(r.epics.map((e) => [e.id, e.score.value]), [[p.six, 6], [p.nine, 9], [p.fifteen, 15]]);
  assert.deepEqual(medianOf(r), { value: 9, allSentBack: false });
  assert.equal(r.percent, 75);
});

test('AC-5 · a period with two epics scoring 9 and 15: median 12, 100%; both its days are included', async () => {
  const p = project();
  const r = await reading(p.w.projectId, { from: '2026-12-08', to: '2026-12-15' });
  assert.deepEqual(r.epics.map((e) => e.id), [p.nine, p.fifteen]);
  assert.deepEqual(medianOf(r), { value: 12, allSentBack: false });
  assert.equal(r.percent, 100);
  const day = await reading(p.w.projectId, { from: '2026-12-04', to: '2026-12-04' });
  assert.deepEqual(day.epics.map((e) => e.id), [p.six]);
  assert.deepEqual(medianOf(day), { value: 6, allSentBack: false });
  assert.equal(day.percent, 50);
});

test('AC-5 · above the baseline: November holds the 40 alone, median 40, 333%', async () => {
  const p = project();
  const r = await reading(p.w.projectId, { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(r.epics.map((e) => e.id), [p.nov]);
  assert.deepEqual(medianOf(r), { value: 40, allSentBack: false });
  assert.equal(r.percent, 333);
});

test('AC-5 · no from and to: the last 30 days. On 2026-12-31 that holds 6, 9 and 15 and not the 40 of 2026-11-20; the roadmap data carries that reading', async () => {
  const p = project();
  for (const r of [await reading(p.w.projectId), chartReading(p.w.projectId)]) {
    assert.equal(r.to, '2026-12-31');
    assert.match(r.from, /^2026-12-0[12]$/, 'thirty days back');
    assert.deepEqual(r.epics.map((e) => e.id), [p.six, p.nine, p.fifteen]);
    assert.deepEqual(medianOf(r), { value: 9, allSentBack: false });
    assert.equal(r.percent, 75);
  }
  at('2027-01-06T12:00:00Z'); // 2026-12-04 is now 33 days back: the 6 has left the period
  const later = await reading(p.w.projectId);
  assert.deepEqual(later.epics.map((e) => e.id), [p.nine, p.fifteen]);
  assert.equal(later.percent, 100);
});

test('AC-5 · a period with no accepted epic: no median, no percent', async () => {
  const p = project();
  const r = await reading(p.w.projectId, { from: '2027-02-01', to: '2027-02-28' });
  assert.deepEqual(r.epics, []);
  assert.equal(r.median, null);
  assert.equal(r.percent, null);
  assert.equal(r.baseline.value, 12, 'the baseline is the project\'s, whatever the period');
});
