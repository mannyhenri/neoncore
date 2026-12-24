/**
 * AC-1 — When a feature's first QA run passes and its first tester answer is a sign-off, the system
 * shall mark it first-time. The epic card shows "First time" on it.
 * (The record: server/test/first-time-ac-1-first-time.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/first-time-or-sent-back/ac-1-card-first-time.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, feature, shareOf, wordsIn } from './helpers';

afterEach(cleanup);

describe('AC-1 · the card says "First time" on a first-time feature', () => {
  it('a first-time feature: its row says "First time", and nothing else', () => {
    const fs = [feature('a1', 'e1', 'first-time')];
    const { row } = cards([epic('e1', 'Sign in', fs, shareOf(fs))]);
    expect(wordsIn(row('a1'))).toEqual(['First time']);
  });

  it('only the first-time features of a card say it', () => {
    const fs = [feature('a1', 'e1', 'first-time'), feature('a2', 'e1', 'sent-back'), feature('a3', 'e1', 'first-time')];
    const { row } = cards([epic('e1', 'Sign in', fs, shareOf(fs))]);
    expect(wordsIn(row('a1'))).toEqual(['First time']);
    expect(row('a2')).not.toContain('First time');
    expect(wordsIn(row('a3'))).toEqual(['First time']);
  });
});
