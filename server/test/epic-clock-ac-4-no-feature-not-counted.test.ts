/**
 * AC-4 — While an epic has no feature, the system shall show it as not counted and shall not show a
 * number of days for it.
 * (The card: dashboard/src/acceptance/epic-clock/ac-4-card-not-counted-no-feature.test.tsx)
 *
 *   cd server && NODE_ENV=test node --import tsx --test test/epic-clock-ac-4-no-feature-not-counted.test.ts
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpic } from '../src/lib/roadmap.ts';
import { at, T, clockOf, world, NO_FEATURE } from './helpers/epic-clock.ts';

test('AC-4 · "Phase 0: Setup" has an outcome and no feature: not counted, no acceptance, no days', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Phase 0: Setup', outcome: 'The project is set up' }).id;
  at('2026-12-23T00:00:00Z');
  assert.deepEqual(clockOf(w.projectId, e), { outcomeAt: T('2026-12-01T00:00:00Z'), outcomeEstimated: false, acceptedAt: null, days: null, reason: NO_FEATURE });
});

test('AC-4 · the same with no outcome written: it is the missing feature that is said', () => {
  const w = world();
  at('2026-12-01T00:00:00Z');
  const e = createEpic(w.projectId, { name: 'Phase 0: Setup' }).id;
  const c = clockOf(w.projectId, e);
  assert.deepEqual({ acceptedAt: c.acceptedAt, days: c.days, reason: c.reason }, { acceptedAt: null, days: null, reason: NO_FEATURE });
});
