import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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
});
