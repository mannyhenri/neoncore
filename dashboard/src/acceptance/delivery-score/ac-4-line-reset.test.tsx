/**
 * AC-4 — When the third epic of a project is accepted, the system shall fix the baseline as the
 * median of the three and never change it unless a person resets it.
 * (The baseline and its record: server/test/delivery-score-ac-4-baseline.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/delivery-score/ac-4-line-reset.test.tsx
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent } from '@testing-library/react';
import { line, reading, scored, numbersIn } from './helpers';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const FOUR = reading({ from: '2026-12-01', to: '2027-01-31', epics: [scored('a', 8), scored('b', 12), scored('c', 20), scored('d', 30)], median: { value: 16, allSentBack: false }, baseline: { value: 12, accepted: 4, resets: [] }, percent: 133 });

describe('AC-4 · the line shows the baseline, and a person resets it only after confirming', () => {
  it('the baseline 12 is shown, with "Reset baseline"', async () => {
    const l = await line(FOUR);
    expect(numbersIn(l.part('baseline')!)).toEqual([12]);
    expect(l.part('baseline')).not.toContain('no baseline yet');
    expect(l.button('reset')?.textContent).toContain('Reset baseline');
    expect(l.button('reset-confirm')).toBeNull();
  });

  it('"Reset baseline" alone resets nothing: it asks; the reset happens once, on the confirmation', async () => {
    const browserConfirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const l = await line(FOUR);
    fireEvent.click(l.button('reset')!);
    expect(l.onReset).not.toHaveBeenCalled();
    expect(browserConfirm).not.toHaveBeenCalled();
    expect(l.button('reset-confirm')).not.toBeNull();
    fireEvent.click(l.button('reset-confirm')!);
    expect(l.onReset).toHaveBeenCalledTimes(1);
    expect(l.onDownload).not.toHaveBeenCalled();
  });

  it('after a reset the line shows the new baseline, 20', async () => {
    const l = await line({ ...FOUR, baseline: { value: 20, accepted: 4, resets: [{ previous: 12, at: '2027-01-05T09:00:00.000Z' }] }, percent: 80 });
    expect(numbersIn(l.part('baseline')!)[0]).toBe(20);
    expect(l.part('percent')).toContain('80%');
  });
});
