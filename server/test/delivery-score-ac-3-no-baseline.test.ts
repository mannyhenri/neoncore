/**
 * AC-3 — When fewer than 3 epics of a project are accepted, the system shall report no baseline and
 * no percentage.
 * (The line's "no baseline yet (2 of 3)": dashboard/src/acceptance/delivery-score/ac-3-line-no-baseline.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/delivery-score-ac-3-no-baseline.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, epic, accepted, reading, chartReading, medianOf } from './helpers/delivery-score.ts';

const DECEMBER = { from: '2026-12-01', to: '2026-12-31' };
const NO_BASELINE = (accepted: number) => ({ value: null, accepted, resets: [] });

test('AC-3 · 2 accepted epics scoring 8 and 12: no baseline (2 of 3), the median is 10, no percent', async () => {
  const w = world();
  accepted(w, 'One', '2026-12-01T00:00:00Z', 8, 1, 1);
  accepted(w, 'Two', '2026-12-02T00:00:00Z', 12, 1, 1);
  epic(w, 'Three', '2026-12-03T00:00:00Z', 1, 1); // signed off, QA not passed: not accepted
  at('2026-12-23T00:00:00Z');
  const r = await reading(w.projectId, DECEMBER);
  assert.deepEqual(r.baseline, NO_BASELINE(2));
  assert.deepEqual(medianOf(r), { value: 10, allSentBack: false });
  assert.equal(r.percent, null);
  // Read again, and as the roadmap data carries it (the last 30 days): still none.
  const c = chartReading(w.projectId);
  assert.deepEqual(c.baseline, NO_BASELINE(2));
  assert.deepEqual(medianOf(c), { value: 10, allSentBack: false });
  assert.equal(c.percent, null);
});

test('AC-3 · 1 accepted epic: no baseline (1 of 3), its score is the median, no percent', async () => {
  const w = world();
  accepted(w, 'One', '2026-12-01T00:00:00Z', 8, 1, 1);
  at('2026-12-23T00:00:00Z');
  const r = await reading(w.projectId, DECEMBER);
  assert.deepEqual(r.baseline, NO_BASELINE(1));
  assert.deepEqual(medianOf(r), { value: 8, allSentBack: false });
  assert.equal(r.percent, null);
});

test('AC-3 · no accepted epic: no baseline (0 of 3), no median, no percent', async () => {
  const w = world();
  epic(w, 'One', '2026-12-01T00:00:00Z', 1, 1);
  at('2026-12-23T00:00:00Z');
  const r = await reading(w.projectId, DECEMBER);
  assert.deepEqual(r.baseline, NO_BASELINE(0));
  assert.deepEqual(r.epics, []);
  assert.equal(r.median, null);
  assert.equal(r.percent, null);
});
