import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const resizePilot = vi.fn();
vi.mock('../lib/api', () => ({ api: { resizePilot: (...a: unknown[]) => resizePilot(...a) } }));
import type { GoalPilot } from '../types';
import { TierLine } from '../components/GoalPilotPanel';

/** REQUESTED: tiers change the process, and "a failed check moves the feature up a tier" — the person sees both. */
const pilot = (over: Partial<GoalPilot>) => ({ id: 'p', process: { size: 'small', tier: 'small', summary: 'Scope → tests → one build step. About 4-5 agent runs.' }, tierLog: [], ...over }) as unknown as GoalPilot;

describe('the tier line', () => {
  it('says which process the feature runs', () => {
    render(<TierLine pilot={pilot({})} />);
    expect(screen.getByText('Small run')).toBeTruthy();
    expect(screen.getByText(/one build step/)).toBeTruthy();
    expect(screen.queryByText(/moved up/)).toBeNull();
  });
  // REQUESTED (2026-12-16): a two-stage fast-lane feature was shown as "LARGE RUN … CEO and engineering plan reviews".
  it('on the fast lane, whatever the size: it says fast lane, never a size\'s run', () => {
    for (const size of ['small', 'medium', 'large']) {
      const { unmount } = render(<TierLine pilot={pilot({ lane: 'fast', process: { size, tier: size, summary: 'Fast lane: criteria → locked tests → build until they pass.' } } as Partial<GoalPilot>)} />);
      expect(screen.getByText('Fast lane'), size).toBeTruthy();
      expect(screen.queryByText(/ run$/), size).toBeNull();
      unmount();
    }
    // Moved up after a failed check: the bigger process does run now, and is named.
    render(<TierLine pilot={pilot({ lane: 'fast', process: { size: 'small', tier: 'medium', summary: 'Plan and build.' } } as Partial<GoalPilot>)} />);
    expect(screen.getByText('Medium run')).toBeTruthy();
  });
  it('shows every move up, and why', () => {
    render(<TierLine pilot={pilot({
      process: { size: 'small', tier: 'large', summary: 'The planner designs the pipeline.' },
      tierLog: [
        { from: 'small', to: 'medium', reason: 'After "Build it" the locked acceptance tests still fail for AC-1.', at: '1' },
        { from: 'medium', to: 'large', reason: 'The independent review judged AC-2 not met.', at: '2' },
      ],
    })} />);
    expect(screen.getByText('Large run')).toBeTruthy();
    expect(screen.getByText(/Sized small — moved up after a failed check/)).toBeTruthy();
    expect(screen.getByText(/Small → medium: After "Build it"/)).toBeTruthy();
    expect(screen.getByText(/Medium → large: The independent review judged AC-2 not met/)).toBeTruthy();
  });

  // REQUESTED: the size can be changed — any size before the build, only up once it is under way.
  const select = () => screen.getByRole('combobox', { name: 'Change the size' }) as HTMLSelectElement;
  const enabled = () => [...select().options].filter((o) => !o.disabled).map((o) => o.value);
  it('before the build: every size can be picked, and picking one asks the server', async () => {
    resizePilot.mockResolvedValue({});
    const onChanged = vi.fn();
    render(<TierLine pilot={pilot({ phase: 'proposed' } as Partial<GoalPilot>)} onChanged={onChanged} />);
    expect(enabled()).toEqual(['small', 'medium', 'large']);
    await act(async () => { fireEvent.change(select(), { target: { value: 'large' } }); });
    expect(resizePilot).toHaveBeenCalledWith('p', 'large');
    expect(onChanged).toHaveBeenCalled();
  });
  it('the build under way: only up', () => {
    render(<TierLine pilot={pilot({ phase: 'running', process: { size: 'small', tier: 'medium', summary: 's' } } as Partial<GoalPilot>)} onChanged={vi.fn()} />);
    expect(enabled()).toEqual(['medium', 'large']);
  });
  it('finished: no control', () => {
    render(<TierLine pilot={pilot({ phase: 'completed' } as Partial<GoalPilot>)} onChanged={vi.fn()} />);
    expect(screen.queryByRole('combobox', { name: 'Change the size' })).toBeNull();
  });
  it('a refusal is shown', async () => {
    resizePilot.mockRejectedValue(new Error('this feature has 4 acceptance criteria; a small feature takes at most 3'));
    render(<TierLine pilot={pilot({ phase: 'proposed', process: { size: 'medium', tier: 'medium', summary: 's' } } as Partial<GoalPilot>)} onChanged={vi.fn()} />);
    await act(async () => { fireEvent.change(select(), { target: { value: 'small' } }); });
    expect(screen.getByText(/takes at most 3/)).toBeTruthy();
  });
});
