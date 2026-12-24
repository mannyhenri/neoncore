/**
 * AC-3 (GUARD) — When the delivery score is computed, it shall not change with tokens or cost.
 * It already holds today: this test passes before the work, and must still pass after it.
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/tokens-cost-per-epic-ac-3-score.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, world, accepted, featuresOf, work, usage, cartridgeOf, scoreOf, reading, medianOf, finite } from './helpers/tokens-cost-per-epic.ts';

test('AC-3 · same days and share, 1M against 2M tokens: the same score; usage on every epic leaves median, baseline and percent as they were', async () => {
  const w = world();
  const a = accepted(w, 'Alpha', '2026-11-01T00:00:00Z', 10, 2, 2);
  const b = accepted(w, 'Beta', '2026-11-02T00:00:00Z', 10, 2, 2);
  const c = accepted(w, 'Gamma', '2026-11-03T00:00:00Z', 8, 2, 2);
  at('2026-11-20T00:00:00Z');
  const before = await reading(w.projectId);
  const scoresBefore = [scoreOf(w.projectId, a), scoreOf(w.projectId, b), scoreOf(w.projectId, c)];

  const cart = cartridgeOf(w);
  const spend = (epicId: string, day: string, tokens: number): void => {
    for (const [i, f] of featuresOf(w, epicId).entries()) {
      const h = String(10 + i * 2).padStart(2, '0');
      work(w, f, `${day}T${h}:00:00.000Z`, `${day}T${h}:59:00.000Z`);
      usage(cart, `${day}T${h}:30:00.000Z`, tokens / 2);
    }
  };
  spend(a, '2026-11-15', 1_000_000);
  spend(b, '2026-11-16', 2_000_000);
  spend(c, '2026-11-17', 4_000_000);

  assert.deepEqual(scoreOf(w.projectId, a), finite(10), '10 days, all first-time, 1M tokens');
  assert.deepEqual(scoreOf(w.projectId, b), finite(10), '10 days, all first-time, 2M tokens: the same score');
  assert.deepEqual([scoreOf(w.projectId, a), scoreOf(w.projectId, b), scoreOf(w.projectId, c)], scoresBefore, 'no score moved');

  const after = await reading(w.projectId);
  assert.deepEqual(medianOf(after), medianOf(before), 'the median is unchanged');
  assert.deepEqual(after.baseline, before.baseline, 'the baseline is unchanged');
  assert.equal(after.percent, before.percent, 'the percent of baseline is unchanged');
  assert.deepEqual(after.epics.map((e) => e.score), before.epics.map((e) => e.score), "every epic's score in the reading is unchanged");
});
