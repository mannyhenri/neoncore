/**
 * AC-3 — When there is no baseline, the system shall not write a check-in and the goal shall say why.
 * (No check-in is written: server/test/goal-reads-its-number-ac-3-no-baseline.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/goal-reads-its-number/ac-3-page-no-baseline.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { goalPage } from './helpers';

afterEach(cleanup);

describe('AC-3 · the goal page says why there is no number yet', () => {
  it("2 of 3 epics accepted: the reading says 'no baseline yet (2 of 3)', and no start 100", () => {
    const p = goalPage({ start: null, now: null, reading: { baselineEpics: [], why: 'no baseline yet (2 of 3)' } });
    const r = p.reading();
    expect(r, 'a goal reading the delivery score has an element marked data-goal-reading').not.toBeNull();
    expect(r).toContain('no baseline yet (2 of 3)');
    expect(r!.toLowerCase()).not.toContain('start 100');
  });
});
