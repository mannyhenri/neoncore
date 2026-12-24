/**
 * One cartridge, several live sessions (two Claude Code terminals in one repo): the card lists
 * them and the send box says which one the prompt is for. A cartridge with one session shows
 * nothing new and sends exactly as before.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import type { Agent, CartridgeSession } from '../../types';

const setPrimarySession = vi.fn().mockResolvedValue([]);
vi.mock('../../lib/api', () => ({
  api: {
    getAgentTokenUsage: vi.fn().mockResolvedValue({ total: 0, costUsd: 0 }),
    openRepo: vi.fn().mockResolvedValue({}),
    recoverAgentSession: vi.fn().mockResolvedValue({}),
    dismissAgentRecovery: vi.fn().mockResolvedValue({}),
    getConfers: vi.fn().mockResolvedValue([]),
    getWorkflows: vi.fn().mockResolvedValue([]),
    setPrimarySession: (...a: unknown[]) => setPrimarySession(...a),
  },
}));

import { CartridgeGrid } from '../CartridgeGrid';
import { liveSessionChoice } from '../SessionPicker';

const session = (id: string, over: Partial<CartridgeSession> = {}): CartridgeSession => ({
  id, agentId: 'agent-a', engine: 'claude', engineSessionId: `${id}-engine`, shortId: id.slice(0, 8),
  label: `work of ${id}`, labelSource: 'prompt', startedAt: new Date(Date.now() - 3600_000).toISOString(),
  lastSeen: new Date().toISOString(), primary: false, conferId: '', channel: 'relay', ...over,
});

const base = {
  id: 'agent-a', name: 'neoncore', machine: 'm.local', repoPath: '/code/neoncore', repoName: 'neoncore', branch: 'main',
  currentTask: '', status: 'idle', trustMode: false, memoryEnabled: true, plansIncluded: false, mode: 'manual',
  agentType: 'claude', lastSeen: new Date().toISOString(), sessionId: 'sess-123', lastMessage: '', pendingQuestion: '',
  recoveryStatus: '', interruptedAt: '', activeObjective: '', dismissedAt: '',
} as unknown as Agent;

const noop = () => {};
function grid(agent: Agent, onSendCommand: (...a: unknown[]) => unknown) {
  return render(
    <CartridgeGrid agents={[agent]} activitiesByAgent={{}} pendingPermissions={[]} stuckAlerts={[]}
      onDecidePermission={noop} onSetMode={noop} onSendCommand={onSendCommand as never}
      onDelete={noop} onDismiss={noop} onRestore={noop} onDismissStuck={noop} />,
  );
}
function send(container: HTMLElement, text: string) {
  const ta = container.querySelector('textarea') as HTMLTextAreaElement;
  fireEvent.change(ta, { target: { value: text } });
  fireEvent.keyDown(ta, { key: 'Enter' });
}
const delivered = () => vi.fn().mockResolvedValue({ delivered: true, transport: 'primary-socket' });

describe('CartridgeCard — the sessions of one cartridge', () => {
  const two = { ...base, sessions: [session('aaaa1111', { primary: true, label: 'roadmap deck' }), session('bbbb2222', { label: 'confer with Codex', labelSource: 'confer' })] } as Agent;

  it('lists every live session with what it is working on', () => {
    const { container } = grid(two, delivered());
    const rows = [...container.querySelectorAll('[data-session]')];
    expect(rows.map((r) => r.getAttribute('data-session'))).toEqual(['aaaa1111', 'bbbb2222']);
    expect(rows[0].textContent).toContain('roadmap deck');
    expect(rows[0].textContent).toContain('default');
    expect(rows[1].textContent).toContain('Confer: confer with Codex');
    // Nothing picked: the default session is the selected one.
    expect(rows[0].getAttribute('aria-pressed')).toBe('true');
    expect(rows[1].getAttribute('aria-pressed')).toBe('false');
  });

  it('sends to the default session without naming one', async () => {
    const sendFn = delivered();
    const { container } = grid(two, sendFn);
    send(container, 'status?');
    await waitFor(() => expect(sendFn).toHaveBeenCalled());
    expect(sendFn.mock.calls[0]).toEqual(['agent-a', 'status?', true, undefined]);
  });

  it('sends to the session that was picked', async () => {
    const sendFn = delivered();
    const { container } = grid(two, sendFn);
    fireEvent.click(container.querySelector('[data-session="bbbb2222"]')!);
    expect(container.querySelector('[data-session="bbbb2222"]')!.getAttribute('aria-pressed')).toBe('true');
    send(container, 'status?');
    await waitFor(() => expect(sendFn).toHaveBeenCalled());
    expect(sendFn.mock.calls[0]).toEqual(['agent-a', 'status?', true, undefined, 'bbbb2222']);
  });

  it('offers to make the picked session the default', () => {
    const { container, getByText } = grid(two, delivered());
    fireEvent.click(container.querySelector('[data-session="bbbb2222"]')!);
    fireEvent.click(getByText('Make bbbb2222 the default session'));
    expect(setPrimarySession).toHaveBeenCalledWith('agent-a', 'bbbb2222');
  });

  it('shows nothing for a cartridge with one session, and sends as before', async () => {
    const sendFn = delivered();
    const one = { ...base, sessions: [session('aaaa1111', { primary: true })] } as Agent;
    const { container } = grid(one, sendFn);
    expect(container.querySelector('[data-session-picker]')).toBeNull();
    send(container, 'status?');
    await waitFor(() => expect(sendFn).toHaveBeenCalled());
    expect(sendFn.mock.calls[0]).toEqual(['agent-a', 'status?', true, undefined]);
  });

  it('shows nothing when the server sends no session list at all (an older server)', () => {
    const { container } = grid(base, delivered());
    expect(container.querySelector('[data-session-picker]')).toBeNull();
  });

  it('drops a pick whose session has ended', () => {
    expect(liveSessionChoice(two, 'bbbb2222')).toBe('bbbb2222');
    expect(liveSessionChoice(two, 'gone')).toBeUndefined();
    expect(liveSessionChoice({ sessions: [session('aaaa1111')] }, 'aaaa1111')).toBeUndefined();
  });
});
