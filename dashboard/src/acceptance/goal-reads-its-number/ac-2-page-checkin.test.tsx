/**
 * AC-2 — When an epic is accepted after the baseline, the system shall write a check-in with the new
 * percent of baseline, naming the epics it was computed from.
 * (The check-in itself: server/test/goal-reads-its-number-ac-2-checkin.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/goal-reads-its-number/ac-2-page-checkin.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { goalPage, DELIVERY_SCORE } from './helpers';

afterEach(cleanup);

describe('AC-2 · a check-in read from the delivery score names its epics on the goal page', () => {
  it('the check-in of 75 from Eight and Ten B: its row shows 75 and both names, and is not called typed', () => {
    const p = goalPage({
      start: 100, now: 75, reading: { baselineEpics: ['Ten', 'Twelve', 'Twenty'], why: '' },
      checkins: [{ value: 75, source: DELIVERY_SCORE, epics: ['Eight', 'Ten B'], at: '2027-01-13T00:00:00.000Z' }],
    });
    const rows = p.checkinRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('75');
    expect(rows[0]).toContain('Eight');
    expect(rows[0]).toContain('Ten B');
    expect(rows[0]).not.toMatch(/\btyped\b/);
  });
});
