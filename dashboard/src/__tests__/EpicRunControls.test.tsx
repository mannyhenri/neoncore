import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RoadmapEpic } from '../types';

/** REQUESTED (NeonCore 2.0 plan, §4): "Break this epic into features" and "Start epic". */
vi.mock('../lib/api', () => {
  const client = {
    getAgents: vi.fn(async () => [{ id: 'a1', name: 'cap', repoName: 'studio', agentType: 'claude', status: 'idle', repoPath: '/r' }]),
    breakDownEpic: vi.fn(async () => ({ importId: 'i1', queued: false })),
    startEpic: vi.fn(async () => ({})),
    stopEpic: vi.fn(async () => ({})),
  };
  return { api: client, apiFor: () => client };
});
import { api } from '../lib/api';
import { EpicRunControls } from '../components/EpicRunControls';

const epic = (over: Partial<RoadmapEpic> = {}) => ({ id: 'e1', name: 'Get paid', progress: { done: 0, total: 2 }, run: { running: false, note: '' }, ...over }) as unknown as RoadmapEpic;

describe('epic run controls', () => {
  it('breaks the epic into features and starts it with the picked cartridge', async () => {
    const changed = vi.fn();
    render(<EpicRunControls projectRepos={["/r"]} epic={epic()} onChanged={changed} />);
    const breakdown = screen.getByText('✦ Break into features') as HTMLButtonElement;
    await waitFor(() => expect(breakdown.disabled).toBe(false));
    fireEvent.click(breakdown);
    await waitFor(() => expect(api.breakDownEpic).toHaveBeenCalledWith('e1', 'a1'));
    expect(await screen.findByText(/Review the plan/)).toBeTruthy();
    fireEvent.click(screen.getByText('▶ Start epic'));
    await waitFor(() => expect(api.startEpic).toHaveBeenCalledWith('e1', 'a1'));
    expect(changed).toHaveBeenCalled();
  });

  it('a running epic shows its note and can be stopped', async () => {
    render(<EpicRunControls projectRepos={["/r"]} epic={epic({ run: { running: true, note: 'Building Send invoice (1 of 2)' } })} />);
    expect(screen.getByText('Building Send invoice (1 of 2)')).toBeTruthy();
    fireEvent.click(screen.getByText('■ Stop epic'));
    await waitFor(() => expect(api.stopEpic).toHaveBeenCalledWith('e1'));
  });
});

describe('epic run controls · only the project\'s own cartridges', () => {
  it("a cartridge of another repo is not offered: gridlight-manager's agent cannot run Neoncore's epic", async () => {
    render(<EpicRunControls projectRepos={['/code/neoncore']} epic={epic()} />);
    expect(await screen.findByText('No cartridge of this project online')).toBeTruthy();
    expect((screen.getByText('▶ Start epic').closest('button') as HTMLButtonElement).disabled).toBe(true);
  });
});
