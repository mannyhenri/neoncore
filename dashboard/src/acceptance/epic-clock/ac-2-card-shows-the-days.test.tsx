/**
 * AC-2 — ... and show the days from outcome time to acceptance time, to one decimal.
 * The card of an epic accepted five days after its outcome was written renders "5.0 days".
 * (The record: server/test/epic-clock-ac-2-accepted-and-days.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/epic-clock/ac-2-card-shows-the-days.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, feature, DAYS } from './helpers';

afterEach(cleanup);

describe('AC-2 · the card of an accepted epic shows its days', () => {
  it('outcome 2026-12-01, accepted 2026-12-06: "5.0 days"', () => {
    const text = cards([
      epic('e1', 'Sign in', [feature('a1', 'e1'), feature('a2', 'e1')],
        { outcomeAt: '2026-12-01T00:00:00.000Z', outcomeEstimated: false, acceptedAt: '2026-12-06T00:00:00.000Z', days: 5, reason: '' }),
    ])('e1');
    expect(text).toContain('5.0 days');
    expect(text).not.toContain('est.');
  });

  it('one decimal, always: 7.5 days, 12.0 days; an estimated outcome time says "est."', () => {
    const text = cards([
      epic('e1', 'Sign in', [feature('a1', 'e1')], { outcomeAt: '2026-12-01T00:00:00.000Z', outcomeEstimated: false, acceptedAt: '2026-12-08T12:00:00.000Z', days: 7.5, reason: '' }),
      epic('e2', 'Phase 1', [feature('b1', 'e2')], { outcomeAt: '2026-11-02T08:00:00.000Z', outcomeEstimated: true, acceptedAt: '2026-11-14T08:00:00.000Z', days: 12, reason: '' }),
    ]);
    expect(text('e1')).toContain('7.5 days');
    expect(text('e1')).not.toContain('est.');
    expect(text('e2')).toContain('12.0 days');
    expect(text('e2')).toContain('est.');
    expect(text('e1').match(DAYS)?.[0]).toBe('7.5 days');
  });
});
