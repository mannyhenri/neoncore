import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Agent, MockupSummary } from '../types';

/**
 * REQUESTED (NeonCore 2.0 plan, §5 Blueprint Bay): a mockup per feature, reviewed sandboxed, approved
 * (or skipped) before the build, and QA's built page shown beside it.
 */
const summary = (over: Partial<MockupSummary> = {}): MockupSummary => ({
  id: 'm1', goalId: 'g1', projectId: 'p', agentId: 'a1', status: 'ready', round: 1, feedback: '', pagePath: '/invoices', canvasUrl: '',
  notes: 'Two states', error: '', createdAt: '', completedAt: '', decidedAt: '', hasHtml: true, ...over,
});
let state: { mockup: MockupSummary | null; comparison: unknown } = { mockup: null, comparison: null };
vi.mock('../lib/api', () => {
  const client = {
    getFeatureMockup: vi.fn(async () => state),
    getMockup: vi.fn(async () => ({ mockup: { ...state.mockup, html: '<h1>Invoices</h1>' } })),
    requestMockup: vi.fn(async () => ({ mockup: summary({ status: 'pending' }), queued: false })),
    approveMockup: vi.fn(async () => ({ mockup: summary({ status: 'approved' }) })),
    skipMockup: vi.fn(async () => ({ mockup: summary({ status: 'skipped' }) })),
    compareMockup: vi.fn(),
  };
  return { api: client, apiFor: () => client };
});
import { api } from '../lib/api';
import { BlueprintBay } from '../components/BlueprintBay';

const agents = [{ id: 'a1', name: 'cap', repoName: 'studio', agentType: 'claude', status: 'idle', repoPath: '/r' }] as unknown as Agent[];
beforeEach(() => { vi.clearAllMocks(); state = { mockup: null, comparison: null }; });

describe('Blueprint Bay', () => {
  it('asks a cartridge for a mockup, or builds without one', async () => {
    render(<BlueprintBay goalId="g1" agents={agents} />);
    fireEvent.click(await screen.findByText('📐 Draw a blueprint'));
    await waitFor(() => expect(api.requestMockup).toHaveBeenCalledWith('g1', 'a1'));
    fireEvent.click(screen.getByText('Build without a blueprint'));
    await waitFor(() => expect(api.skipMockup).toHaveBeenCalledWith('g1'));
  });

  it('shows the mockup sandboxed, and approves it or redraws it with notes', async () => {
    state = { mockup: summary(), comparison: null };
    render(<BlueprintBay goalId="g1" agents={agents} />);
    const frame = await screen.findByTitle('Feature blueprint');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('Invoices');
    fireEvent.click(screen.getByText('Ask for changes'));
    fireEvent.change(screen.getByLabelText('What to change in the blueprint'), { target: { value: 'Make Export primary' } });
    fireEvent.click(screen.getByText('Redraw with my notes'));
    await waitFor(() => expect(api.requestMockup).toHaveBeenCalledWith('g1', 'a1', 'Make Export primary'));
    fireEvent.click(await screen.findByText('✓ Approve the blueprint'));
    await waitFor(() => expect(api.approveMockup).toHaveBeenCalledWith('m1'));
  });

  it('puts the built page beside the approved mockup', async () => {
    state = { mockup: summary({ status: 'approved' }), comparison: { id: 'c1', goalId: 'g1', mockupId: 'm1', runId: 'r', pageUrl: 'http://app/invoices', hasMockupShot: true, hasPageShot: true, error: '', createdAt: '', similarity: -1, verdict: '', hasDiffShot: false } };
    render(<BlueprintBay goalId="g1" agents={agents} />);
    expect((await screen.findByAltText('The approved blueprint')).getAttribute('src')).toBe('/api/mockups/comparisons/c1/mockup.png');
    expect(screen.getByAltText('The built page').getAttribute('src')).toBe('/api/mockups/comparisons/c1/page.png');
  });

  // REQUESTED: "have QA compare the result against it" — measured, with a verdict and where they differ.
  it('says how alike the built page is, and shows where they differ', async () => {
    state = { mockup: summary({ status: 'approved' }), comparison: { id: 'c2', goalId: 'g1', mockupId: 'm1', runId: 'r', pageUrl: 'http://app/invoices', hasMockupShot: true, hasPageShot: true, error: '', createdAt: '', similarity: 0.74, verdict: 'partly', hasDiffShot: true } };
    render(<BlueprintBay goalId="g1" agents={agents} />);
    expect(await screen.findByText(/Partly matches · 74% alike/)).toBeTruthy();
    expect(screen.getByAltText('Where they differ').getAttribute('src')).toBe('/api/mockups/comparisons/c2/diff.png');
  });
});
