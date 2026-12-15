/**
 * A PROJECT'S QA TARGET IS FOUND, NOT TYPED — what the QA section shows of it.
 *
 * REQUESTED: "adding a QA target should be done automatically through the project … right now
 * it's done manually and it shouldn't."
 *
 * The set is QA_SETUP_STATUSES: each status has its own words, and only the ones a person can do
 * something about have a button.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { qaApi, type QaApi } from '../../../lib/qaApi';
import { QA_SETUP_STATUSES, type QaSetupStatus, type QaTargetSetup } from '../types';
import { TargetSetups, SETUP_COPY } from '../TargetSetups';
import { QaPage } from '../QaPage';

vi.mock('../../../hooks/useSocket', () => ({ useSocket: () => {} }));
afterEach(cleanup);

const row = (status: QaSetupStatus, over: Partial<QaTargetSetup> = {}): QaTargetSetup => ({
  projectId: `p-${status}`, projectName: `Project ${status}`, status, reason: status === 'none' ? 'a command-line tool' : status === 'failed' ? 'the cartridge finished without submitting' : '',
  targetId: status === 'done' ? 't1' : '', queued: false, ...over,
});
const api = (rows: QaTargetSetup[], over: Partial<QaApi> = {}) => ({ ...qaApi, targetSetups: vi.fn().mockResolvedValue(rows), findTargets: vi.fn().mockResolvedValue(rows), ...over }) as QaApi;

/** Which statuses a person can act on. */
const ASK_AGAIN: Record<QaSetupStatus, boolean> = { waiting: false, asking: false, done: false, none: true, failed: true };

describe('every setup status', () => {
  it('has its own words', () => {
    expect(Object.keys(SETUP_COPY).sort()).toEqual([...QA_SETUP_STATUSES].sort());
    expect(new Set(QA_SETUP_STATUSES.map((s) => SETUP_COPY[s](row(s)))).size).toBe(QA_SETUP_STATUSES.length);
  });

  for (const status of QA_SETUP_STATUSES) {
    it(`${status}: ${status === 'done' ? 'is not listed — there is nothing left to say' : 'is listed with its words'}${ASK_AGAIN[status] ? ', and can be asked again' : ''}`, async () => {
      const a = api([row(status)]);
      const { container } = render(<TargetSetups api={a} pollMs={0} />);
      await waitFor(() => expect(a.targetSetups).toHaveBeenCalled());
      await act(async () => {});
      const item = container.querySelector(`[data-qa-setup="p-${status}"]`);
      if (status === 'done') { expect(item).toBeNull(); expect(container.querySelector('[data-qa-setups]')).toBeNull(); return; }
      expect(item).not.toBeNull();
      expect(item!.getAttribute('data-status')).toBe(status);
      expect(item!.textContent).toContain(`Project ${status}`);
      expect(item!.textContent).toContain(SETUP_COPY[status](row(status)));
      const again = item!.querySelector('[data-qa-setup-ask]');
      expect(!!again).toBe(ASK_AGAIN[status]);
      if (again) {
        await act(async () => { fireEvent.click(again); });
        expect(a.findTargets).toHaveBeenCalledWith(`p-${status}`);
      }
    });
  }

  it('asking, with the cartridge still busy, says the question is waiting its turn', async () => {
    const { container } = render(<TargetSetups api={api([row('asking', { queued: true })])} pollMs={0} />);
    await waitFor(() => expect(container.querySelector('[data-qa-setup]')).not.toBeNull());
    expect(container.textContent).toMatch(/busy/);
  });
});

it('a target that appears is announced, so the page loads it without a reload', async () => {
  const targetSetups = vi.fn().mockResolvedValueOnce([row('asking')]).mockResolvedValue([row('asking', { status: 'done', targetId: 't9' })]);
  const onTarget = vi.fn();
  render(<TargetSetups api={api([], { targetSetups })} pollMs={20} onTarget={onTarget} />);
  await waitFor(() => expect(onTarget).toHaveBeenCalledTimes(1));
});

it('with no target yet, the page says NeonCore finds it and keeps the form out of the way', async () => {
  const a = api([row('asking')], { targets: vi.fn().mockResolvedValue([]), projects: vi.fn().mockResolvedValue([]), triageSources: vi.fn().mockResolvedValue([]), features: vi.fn().mockResolvedValue([]) });
  const { container } = render(<QaPage api={a} origin="http://localhost:4040" />);
  await waitFor(() => expect(container.querySelector('[data-qa-setup="p-asking"]')).not.toBeNull());
  expect(screen.getByText(/NeonCore finds each project’s target itself/)).toBeTruthy();
  const byHand = container.querySelector('details[data-qa-target-by-hand]') as HTMLDetailsElement;
  expect(byHand).not.toBeNull();
  expect(byHand.open).toBe(false);
});
