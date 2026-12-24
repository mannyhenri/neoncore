/**
 * AC-4 — When the target date passes, the system shall show the reading on that date against the target.
 * (The reading on the date: server/test/goal-reads-its-number-ac-4-verdict.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/goal-reads-its-number/ac-4-page-verdict.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { goalPage } from './helpers';

afterEach(cleanup);

describe('AC-4 · past its date, the goal page shows the reading on that date against the target', () => {
  it("2027-01-30 passed, 82 on that date: 'not reached, 82 against 70'", () => {
    const p = goalPage({
      measureSource: 'typed', start: 100, now: 65, daysLeft: -2, late: true, verdict: 'not reached, 82 against 70',
      checkins: [{ value: 82, source: 'typed', at: '2027-01-29T10:00:00.000Z' }, { value: 65, source: 'typed', at: '2027-02-03T09:00:00.000Z' }],
    });
    expect(p.verdict(), 'an element marked data-goal-verdict').not.toBeNull();
    expect(p.verdict()).toContain('not reached, 82 against 70');
  });

  it('before the date there is no verdict on the page', () => {
    const p = goalPage({ measureSource: 'typed', start: 100, now: 82, verdict: '' });
    expect(p.verdict()).toBeNull();
  });
});
