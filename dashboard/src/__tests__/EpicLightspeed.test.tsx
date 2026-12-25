import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RoadmapEpic } from '../types';

/** REQUESTED: run an epic at Lightspeed — a second way to start it, beside "Start epic" (server: lib/epic-lightspeed.ts). */
vi.mock('../lib/api', () => {
  const client = {
    getAgents: vi.fn(async () => [{ id: 'a1', name: 'cap', repoName: 'studio', agentType: 'claude', status: 'idle', repoPath: '/r' }]),
    breakDownEpic: vi.fn(async () => ({ importId: 'i1', queued: false })),
    startEpic: vi.fn(async () => ({})),
    startEpicLightspeed: vi.fn(async () => ({})),
    stopEpic: vi.fn(async () => ({})),
  };
  return { api: client, apiFor: () => client };
});
import { api } from '../lib/api';
import { EpicRunControls } from '../components/EpicRunControls';

const epic = (over: Partial<RoadmapEpic> = {}) => ({ id: 'e1', name: 'Get paid', progress: { done: 0, total: 2 }, run: { running: false, note: '' }, ...over }) as unknown as RoadmapEpic;

describe('epic Lightspeed', () => {
  it('starts the epic at Lightspeed with the picked cartridge, beside Start epic', async () => {
    const changed = vi.fn();
    const { container } = render(<EpicRunControls projectRepos={["/r"]} epic={epic()} onChanged={changed} />);
    const start = container.querySelector('[data-epic-run-start]') as HTMLButtonElement;
    const fast = container.querySelector('[data-epic-lightspeed-start]') as HTMLButtonElement;
    expect(fast).toBeTruthy();
    expect(fast.textContent).toContain('Lightspeed');
    expect(start.nextElementSibling).toBe(fast);
    // Night Glass: the same button as its neighbours.
    for (const cls of ['h-9', 'px-3', 'rounded-[9px]', 'border', 'text-[12px]', 'font-semibold']) expect(fast.classList.contains(cls)).toBe(true);
    await waitFor(() => expect(fast.disabled).toBe(false));
    fireEvent.click(fast);
    await waitFor(() => expect(api.startEpicLightspeed).toHaveBeenCalledWith('e1', 'a1'));
    expect(api.startEpic).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalled();
  });

  it('cannot start an epic with nothing left, and is not offered while the epic runs', async () => {
    const done = render(<EpicRunControls projectRepos={["/r"]} epic={epic({ progress: { done: 2, total: 2 } })} />);
    const fast = done.container.querySelector('[data-epic-lightspeed-start]') as HTMLButtonElement;
    await waitFor(() => expect((done.container.querySelector('[data-epic-breakdown]') as HTMLButtonElement).disabled).toBe(false));
    expect(fast.disabled).toBe(true);
    done.unmount();

    const { container } = render(<EpicRunControls projectRepos={["/r"]} epic={epic({ run: { running: true, note: 'Lightspeed · Needs you — Send invoice: the scope is unclear' } })} />);
    expect(container.querySelector('[data-epic-lightspeed-start]')).toBeNull();
    expect(screen.getByText('Lightspeed · Needs you — Send invoice: the scope is unclear')).toBeTruthy();
    fireEvent.click(screen.getByText('■ Stop epic'));
    await waitFor(() => expect(api.stopEpic).toHaveBeenCalledWith('e1'));
  });
});

describe('epic Lightspeed · progress while it runs', () => {
  it("each feature shows where its pipeline is, and what waits on the person", async () => {
    const running = epic({
      run: { running: true, note: 'Lightspeed · Running: Tokens becomes Reporting' },
      runProgress: [
        { id: 'f1', name: 'Tokens becomes Reporting', phase: 'running', stage: 'Build to green (running)', attention: '' },
        { id: 'f2', name: 'Delivery on the Reporting page', phase: 'clarifying', stage: '', attention: '' },
        { id: 'f3', name: 'Quality on the Reporting page', phase: 'not started', stage: '', attention: '' },
      ],
    } as never);
    const { container } = render(<EpicRunControls projectRepos={['/r']} epic={running} />);
    const rows = [...container.querySelectorAll('[data-epic-run-feature]')].map((r) => (r.textContent ?? '').replace(/\s+/g, ' ').trim());
    expect(rows).toEqual([
      'Tokens becomes Reporting· building — Build to green (running)',
      'Delivery on the Reporting page· waiting for your answers',
      'Quality on the Reporting page· not started',
    ]);
  });
});
