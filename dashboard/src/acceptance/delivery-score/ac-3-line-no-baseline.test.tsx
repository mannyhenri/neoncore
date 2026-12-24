/**
 * AC-3 — When fewer than 3 epics of a project are accepted, the system shall report no baseline and
 * no percentage.
 * (The reading: server/test/delivery-score-ac-3-no-baseline.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/delivery-score/ac-3-line-no-baseline.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { line, reading, scored, numbersIn, NO_ACCEPTED_EPIC } from './helpers';

afterEach(cleanup);

describe('AC-3 · the line says "no baseline yet (n of 3)" and shows no percent', () => {
  it('2 accepted epics scoring 8 and 12: "no baseline yet (2 of 3)", the median 10, no "%"', async () => {
    const l = await line(reading({ epics: [scored('a', 8), scored('b', 12)], median: { value: 10, allSentBack: false }, baseline: { value: null, accepted: 2, resets: [] }, percent: null }));
    expect(l.part('baseline')).toContain('no baseline yet (2 of 3)');
    expect(numbersIn(l.part('median')!)).toEqual([10]);
    expect(l.part('percent')).toBeNull();
    expect(l.text()).not.toContain('%');
  });

  it('1 accepted epic: "no baseline yet (1 of 3)"', async () => {
    const l = await line(reading({ epics: [scored('a', 8)], median: { value: 8, allSentBack: false }, baseline: { value: null, accepted: 1, resets: [] }, percent: null }));
    expect(l.part('baseline')).toContain('no baseline yet (1 of 3)');
    expect(l.text()).not.toContain('%');
  });

  it('no accepted epic: "no baseline yet (0 of 3)", "no accepted epic in this period", no "%"', async () => {
    const l = await line(reading());
    expect(l.part('baseline')).toContain('no baseline yet (0 of 3)');
    expect(l.part('median')).toContain(NO_ACCEPTED_EPIC);
    expect(l.part('percent')).toBeNull();
    expect(l.text()).not.toContain('%');
  });
});
