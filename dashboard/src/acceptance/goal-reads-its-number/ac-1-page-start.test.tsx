/**
 * AC-1 — When the baseline of the goal's project is fixed, the system shall set the goal's start value
 * to 100 and say which 3 epics it came from.
 * (The start value and the epics: server/test/goal-reads-its-number-ac-1-start.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/goal-reads-its-number/ac-1-page-start.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { goalPage } from './helpers';

afterEach(cleanup);

describe('AC-1 · the goal page shows start 100 and the three epics it came from', () => {
  it("start 100 from Ten, Twelve and Twenty: the reading says 'start 100' and names all three", () => {
    const p = goalPage({ start: 100, now: null, reading: { baselineEpics: ['Ten', 'Twelve', 'Twenty'], why: '' } });
    const r = p.reading();
    expect(r, 'a goal reading the delivery score has an element marked data-goal-reading').not.toBeNull();
    expect(r!.toLowerCase()).toContain('start 100');
    for (const name of ['Ten', 'Twelve', 'Twenty']) expect(r).toContain(name);
    expect(r).not.toContain('no baseline yet');
  });

  it('a goal that does not read the delivery score has no such element', () => {
    const p = goalPage({ measureSource: 'typed', start: 40, now: null, reading: null });
    expect(p.reading()).toBeNull();
  });
});
