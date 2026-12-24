/**
 * Measure → the four numbers, and a look back per release (2.2.3).
 *
 * REQUESTED: "in the measure section in the document idea to release map there are a few gaps we
 * don't have in neoncore (like the four numbers to measure), add these gaps."
 *
 * SCOPE — 3 things × their states:
 *   M1 the four numbers — 4 tiles × 2 states: nothing yet (never a zero) / counted
 *   M2 a release, looked back on — 3 problem states: none / open / fixed
 *   M3 the two things the person records — "It caused a problem" (needs a line) and "It is fixed"
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import type { DeliveryNumbers, Project, ReleaseLookBack } from '../../types';

const getDeliveryNumbers = vi.fn();
const reportReleaseProblem = vi.fn();
const restoreReleaseProblem = vi.fn();
vi.mock('../../lib/api', () => ({ api: {
  getDeliveryNumbers: (...a: unknown[]) => getDeliveryNumbers(...a), reportReleaseProblem: (...a: unknown[]) => reportReleaseProblem(...a), restoreReleaseProblem: (...a: unknown[]) => restoreReleaseProblem(...a),
} }));
import { DeliveryNumbersPanel } from '../DeliveryNumbers';

const project = { id: 'p1', name: 'Shop' } as unknown as Project;
const TILES = ['lead-time', 'frequency', 'change-failure', 'restore'] as const;
const back = (o: Partial<ReleaseLookBack>): ReleaseLookBack => ({
  release: '1.2', releasedAt: '2026-12-10T12:00:00.000Z', inWindow: true, entries: 3, kinds: { added: 2, changed: 0, fixed: 1, removed: 0, security: 0 },
  features: [{ id: 'f1', name: 'Checkout', leadDays: 8 }, { id: 'f2', name: 'Search', leadDays: null }], sentBack: 2, testerFinds: { bugs: 1, changes: 3 },
  deploy: null, problem: null, ...o,
});
const numbers = (o: Partial<DeliveryNumbers>): DeliveryNumbers => ({
  windowDays: 90, leadTime: { days: 8, features: 4 }, frequency: { last30: 2, last90: 4, perWeek: 0.31 },
  changeFailure: { rate: 0.75, failed: 3, total: 4, failedDeploys: 1 }, restore: { hours: 4, restored: 2, open: 1 },
  releases: [
    back({ release: '1.3', deploy: { status: 'done', title: 'Deploy the site', where: 'Vercel', url: 'https://shop.example' } }),
    back({ release: '1.2', problem: { id: 'pr2', release: '1.2', note: 'Checkout returned 500', startedAt: '2026-12-10T13:00:00.000Z', restoredAt: null, hours: null } }),
    back({ release: '1.1', inWindow: false, problem: { id: 'pr1', release: '1.1', note: 'Slow search', startedAt: '2026-08-01T10:00:00.000Z', restoredAt: '2026-08-01T14:00:00.000Z', hours: 4 } }),
  ], ...o,
});
const empty = (): DeliveryNumbers => ({
  windowDays: 90, leadTime: { days: null, features: 0 }, frequency: { last30: 0, last90: 0, perWeek: null },
  changeFailure: { rate: null, failed: 0, total: 0, failedDeploys: 0 }, restore: { hours: null, restored: 0, open: 0 }, releases: [],
});
const show = async (n: DeliveryNumbers) => {
  getDeliveryNumbers.mockResolvedValue(n);
  render(<DeliveryNumbersPanel project={project} version={0} />);
  await screen.findByTestId('delivery-numbers');
};
const tile = (k: string) => screen.getByTestId(`number-${k}`);
const row = (release: string) => screen.getAllByTestId('look-back').find((r) => r.getAttribute('data-release') === release)!;

beforeEach(() => { getDeliveryNumbers.mockReset(); reportReleaseProblem.mockReset(); restoreReleaseProblem.mockReset(); });

describe('M1 · the four numbers', () => {
  it('nothing released: all 4 say "nothing yet" — none claims a zero', async () => {
    await show(empty());
    for (const k of TILES) {
      expect(tile(k).getAttribute('data-empty'), k).toBe('true');
      expect(within(tile(k)).getByTestId('number-value').textContent, k).toBe('Nothing yet');
    }
    expect(screen.queryAllByTestId('look-back')).toHaveLength(0);
    expect(screen.getByTestId('no-releases').textContent).toMatch(/Nothing has been released/);
  });
  it('counted: each of the 4 shows its number and what it was counted from', async () => {
    await show(numbers({}));
    const want: Record<(typeof TILES)[number], [string, RegExp]> = {
      'lead-time': ['8 days', /median of 4 features, from start to the release they went out in/],
      'frequency': ['4 releases', /in the last 90 days · 2 in the last 30 · about 1 every 3 weeks/],
      'change-failure': ['75%', /3 of 4 releases caused a problem · 1 release attempt did not go out/],
      'restore': ['4 hours', /median of 2 problems fixed · 1 still open/],
    };
    for (const k of TILES) {
      expect(tile(k).getAttribute('data-empty'), k).toBe('false');
      expect(within(tile(k)).getByTestId('number-value').textContent, k).toBe(want[k][0]);
      expect(tile(k).textContent, k).toMatch(want[k][1]);
    }
    expect(screen.getByTestId('delivery-source').textContent).toMatch(/you record/i);
  });
  it('a released project with no problem recorded reads 0%, and "nothing yet" for time to restore', async () => {
    await show(numbers({ changeFailure: { rate: 0, failed: 0, total: 4, failedDeploys: 0 }, restore: { hours: null, restored: 0, open: 0 } }));
    expect(within(tile('change-failure')).getByTestId('number-value').textContent).toBe('0%');
    expect(tile('change-failure').textContent).toMatch(/0 of 4 releases caused a problem/);
    expect(within(tile('restore')).getByTestId('number-value').textContent).toBe('Nothing yet');
  });
});

describe('M2 · each release, looked back on', () => {
  it('says what went into it and how it went — in the 3 problem states', async () => {
    await show(numbers({}));
    expect(screen.getAllByTestId('look-back').map((r) => r.getAttribute('data-release'))).toEqual(['1.3', '1.2', '1.1']);
    expect(row('1.3').textContent).toMatch(/3 entries.*2 added.*1 fixed/);
    expect(row('1.3').textContent).not.toMatch(/0 changed/);
    expect(row('1.3').textContent).toMatch(/Checkout.*8 days/);
    expect(row('1.3').textContent).toMatch(/sent back 2 times/);
    expect(row('1.3').textContent).toMatch(/Testers found 1 bug and asked for 3 changes/);
    expect(row('1.3').textContent).toMatch(/Went out by: Deploy the site.*Vercel/);
    expect(['1.3', '1.2', '1.1'].map((r) => row(r).getAttribute('data-problem'))).toEqual(['none', 'open', 'fixed']);
    expect(within(row('1.3')).getByRole('button', { name: 'It caused a problem' })).toBeTruthy();
    expect(row('1.2').textContent).toMatch(/Problem: Checkout returned 500/);
    expect(within(row('1.2')).getByRole('button', { name: 'It is fixed' })).toBeTruthy();
    expect(within(row('1.2')).queryByRole('button', { name: 'It caused a problem' })).toBeNull();
    expect(row('1.1').textContent).toMatch(/Slow search.*fixed after 4 hours/);
    expect(row('1.1').textContent).toMatch(/older than 90 days, not counted/);
  });
});

describe('M3 · what the person records', () => {
  it('"It caused a problem" needs a line, then records it and shows the new numbers', async () => {
    const after = numbers({ changeFailure: { rate: 1, failed: 4, total: 4, failedDeploys: 1 } });
    reportReleaseProblem.mockResolvedValue(after);
    await show(numbers({}));
    fireEvent.click(within(row('1.3')).getByRole('button', { name: 'It caused a problem' }));
    const note = within(row('1.3')).getByLabelText('What went wrong') as HTMLInputElement;
    const record = within(row('1.3')).getByRole('button', { name: 'Record it' }) as HTMLButtonElement;
    expect(record.disabled).toBe(true);
    fireEvent.change(note, { target: { value: '  Login loop  ' } });
    expect(record.disabled).toBe(false);
    fireEvent.click(record);
    await waitFor(() => expect(reportReleaseProblem).toHaveBeenCalledWith('p1', '1.3', 'Login loop'));
    await waitFor(() => expect(within(tile('change-failure')).getByTestId('number-value').textContent).toBe('100%'));
  });
  it('"It is fixed" marks that problem fixed', async () => {
    restoreReleaseProblem.mockResolvedValue(numbers({ restore: { hours: 5, restored: 3, open: 0 } }));
    await show(numbers({}));
    fireEvent.click(within(row('1.2')).getByRole('button', { name: 'It is fixed' }));
    await waitFor(() => expect(restoreReleaseProblem).toHaveBeenCalledWith('p1', 'pr2'));
    await waitFor(() => expect(within(tile('restore')).getByTestId('number-value').textContent).toBe('5 hours'));
  });
  it('shows what the server refused', async () => {
    restoreReleaseProblem.mockRejectedValue(new Error('this problem is already marked fixed'));
    await show(numbers({}));
    fireEvent.click(within(row('1.2')).getByRole('button', { name: 'It is fixed' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/already marked fixed/);
  });
});
