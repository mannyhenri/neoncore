/**
 * AC-3 — When an epic is read, the system shall give the share of its features that were first-time.
 * The epic card shows "50%" with "2 of 4".
 * (The record: server/test/first-time-ac-3-epic-share.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/first-time-or-sent-back/ac-3-card-share.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, feature } from './helpers';

afterEach(cleanup);

describe('AC-3 · the card of an epic shows its first-time share', () => {
  it('4 features, 2 first-time and 2 sent back: "50%" with "2 of 4"', () => {
    const fs = [feature('a1', 'e1', 'first-time'), feature('a2', 'e1', 'sent-back'), feature('a3', 'e1', 'first-time'), feature('a4', 'e1', 'sent-back')];
    const text = cards([epic('e1', 'Sign in', fs, { firstTime: 2, total: 4, percent: 50 })]).card('e1');
    expect(text).toContain('50%');
    expect(text).toContain('2 of 4');
  });

  it('2 first-time, 1 sent back, 1 no tester yet: still "50%" with "2 of 4"', () => {
    const fs = [feature('a1', 'e1', 'first-time'), feature('a2', 'e1', 'first-time'), feature('a3', 'e1', 'sent-back'), feature('a4', 'e1', 'no-tester-yet')];
    const text = cards([epic('e1', 'Sign in', fs, { firstTime: 2, total: 4, percent: 50 })]).card('e1');
    expect(text).toContain('50%');
    expect(text).toContain('2 of 4');
  });

  it('each card shows the share its own epic carries: "33%" with "1 of 3", "100%" with "1 of 1"', () => {
    const f1 = [feature('a1', 'e1', 'first-time'), feature('a2', 'e1', 'sent-back'), feature('a3', 'e1', 'sent-back')];
    const f2 = [feature('b1', 'e2', 'first-time')];
    const { card } = cards([epic('e1', 'Sign in', f1, { firstTime: 1, total: 3, percent: 33 }), epic('e2', 'Sign out', f2, { firstTime: 1, total: 1, percent: 100 })]);
    expect(card('e1')).toContain('33%');
    expect(card('e1')).toContain('1 of 3');
    expect(card('e1')).not.toContain('100%');
    expect(card('e2')).toContain('100%');
    expect(card('e2')).toContain('1 of 1');
  });
});
