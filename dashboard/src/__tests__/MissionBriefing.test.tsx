import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Agent, Briefing, Project, ProjectImport } from '../types';

/**
 * REQUESTED (NeonCore 2.0 plan, §4 Mission Briefing):
 *   - the captain interviews you (answer, or let Claude decide) → a vision doc → epics and features
 *   - "You prioritise and set an MVP cut line, then launch it to the roadmap."
 *   - "It works for a brand-new product with no repo yet."
 */
const base: Briefing = {
  id: 'b1', projectId: 'p', agentId: 'a1', idea: 'An app that chases late invoices', status: 'answering', rounds: [], visionDoc: '',
  message: '', writeNow: false, importId: '', mvp: [], error: '', createdAt: '', updatedAt: '',
};
let current: Briefing | null = null;
vi.mock('../lib/api', () => {
  const client = {
    getBriefing: vi.fn(async () => ({ briefing: current })),
    startBriefing: vi.fn(async () => ({ briefing: { ...base, status: 'asking' }, queued: false })),
    answerBriefing: vi.fn(async () => ({ briefing: { ...base, status: 'asking' } })),
    prioritiseBriefing: vi.fn(async (_id: string, order: string[], cut: number) => ({ briefing: { ...base, status: 'planned', importId: 'i1', mvp: order.slice(0, cut) } })),
    planFromBriefing: vi.fn(async () => ({ briefing: { ...base, status: 'planned', importId: 'i1' } })),
    saveBriefingVision: vi.fn(async () => ({ briefing: current })),
    cancelBriefing: vi.fn(async () => ({ briefing: null })),
    retryBriefing: vi.fn(),
  };
  return { api: client, apiFor: () => client };
});
import { api } from '../lib/api';
import { MissionBriefing } from '../components/MissionBriefing';

const project = { id: 'p', name: 'Ledgerly', cartridges: [], primaryRepo: '' } as unknown as Project;
const agents = [{ id: 'a1', name: 'cap', repoName: 'studio', agentType: 'claude', status: 'idle', repoPath: '/r' }] as unknown as Agent[];
const imp = (names: string[]) => ({
  id: 'i1', status: 'ready', parts: ['plan'], document: { name: 'Mission briefing — vision.md' },
  proposal: { plan: { features: names.map((name) => ({ name, epic: 'Get paid' })) } },
}) as unknown as ProjectImport;
const renderIt = (imports: ProjectImport[] = [], renderReview = vi.fn(() => <p>THE REVIEW</p>)) =>
  render(<MissionBriefing project={project} agents={agents} imports={imports} loadImports={() => {}} onChanged={() => {}} renderReview={renderReview} />);

beforeEach(() => { vi.clearAllMocks(); current = null; });

describe('Mission Briefing', () => {
  it('starts from an idea on a project with no repo', async () => {
    renderIt();
    fireEvent.click(await screen.findByText('🎖 Start a briefing'));
    expect(screen.getByText(/No repo needed/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/The idea/), { target: { value: 'An app that chases late invoices' } });
    fireEvent.click(screen.getByText('Brief the captain'));
    await waitFor(() => expect(api.startBriefing).toHaveBeenCalledWith('p', 'a1', 'An app that chases late invoices'));
  });

  it('the interview: answer one question, let Claude decide the other', async () => {
    current = { ...base, rounds: [{ answers: {}, questions: [
      { id: 'who', topic: 'users', text: 'Who is it for?', why: 'onboarding', suggested: 'Solo freelancers' },
      { id: 'kpi', topic: 'metrics', text: 'How will you measure success?', why: '', suggested: 'Days to get paid' },
    ] }] };
    renderIt();
    fireEvent.change(await screen.findByLabelText('Who is it for?'), { target: { value: 'Designers' } });
    expect(screen.getByPlaceholderText('Suggested: Days to get paid')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Let Claude decide \(Days to get paid\)/));
    fireEvent.click(screen.getByText('Send answers'));
    await waitFor(() => expect(api.answerBriefing).toHaveBeenCalledWith('b1', {
      who: { value: 'Designers', delegated: false }, kpi: { value: '', delegated: true },
    }, false));
  });

  it('prioritise: reorder, move the MVP line, then the review launches', async () => {
    current = { ...base, status: 'planned', importId: 'i1' };
    const review = vi.fn(() => <p>THE REVIEW</p>);
    renderIt([imp(['Send invoice', 'Reminders', 'Dashboard'])], review);
    await screen.findByText(/Put the features in the order/);
    fireEvent.click(screen.getByLabelText('Move Reminders up'));
    // Default cut = half (2); move it up to 1.
    fireEvent.click(screen.getByLabelText('Move the MVP line up'));
    fireEvent.click(screen.getByText(/Set the MVP — 1 of 3/));
    await waitFor(() => expect(api.prioritiseBriefing).toHaveBeenCalledWith('b1', ['Reminders', 'Send invoice', 'Dashboard'], 1));
    expect(await screen.findByText('THE REVIEW')).toBeTruthy();
  });
});
