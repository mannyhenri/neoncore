/**
 * Testers → Feedback, after a fix: "Fixed — please check". The owner sees, per group, how many
 * testers said it works, how many say it is still broken and how many have not checked; a group
 * waiting for checks (or for the next build) is not offered Won't fix; one still broken past the
 * fix limit tells the owner it is their call.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../lib/testerApi', () => ({ testerApi: {} }));
vi.mock('../../lib/api', () => ({ api: {} }));
import { Feedback } from '../TestersTab';
import type { TesterView, TesterGroupView } from '../../lib/testerApi';
import type { Project } from '../../types';

const group = (over: Partial<TesterGroupView>): TesterGroupView => ({
  id: 'g1', title: 'Checkout total is wrong', kind: 'bug', sourceFeature: '', goalId: 'goal1', pilotId: 'p1', status: 'open', note: '',
  createdAt: '', statusNow: 'to_check', statusWords: 'Fixed — please check', count: 3, pilotPhase: 'completed', ...over,
});
const view = (groups: TesterGroupView[]) => ({ enabled: true, items: [], groups, testers: [] }) as unknown as TesterView;
const project = { id: 'proj' } as Project;

describe('Feedback after a fix', () => {
  it('a group waiting for checks shows who confirmed, and offers no Won\'t fix', () => {
    render(<Feedback view={view([group({ checks: { confirmed: 2, stillBroken: 0, waiting: 1 } })])} busy={false} act={vi.fn()} project={project} />);
    expect(screen.getByText('Fixed — please check')).toBeTruthy();
    expect(screen.getByTestId('checks').textContent).toBe('Testers checking the fix: 2 say it works · 0 still broken · 1 not checked yet');
    expect(screen.queryByRole('button', { name: "Won't fix" })).toBeNull();
  });

  it('still broken past the fix limit: the owner is told it is their call', () => {
    render(<Feedback view={view([group({ checks: { confirmed: 0, stillBroken: 1, waiting: 0 } })])} busy={false} act={vi.fn()} project={project} />);
    expect(screen.getByTestId('checks').textContent).toMatch(/1 still broken.*open the feature and decide/);
  });

  it('coming in the next build: settled, no Won\'t fix, no check line', () => {
    render(<Feedback view={view([group({ statusNow: 'shipping', statusWords: 'Fixed — coming in the next build' })])} busy={false} act={vi.fn()} project={project} />);
    expect(screen.getByText('Fixed — coming in the next build')).toBeTruthy();
    expect(screen.queryByTestId('checks')).toBeNull();
    expect(screen.queryByRole('button', { name: "Won't fix" })).toBeNull();
  });
});
