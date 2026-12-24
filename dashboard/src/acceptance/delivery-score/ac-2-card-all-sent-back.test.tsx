/**
 * AC-2 — When no feature of an accepted epic was first-time, the system shall show its score as
 * 'all sent back' and count it as worst in a median, without dividing by zero.
 * (The figure and the median: server/test/delivery-score-ac-2-all-sent-back.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/delivery-score/ac-2-card-all-sent-back.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { cards, epic, line, reading, scored, finite, numbersIn, SENT_BACK, ALL_SENT_BACK } from './helpers';

afterEach(cleanup);

describe('AC-2 · "all sent back" on the card and on the line', () => {
  it('accepted after 6 days, 3 features, 0 first-time: the card says "all sent back", no number, no Infinity, no NaN', () => {
    const { score, card } = cards([epic('e1', 'Sign in', 6, 0, 3, SENT_BACK), epic('e2', 'Sign out', 8, 1, 1, finite(8))]);
    expect(score('e1')).toContain(ALL_SENT_BACK);
    expect(numbersIn(score('e1')!)).toEqual([]);
    expect(card('e1')).not.toMatch(/Infinity|NaN|∞/);
    expect(score('e2')).not.toContain(ALL_SENT_BACK);
  });

  it('a period whose median is "all sent back": the line says so, with no percent', async () => {
    const l = await line(reading({ epics: [scored('a', 8), scored('b', null), scored('c', null)], median: { value: null, allSentBack: true }, baseline: { value: 12, accepted: 6, resets: [] }, percent: null }));
    expect(l.part('median')).toContain(ALL_SENT_BACK);
    expect(numbersIn(l.part('median')!)).toEqual([]);
    expect(l.part('percent')).toBeNull();
    expect(l.text()).not.toMatch(/Infinity|NaN|∞|%/);
  });

  it('a period scoring 8, all sent back, 12: the line shows the median 12', async () => {
    const l = await line(reading({ epics: [scored('a', 8), scored('b', null), scored('c', 12)], median: { value: 12, allSentBack: false }, baseline: { value: 12, accepted: 6, resets: [] }, percent: 100 }));
    expect(numbersIn(l.part('median')!)).toEqual([12]);
    expect(l.part('median')).not.toContain(ALL_SENT_BACK);
  });
});
