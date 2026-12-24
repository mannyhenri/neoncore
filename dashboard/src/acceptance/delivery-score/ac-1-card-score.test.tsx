/**
 * AC-1 — When an epic is accepted, the system shall compute its score as days divided by first-time share.
 * The roadmap card of the epic shows the score beside its clock.
 * (The figure: server/test/delivery-score-ac-1-score.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/delivery-score/ac-1-card-score.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, finite, numbersIn } from './helpers';

afterEach(cleanup);

describe('AC-1 · the card of an accepted epic shows its score beside the clock', () => {
  it('10 days, 2 of 4 first-time: the card shows 20, and still its clock of 10.0 days', () => {
    const { score, clock } = cards([epic('e1', 'Sign in', 10, 2, 4, finite(20))]);
    expect(score('e1')).not.toBeNull();
    expect(numbersIn(score('e1')!)).toEqual([20]);
    expect(clock('e1')).toContain('10.0 days');
  });

  it('each card shows its own: 20, 10 and 11.3', () => {
    const { score } = cards([epic('e1', 'Sign in', 10, 2, 4, finite(20)), epic('e2', 'Sign out', 10, 4, 4, finite(10)), epic('e3', 'Profile', 7.5, 2, 3, finite(11.3))]);
    expect(numbersIn(score('e1')!)).toEqual([20]);
    expect(numbersIn(score('e2')!)).toEqual([10]);
    expect(numbersIn(score('e3')!)).toEqual([11.3]);
  });

  it('an epic that is not accepted shows no score', () => {
    const { score } = cards([epic('e1', 'Sign in', 10, 2, 4, finite(20)), epic('e2', 'Sign out', null, 1, 1, null)]);
    expect(score('e2')).toBeNull();
    expect(score('e1')).not.toBeNull();
  });

  it('a score counted from an estimated outcome time is marked "est."', () => {
    const { score } = cards([epic('e1', 'Sign in', 10, 1, 2, finite(20, true), true), epic('e2', 'Sign out', 10, 1, 2, finite(20))]);
    expect(numbersIn(score('e1')!)).toEqual([20]);
    expect(score('e1')).toContain('est.');
    expect(score('e2')).not.toContain('est.');
  });
});
