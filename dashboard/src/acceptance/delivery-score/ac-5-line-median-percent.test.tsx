/**
 * AC-5 — When a period is read, the system shall give the median score of the epics accepted in it
 * and that median as a percent of the baseline.
 * (The reading: server/test/delivery-score-ac-5-period.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/delivery-score/ac-5-line-median-percent.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { line, reading, scored, numbersIn, NO_ACCEPTED_EPIC } from './helpers';

afterEach(cleanup);

const BASELINE = { value: 12, accepted: 7, resets: [] };

describe('AC-5 · the line shows the period, its median and the percent of the baseline', () => {
  it('baseline 12, a period holding 6, 9 and 15: the line shows 9 and 75%', async () => {
    const l = await line(reading({ epics: [scored('a', 6), scored('b', 9), scored('c', 15)], median: { value: 9, allSentBack: false }, baseline: BASELINE, percent: 75 }));
    expect(numbersIn(l.part('median')!)).toEqual([9]);
    expect(numbersIn(l.part('percent')!)).toEqual([75]);
    expect(l.part('percent')).toContain('75%');
    expect(numbersIn(l.part('baseline')!)).toEqual([12]);
    expect(l.part('period')).toContain('2026-12-01');
    expect(l.part('period')).toContain('2026-12-31');
  });

  it('a period holding 9 and 15: 12 and 100%', async () => {
    const l = await line(reading({ from: '2026-12-08', to: '2026-12-15', epics: [scored('b', 9), scored('c', 15)], median: { value: 12, allSentBack: false }, baseline: BASELINE, percent: 100 }));
    expect(numbersIn(l.part('median')!)).toEqual([12]);
    expect(l.part('percent')).toContain('100%');
    expect(l.part('period')).toContain('2026-12-08');
    expect(l.part('period')).toContain('2026-12-15');
  });

  it('a period with no accepted epic: "no accepted epic in this period", no percent, the baseline still shown', async () => {
    const l = await line(reading({ from: '2027-02-01', to: '2027-02-28', baseline: BASELINE }));
    expect(l.part('median')).toContain(NO_ACCEPTED_EPIC);
    expect(l.part('percent')).toBeNull();
    expect(l.text()).not.toContain('%');
    expect(numbersIn(l.part('baseline')!)).toEqual([12]);
  });
});
