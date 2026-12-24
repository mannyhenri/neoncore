/**
 * Testers → epics, as the owner sees them (2.2.3).
 *
 * REQUESTED: "I didn't see the sign off on features, which button is it?" — the button is on the
 * tester's page, and the owner had no view of it at all. And: testers get an epic whole, so the owner
 * must see which epics are being held back, and why.
 *
 * SCOPE — 3 things × their states:
 *   O1 a feature's round says who signed it off — 4 states: nobody answered / answered, not signed / signed with a report open / done
 *   O2 an epic's features are one group with one line: has ONE tester signed off all of them — 3 states: one tester all / split / nobody
 *   O3 an epic the testers do not have yet — 4 states: building / waiting / ready / failed; only ready and failed can be sent
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

const sendEpic = vi.fn(() => Promise.resolve({}));
vi.mock('../../lib/testerApi', () => ({ testerApi: { saveBrief: vi.fn(), rewriteBrief: vi.fn(), sendEpic: (...a: unknown[]) => (sendEpic as (...x: unknown[]) => unknown)(...a) } }));
vi.mock('../../lib/api', () => ({ api: {} }));
import { TestRounds, EpicHolds } from '../TestersTab';
import type { TesterView, TesterRoundView, RoundSignoff, EpicHoldView, EpicTestView } from '../../lib/testerApi';

const so = (o: Partial<RoundSignoff>): RoundSignoff => ({ deliveryKey: 'preview:p', version: 'abc1234', signed: [], waiting: [], testers: 2, openIssues: 0, done: false, ...o });
const round = (goalId: string, feature: string, signoff: RoundSignoff | null, epic = ''): TesterRoundView => ({
  goalId, feature, writing: false, signoff, epicId: epic, epicName: epic ? `Epic ${epic}` : '',
  brief: { goalId, source: 'cartridge', intro: '', steps: ['Open it'], error: '', updatedAt: '', questions: [] }, rounds: [],
});
const view = (o: Partial<TesterView>) => ({ enabled: true, items: [], groups: [], testers: [], ...o }) as unknown as TesterView;
const line = (feature: string) => within(screen.getByText(feature).closest('[data-testid="round"]') as HTMLElement).queryByTestId('round-signoff');

describe('O1 · sign-off, per feature', () => {
  it('says who signed, who has not, and what holds it — in each of the 4 states', () => {
    render(<TestRounds busy={false} act={vi.fn()} view={view({ rounds: [
      round('a', 'Nobody yet', so({})),
      round('b', 'Answered only', so({ waiting: ['Ben', 'Cy'] })),
      round('c', 'Signed, report open', so({ signed: ['Ana'], openIssues: 2 })),
      round('d', 'Done', so({ signed: ['Ana', 'Ben'], done: true })),
      round('e', 'Not delivered', null),
    ] })} />);
    expect(line('Nobody yet')!.textContent).toMatch(/Sign-off: nobody yet\. A tester signs a feature off on their own page, after sending their answers/);
    expect(line('Answered only')!.textContent).toMatch(/Sign-off: nobody yet · answered, not signed: Ben, Cy/);
    expect(line('Signed, report open')!.textContent).toMatch(/Signed off by Ana · 2 reports still open/);
    expect(line('Done')!.textContent).toMatch(/Signed off by Ana, Ben/);
    expect(line('Done')!.getAttribute('data-done')).toBe('true');
    expect(['Nobody yet', 'Answered only', 'Signed, report open'].map((f) => line(f)!.getAttribute('data-done'))).toEqual(['false', 'false', 'false']);
    expect(line('Not delivered')).toBeNull();
  });
});

describe('O2 · an epic is one group: has one tester signed off all of it?', () => {
  const tests: EpicTestView[] = [
    { id: 'A', name: 'Epic A', features: 2, signed: 2, tester: 'Ana', tested: true },
    { id: 'B', name: 'Epic B', features: 2, signed: 1, tester: '', tested: false },
    { id: 'C', name: 'Epic C', features: 1, signed: 0, tester: '', tested: false },
  ];
  it('groups the features of each epic, in order, with the rollup; features in no epic follow', () => {
    render(<TestRounds busy={false} act={vi.fn()} view={view({ epicTests: tests, rounds: [
      round('x', 'Loose', so({})), round('a1', 'A one', so({ signed: ['Ana'], done: true }), 'A'), round('b1', 'B one', so({ signed: ['Ana'] }), 'B'),
      round('a2', 'A two', so({ signed: ['Ana'], done: true }), 'A'), round('b2', 'B two', so({ signed: ['Ben'] }), 'B'), round('c1', 'C one', so({}), 'C'),
    ] })} />);
    const groups = screen.getAllByTestId('epic-rounds');
    expect(groups.map((g) => [g.getAttribute('data-epic'), within(g).getAllByTestId('round').length])).toEqual([['A', 2], ['B', 2], ['C', 1]]);
    const roll = (i: number) => within(groups[i]).getByTestId('epic-tested');
    expect(roll(0).textContent).toMatch(/Ana signed off all 2 features/);
    expect(roll(0).getAttribute('data-tested')).toBe('true');
    expect(roll(1).textContent).toMatch(/No one tester has signed off every feature yet: the most is 1 of 2/);
    expect(roll(2).textContent).toMatch(/No one tester has signed off every feature yet: the most is 0 of 1/);
    expect([roll(1), roll(2)].map((r) => r.getAttribute('data-tested'))).toEqual(['false', 'false']);
    // The one in no epic is not inside a group.
    expect(screen.getByText('Loose').closest('[data-testid="epic-rounds"]')).toBeNull();
    expect(screen.getAllByTestId('round').length).toBe(6);
  });
});

// REQUESTED (2.2.4): "if we have a long list of features to test on the testers section it's still not user friendly
// for me to manage, let's make it better organize there too" and "where is the signoff feature in testers section?"
// SCOPE — 5 things:
//   O4a a state pill per feature, 6 states: writing / not delivered / signed off / reports open / answered, not signed / waiting
//   O4b a feature is one line until opened: its steps, the editor and the answers are behind "Details"
//   O4c one line on top counts the whole list
//   O4d an epic is a fold with "x of n signed off": open while something is left, shut when one tester signed all
//   O4e signed-off features fold away under "Signed off (k)", in an epic and outside one
describe('O4 · a long list stays manageable', () => {
  const writing = { ...round('w', 'Being written', so({})), writing: true };
  const all = [
    writing, round('n', 'Not delivered', null), round('d', 'Done', so({ signed: ['Ana'], done: true })),
    round('r', 'Reports open', so({ signed: ['Ana'], openIssues: 2 })), round('a', 'Answered only', so({ waiting: ['Ben'] })), round('q', 'Quiet', so({})),
  ];
  const state = (feature: string) => {
    const el = within(screen.getByText(feature).closest('[data-testid="round"]') as HTMLElement).getByTestId('round-state');
    return [el.getAttribute('data-state'), el.textContent];
  };
  it('O4a: every feature carries its state, in each of the 6 states', () => {
    render(<TestRounds busy={false} act={vi.fn()} view={view({ rounds: all })} />);
    expect(all.map((r) => state(r.feature))).toEqual([
      ['writing', 'Writing the steps'], ['undelivered', 'Not with testers yet'], ['signed', 'Signed off'],
      ['reports', '2 reports open'], ['answered', 'Answered, not signed'], ['waiting', 'Waiting for testers'],
    ]);
  });
  it('O4b: a feature is one line until it is opened', () => {
    render(<TestRounds busy={false} act={vi.fn()} view={view({ rounds: [round('q', 'Quiet', so({}))] })} />);
    const row = screen.getByTestId('round');
    expect(within(row).queryByText('Open it')).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Edit' })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Details' }));
    expect(within(row).getByText('Open it')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Hide' }));
    expect(within(row).queryByText('Open it')).toBeNull();
  });
  it('O4c: the top line counts the list', () => {
    render(<TestRounds busy={false} act={vi.fn()} view={view({ rounds: all })} />);
    expect(screen.getByTestId('rounds-summary').textContent).toBe('6 features · 1 signed off · 1 with reports open · 1 answered, not signed · 3 waiting');
  });
  it('O4d + O4e: an epic folds with its count; what is signed off folds away inside it and outside it', () => {
    const tests: EpicTestView[] = [{ id: 'A', name: 'Epic A', features: 2, signed: 2, tester: 'Ana', tested: true }, { id: 'B', name: 'Epic B', features: 3, signed: 1, tester: '', tested: false }];
    render(<TestRounds busy={false} act={vi.fn()} view={view({ epicTests: tests, rounds: [
      round('a1', 'A one', so({ signed: ['Ana'], done: true }), 'A'), round('a2', 'A two', so({ signed: ['Ana'], done: true }), 'A'),
      round('b1', 'B one', so({ signed: ['Ana'], done: true }), 'B'), round('b2', 'B two', so({}), 'B'), round('b3', 'B three', so({ waiting: ['Ben'] }), 'B'),
      round('l1', 'Loose done', so({ signed: ['Ana'], done: true })), round('l2', 'Loose open', so({})),
    ] })} />);
    const [a, b] = screen.getAllByTestId('epic-rounds');
    expect([a, b].map((g) => [g.tagName, g.hasAttribute('open'), within(g).getByTestId('epic-signed').textContent])).toEqual([
      ['DETAILS', false, '2 of 2 signed off'], ['DETAILS', true, '1 of 3 signed off'],
    ]);
    const folded = (feature: string) => screen.getByText(feature).closest('[data-testid="rounds-signed"]');
    expect(['A one', 'A two', 'B one', 'Loose done'].map((f) => !!folded(f))).toEqual([true, true, true, true]);
    expect(['B two', 'B three', 'Loose open'].map((f) => !!folded(f))).toEqual([false, false, false]);
    expect(within(b).getByTestId('rounds-signed').querySelector('summary')!.textContent).toBe('Signed off (1)');
    expect(within(b).getByTestId('rounds-signed').hasAttribute('open')).toBe(false);
    // What still needs a tester comes first inside an epic: answered-not-signed before the quiet one.
    expect(within(b).getAllByTestId('round').slice(0, 2).map((r) => within(r).getByTestId('round-state').getAttribute('data-state'))).toEqual(['answered', 'waiting']);
  });
});

describe('O3 · epics the testers do not have yet', () => {
  const hold = (id: string, status: EpicHoldView['status'], ready: number, reason: string): EpicHoldView =>
    ({ id, name: `Epic ${id}`, outcome: '', ready, total: 3, status, reason, features: [{ id: `${id}1`, name: `${id} first`, ready: ready > 0 }, { id: `${id}2`, name: `${id} second`, ready: ready > 1 }, { id: `${id}3`, name: `${id} third`, ready: ready > 2 }] });
  const holds = [hold('B', 'building', 1, '2 features are still being built'), hold('W', 'waiting', 3, 'QA has not passed'), hold('R', 'ready', 3, 'Ready to send'), hold('F', 'failed', 3, 'The build failed: no recipe')];
  it('names each, how far it is and why it waits; only a ready or failed one can be sent', async () => {
    const act = vi.fn((fn: () => Promise<unknown>) => fn().then(() => undefined));
    render(<EpicHolds view={view({ epicHolds: holds })} busy={false} act={act} />);
    const rows = screen.getAllByTestId('epic-hold');
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['building', 'waiting', 'ready', 'failed']);
    expect(rows.map((r) => within(r).getByTestId('epic-hold-count').textContent)).toEqual(['1 of 3 features ready', '3 of 3 features ready', '3 of 3 features ready', '3 of 3 features ready']);
    expect(rows[0].textContent).toMatch(/2 features are still being built/);
    expect(rows[1].textContent).toMatch(/QA has not passed/);
    expect(rows[3].textContent).toMatch(/The build failed: no recipe/);
    expect(within(rows[0]).getAllByTestId('hold-feature').map((f) => [f.textContent, f.getAttribute('data-ready')])).toEqual([['B first', 'true'], ['B second', 'false'], ['B third', 'false']]);
    expect(rows.map((r) => within(r).queryByRole('button')?.textContent ?? null)).toEqual([null, null, 'Send it to the testers', 'Try again']);
    fireEvent.click(within(rows[2]).getByRole('button'));
    fireEvent.click(within(rows[3]).getByRole('button'));
    expect(sendEpic.mock.calls).toEqual([['R'], ['F']]);
  });
  it('shows nothing when no epic is held', () => {
    const { container } = render(<EpicHolds view={view({ epicHolds: [] })} busy={false} act={vi.fn()} />);
    expect(container.textContent).toBe('');
  });
});
