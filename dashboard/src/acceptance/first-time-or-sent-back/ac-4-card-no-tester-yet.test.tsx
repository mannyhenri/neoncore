/**
 * AC-4 — When a feature never reached a tester, the system shall say so and not count it as first-time.
 * The card shows "No tester yet"; an epic whose only feature it is has a share of 0% (0 of 1).
 * (The record: server/test/first-time-ac-4-no-tester-yet.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/first-time-or-sent-back/ac-4-card-no-tester-yet.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, feature, wordsIn } from './helpers';

afterEach(cleanup);

describe('AC-4 · the card says "No tester yet", and counts it in the base', () => {
  it('its only feature never reached a tester: the row says "No tester yet", the card "0%" with "0 of 1"', () => {
    const fs = [feature('a1', 'e1', 'no-tester-yet')];
    const { card, row } = cards([epic('e1', 'Sign in', fs, { firstTime: 0, total: 1, percent: 0 })]);
    expect(wordsIn(row('a1'))).toEqual(['No tester yet']);
    expect(card('e1')).toMatch(/(^|\D)0%/);
    expect(card('e1')).toContain('0 of 1');
  });

  it('beside a first-time feature, only the one without a tester says "No tester yet"', () => {
    const fs = [feature('a1', 'e1', 'first-time'), feature('a2', 'e1', 'no-tester-yet')];
    const { row } = cards([epic('e1', 'Sign in', fs, { firstTime: 1, total: 2, percent: 50 })]);
    expect(wordsIn(row('a1'))).toEqual(['First time']);
    expect(wordsIn(row('a2'))).toEqual(['No tester yet']);
  });
});
