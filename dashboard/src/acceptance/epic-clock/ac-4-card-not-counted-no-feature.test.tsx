/**
 * AC-4 — While an epic has no feature, the system shall show it as not counted and shall not show a
 * number of days for it. "Phase 0: Setup" has an outcome and no feature: its card shows
 * "Not counted: no feature" and no number of days.
 * (The record: server/test/epic-clock-ac-4-no-feature-not-counted.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/epic-clock/ac-4-card-not-counted-no-feature.test.tsx
 */
import { it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, feature, DAYS, NO_FEATURE } from './helpers';

afterEach(cleanup);

it('AC-4 · "Phase 0: Setup", an outcome and no feature: "Not counted: no feature", no number of days', () => {
  const text = cards([
    epic('e0', 'Phase 0: Setup', [], { outcomeAt: '2026-12-01T00:00:00.000Z', outcomeEstimated: false, acceptedAt: null, days: null, reason: NO_FEATURE }),
    epic('e1', 'Sign in', [feature('a1', 'e1')], { outcomeAt: '2026-12-01T00:00:00.000Z', outcomeEstimated: false, acceptedAt: '2026-12-06T00:00:00.000Z', days: 5, reason: '' }),
  ]);
  expect(text('e0')).toContain(NO_FEATURE);
  expect(text('e0')).not.toMatch(DAYS);
  // The card beside it is counted: the words belong to the epic with no feature only.
  expect(text('e1')).not.toContain(NO_FEATURE);
  expect(text('e1')).toContain('5.0 days');
});
