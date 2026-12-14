import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react';
import { NotificationCenter } from '../NotificationCenter';
import type { NeedsYouItem } from '../../types';

const { getNeedsYou, dismissNeedsYou } = vi.hoisted(() => ({ getNeedsYou: vi.fn(), dismissNeedsYou: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: { getNeedsYou, dismissNeedsYou } }));
const { useNeedsYou } = await import('../../hooks/useNeedsYou');

/**
 * "We should be able to dismiss those in the notifications." Every "needs you" row has its own
 * Dismiss: it clears THAT item (by its key), and never opens the feature the row links to.
 * SET-BASED over every kind the list can show.
 */
const KINDS: NeedsYouItem['kind'][] = ['questions', 'plan', 'start', 'tests', 'checklist', 'cartridge', 'stopped', 'run', 'mark-done', 'merge-blocked', 'merge-yourself'];
const item = (kind: NeedsYouItem['kind'], i: number): NeedsYouItem => ({
  key: `key-${kind}`, kind, title: `Feature ${i}`, what: `What to do about ${kind}.`,
  since: `2026-11-2${i % 10}T12:00:00Z`, projectId: 'proj', goalId: `goal-${i}`, pilotId: `p${i}`, workflowId: '',
});
const noop = () => {};

describe('NotificationCenter — dismissing what needs you', () => {
  it('every row has a Dismiss that clears exactly its key and does not open the feature', () => {
    const items = KINDS.map(item);
    const onDismiss = vi.fn();
    render(<NotificationCenter pendingPermissions={[]} stuckAlerts={[]} workflowNotifications={[]} needsYou={items}
      agents={[]} onDecide={noop} onDismissStuck={noop} onDismissWorkflow={noop} onDismissNeedsYou={onDismiss} />);
    fireEvent.click(screen.getByTitle('Notifications'));
    window.location.hash = '#start';
    const buttons = screen.getAllByTestId('needs-you-dismiss');
    expect(buttons).toHaveLength(KINDS.length);
    buttons.forEach((b, i) => {
      expect(b.getAttribute('aria-label')).toBe(`Dismiss: ${items[i].title}`);
      fireEvent.click(b);
      expect(onDismiss).toHaveBeenLastCalledWith(items[i].key);
    });
    expect(onDismiss).toHaveBeenCalledTimes(KINDS.length);
    expect(window.location.hash).toBe('#start');
  });

  it('without a dismiss handler, no Dismiss button is shown', () => {
    render(<NotificationCenter pendingPermissions={[]} stuckAlerts={[]} workflowNotifications={[]} needsYou={[item('plan', 1)]}
      agents={[]} onDecide={noop} onDismissStuck={noop} onDismissWorkflow={noop} />);
    fireEvent.click(screen.getByTitle('Notifications'));
    expect(screen.queryByTestId('needs-you-dismiss')).toBeNull();
  });
});

describe('useNeedsYou — dismiss', () => {
  beforeEach(() => { getNeedsYou.mockReset(); dismissNeedsYou.mockReset(); });
  afterEach(() => vi.useRealTimers());

  it('removes the item at once and asks the server to clear it', async () => {
    const items = KINDS.map(item);
    getNeedsYou.mockResolvedValue(items);
    dismissNeedsYou.mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useNeedsYou(0, 60_000));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.items).toHaveLength(KINDS.length);
    act(() => result.current.dismiss('key-stopped'));
    expect(result.current.items.map((i) => i.key)).not.toContain('key-stopped');
    expect(result.current.items).toHaveLength(KINDS.length - 1);
    expect(dismissNeedsYou).toHaveBeenCalledWith('key-stopped');
  });
});
