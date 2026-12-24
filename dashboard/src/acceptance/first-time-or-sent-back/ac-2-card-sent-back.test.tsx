/**
 * AC-2 — When a feature fails QA or a tester reports a failure before signing off, the system shall
 * mark it sent back, for good. The card shows "Sent back".
 * (The record: server/test/first-time-ac-2-sent-back.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/first-time-or-sent-back/ac-2-card-sent-back.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, feature, shareOf, wordsIn } from './helpers';

afterEach(cleanup);

describe('AC-2 · the card says "Sent back" on a sent-back feature', () => {
  it('a sent-back feature: its row says "Sent back", and nothing else', () => {
    const fs = [feature('a1', 'e1', 'sent-back')];
    const { row } = cards([epic('e1', 'Sign in', fs, shareOf(fs))]);
    expect(wordsIn(row('a1'))).toEqual(['Sent back']);
  });

  it('features A, B and C sent back beside a first-time one: three rows say "Sent back", one says "First time"', () => {
    const fs = [feature('a', 'e1', 'sent-back'), feature('b', 'e1', 'sent-back'), feature('c', 'e1', 'sent-back'), feature('d', 'e1', 'first-time')];
    const { row } = cards([epic('e1', 'Sign in', fs, shareOf(fs))]);
    expect(['a', 'b', 'c', 'd'].map((id) => wordsIn(row(id)))).toEqual([['Sent back'], ['Sent back'], ['Sent back'], ['First time']]);
  });
});
