/**
 * Testers → test rounds and trends (lib/tester/briefs.ts on the server).
 * The owner sees each feature's brief (steps, questions, who wrote it), how the testers answered per
 * version, and per issue whether it is a trend (several testers) or one tester — and why.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const saveBrief = vi.fn(() => Promise.resolve({}));
vi.mock('../../lib/testerApi', () => ({ testerApi: { saveBrief: (...a: unknown[]) => (saveBrief as (...x: unknown[]) => unknown)(...a), rewriteBrief: vi.fn(), plan: vi.fn() } }));
vi.mock('../../lib/api', () => ({ api: {} }));
import { TestRounds, Feedback } from '../TestersTab';
import type { TesterView, TesterGroupView, TesterRoundView } from '../../lib/testerApi';
import type { Project } from '../../types';

const round: TesterRoundView = {
  goalId: 'g1', feature: 'Gallery: early search', writing: false,
  brief: { goalId: 'g1', source: 'cartridge', intro: 'Search right away.', steps: ['Open the Gallery', 'Type 00002 at once'], error: '', updatedAt: '',
    questions: [{ id: 'q1', text: 'Did only that picture stay?', kind: 'yes_no', criterionId: 'AC-1' }, { id: 'q2', text: 'How easy?', kind: 'rating', criterionId: '' }] },
  rounds: [
    { deliveryKey: 'preview:b', version: 'bbb2222', current: true, testers: 3, questions: [
      { id: 'q1', text: 'Did only that picture stay?', kind: 'yes_no', yes: 2, no: 1, unsure: 0, average: null, said: [{ tester: 'Ben', value: 'no', note: 'all three stayed' }] },
      { id: 'q2', text: 'How easy?', kind: 'rating', yes: 0, no: 0, unsure: 0, average: 4.3, said: [] }] },
    { deliveryKey: 'preview:a', version: 'aaa1111', current: false, testers: 2, questions: [
      { id: 'q1', text: 'Did only that picture stay?', kind: 'yes_no', yes: 0, no: 2, unsure: 0, average: null, said: [] },
      { id: 'q2', text: 'How easy?', kind: 'rating', yes: 0, no: 0, unsure: 0, average: null, said: [] }] },
  ],
};
const view = (o: Partial<TesterView>) => ({ enabled: true, items: [], groups: [], testers: [], ...o }) as unknown as TesterView;
const group = (over: Partial<TesterGroupView>): TesterGroupView => ({
  id: 'gr', title: 'Tags are hard to find', kind: 'bug', sourceFeature: 'g1', goalId: '', pilotId: '', status: 'open', note: '',
  createdAt: '', statusNow: 'received', statusWords: 'Received', count: 1, pilotPhase: '', ...over,
});

describe('Test rounds', () => {
  it('shows the brief and, per version, how the testers answered', () => {
    render(<TestRounds view={view({ rounds: [round] })} busy={false} act={vi.fn()} />);
    expect(screen.getByText('Gallery: early search')).toBeTruthy();
    expect(screen.getByText('written by the cartridge')).toBeTruthy();
    expect(screen.getByText('Type 00002 at once')).toBeTruthy();
    const versions = screen.getAllByTestId('round-answers');
    expect(versions[0].textContent).toMatch(/Version bbb2222 \(testing now\) — 3 testers answered/);
    expect(versions[0].textContent).toMatch(/2 yes · 1 no · 0 not sure/);
    expect(versions[0].textContent).toMatch(/Ben: no — all three stayed/);
    expect(versions[0].textContent).toMatch(/average 4\.3 \/ 5/);
    expect(versions[1].textContent).toMatch(/Version aaa1111 — 2 testers answered.*0 yes · 2 no/);
  });

  it('the owner edits the brief: steps a line each, questions with their kind', async () => {
    const act = vi.fn((fn: () => Promise<unknown>) => fn().then(() => undefined));
    render(<TestRounds view={view({ rounds: [round] })} busy={false} act={act} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Steps, one per line'), { target: { value: 'Open it\nSearch fast' } });
    fireEvent.change(screen.getByLabelText('Questions, one per line'), { target: { value: 'yes/no: Did it filter?\nrating: How easy?\ntext: Anything odd?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(saveBrief).toHaveBeenCalledWith('g1', { intro: 'Search right away.', steps: ['Open it', 'Search fast'],
      questions: [{ text: 'Did it filter?', kind: 'yes_no' }, { text: 'How easy?', kind: 'rating' }, { text: 'Anything odd?', kind: 'text' }] });
  });

  it('nothing delivered yet: no panel', () => {
    const { container } = render(<TestRounds view={view({})} busy={false} act={vi.fn()} />);
    expect(container.textContent).toBe('');
  });
});

describe('Trends on each issue', () => {
  const project = { id: 'proj' } as Project;
  it('several testers: a trend', () => {
    render(<Feedback view={view({ groups: [group({ count: 3, reach: { testers: 3, spread: 'several', othersFine: 0, answered: 0 }, cause: 'defect' })] })} busy={false} act={vi.fn()} project={project} />);
    expect(screen.getByTestId('reach').textContent).toBe('Trend: 3 testers hit this. Looks like a defect.');
  });
  it('one tester, likely usage: why, others did it fine, and "Plan a fix anyway"', () => {
    render(<Feedback view={view({ groups: [group({ cause: 'usage', causeReason: 'the Add tag button is under the menu', reach: { testers: 1, spread: 'single', othersFine: 3, answered: 3 } })] })} busy={false} act={vi.fn()} project={project} />);
    const t = screen.getByTestId('reach').textContent!;
    expect(t).toMatch(/One tester so far\. 3 of 3 other testers did the same thing without trouble\./);
    expect(t).toMatch(/Likely how it was used.*the Add tag button is under the menu/);
    expect(t).toMatch(/If another tester hits it, it is planned by itself/);
    expect(screen.getByRole('button', { name: 'Plan a fix anyway' })).toBeTruthy();
  });
  it('one tester, a defect: planned as usual — no "Plan a fix anyway"', () => {
    render(<Feedback view={view({ groups: [group({ pilotId: 'p', cause: 'defect', reach: { testers: 1, spread: 'single', othersFine: 0, answered: 0 } })] })} busy={false} act={vi.fn()} project={project} />);
    expect(screen.getByTestId('reach').textContent).toBe('One tester so far. Looks like a defect.');
    expect(screen.queryByRole('button', { name: 'Plan a fix anyway' })).toBeNull();
  });
});
