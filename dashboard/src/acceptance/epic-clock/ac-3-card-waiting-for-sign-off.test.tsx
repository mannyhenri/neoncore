/**
 * AC-3 — While an epic has no tester sign-off on the latest delivery of every feature that reached
 * testers, the system shall show no acceptance time and no number of days for it, with the reason.
 * (The record: server/test/epic-clock-ac-3-not-accepted-without-signoff.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/epic-clock/ac-3-card-waiting-for-sign-off.test.tsx
 */
import { it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, feature, DAYS, WAITING } from './helpers';

afterEach(cleanup);

it('AC-3 · QA passed, no tester sign-off: the card says "Waiting for a tester sign-off" and no number of days', () => {
  const waits = { outcomeAt: '2026-11-03T00:00:00.000Z', outcomeEstimated: false, acceptedAt: null, days: null, reason: WAITING };
  const text = cards([
    epic('e1', 'Phase 0: Setup', [feature('a1', 'e1'), feature('a2', 'e1')], waits),
    epic('e2', 'Phase 1: Cartridges', [feature('b1', 'e2'), feature('b2', 'e2')], waits),
  ]);
  for (const id of ['e1', 'e2']) {
    expect(text(id)).toContain(WAITING);
    expect(text(id)).not.toMatch(DAYS);
  }
});
