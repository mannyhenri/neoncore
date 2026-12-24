/**
 * AC-1 — When an accepted epic is read, the system shall give the tokens and cost of all its features
 * together, beside its score and not inside it.
 * (The figures: server/test/tokens-cost-per-epic-ac-1-epic.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/tokens-cost-per-epic/ac-1-card-spend.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, finite, numbersIn } from './helpers';

afterEach(cleanup);

describe('AC-1 · the card of an accepted epic shows its tokens and cost beside its score', () => {
  it('6,000,000 tokens at $21.24: the card shows "6M tokens · $21.24", and its score of 4 is unchanged', () => {
    const { spend, score, spendInsideScore } = cards([epic('e1', 'Reports', 4, finite(4), { tokens: 6_000_000, costUsd: 21.24 })]);
    expect(spend('e1')).toBe('6M tokens · $21.24');
    expect(spendInsideScore('e1')).toBe(false);
    expect(numbersIn(score('e1')!)).toEqual([4]);
  });

  it('each card its own, written compact: 1.5M at $5.31, 400K at $1.416 → $1.42, nothing spent → 0 tokens · $0.00', () => {
    const { spend } = cards([
      epic('e1', 'Sign in', 10, finite(10), { tokens: 1_500_000, costUsd: 5.31 }),
      epic('e2', 'Sign out', 6, finite(6), { tokens: 400_000, costUsd: 1.416 }),
      epic('e3', 'Profile', 3, finite(3), { tokens: 0, costUsd: 0 }),
    ]);
    expect(spend('e1')).toBe('1.5M tokens · $5.31');
    expect(spend('e2')).toBe('400K tokens · $1.42');
    expect(spend('e3')).toBe('0 tokens · $0.00');
  });

  it('an epic that is not accepted shows no tokens', () => {
    const { spend } = cards([epic('e1', 'Reports', 4, finite(4), { tokens: 6_000_000, costUsd: 21.24 }), epic('e2', 'Later', null, null, null)]);
    expect(spend('e2')).toBeNull();
    expect(spend('e1')).not.toBeNull();
  });
});
