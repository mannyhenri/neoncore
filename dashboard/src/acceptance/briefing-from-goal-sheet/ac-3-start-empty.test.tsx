/**
 * AC-3 — When a briefing is started on a project that serves a goal with no idea typed, the system shall
 * start it with the goal as the idea.
 * (The server side: server/test/briefing-from-goal-sheet-ac-3-no-idea.test.ts)
 *
 * THE CONTRACT pinned here: the project the Mission Briefing panel (dashboard/src/components/MissionBriefing.tsx)
 * is given carries objectiveId: the goal it serves ('' or absent when none). When it serves one, "Brief the
 * captain" is enabled with the idea box empty and sends the empty idea; the server uses the goal.
 *
 *   cd dashboard && npx vitest run src/acceptance/briefing-from-goal-sheet/ac-3-start-empty.test.tsx
 */
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { Agent, Briefing, Project } from '../../types';

const started: Briefing = {
  id: 'b1', projectId: 'p', agentId: 'a1', idea: 'Cut our own delivery score by 30%', status: 'asking', rounds: [], visionDoc: '',
  message: '', writeNow: false, importId: '', mvp: [], error: '', createdAt: '', updatedAt: '',
};
vi.mock('../../lib/api', () => {
  const client = {
    getBriefing: vi.fn(async () => ({ briefing: null })),
    startBriefing: vi.fn(async () => ({ briefing: started, queued: false })),
    answerBriefing: vi.fn(), prioritiseBriefing: vi.fn(), planFromBriefing: vi.fn(), saveBriefingVision: vi.fn(), cancelBriefing: vi.fn(), retryBriefing: vi.fn(),
  };
  return { api: client, apiFor: () => client };
});
import { api } from '../../lib/api';
import { MissionBriefing } from '../../components/MissionBriefing';

const agents = [{ id: 'a1', name: 'cap', repoName: 'studio', agentType: 'claude', status: 'idle', repoPath: '/r' }] as unknown as Agent[];
const panel = (objectiveId: string) => {
  const project = { id: 'p', name: 'Neoncore', cartridges: [], primaryRepo: '', objectiveId } as unknown as Project;
  render(<MissionBriefing project={project} agents={agents} imports={[]} loadImports={() => {}} onChanged={() => {}} renderReview={() => null} />);
};
const startButton = () => screen.getByText('Brief the captain').closest('button') as HTMLButtonElement;

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('AC-3 · on a project that serves a goal, the briefing starts with no idea typed', () => {
  it('serves a goal: the idea box empty, Start is enabled and sends the empty idea', async () => {
    panel('goal-1');
    fireEvent.click(await screen.findByText('🎖 Start a briefing'));
    expect((screen.getByLabelText(/The idea/) as HTMLTextAreaElement).value).toBe('');
    expect(startButton().disabled).toBe(false);
    fireEvent.click(startButton());
    await waitFor(() => expect(api.startBriefing).toHaveBeenCalledWith('p', 'a1', ''));
  });

  it('serves no goal: with the idea box empty, Start stays disabled', async () => {
    panel('');
    fireEvent.click(await screen.findByText('🎖 Start a briefing'));
    expect(startButton().disabled).toBe(true);
    fireEvent.click(startButton());
    expect(api.startBriefing).not.toHaveBeenCalled();
  });
});
