import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import type { Goal, GoalPilot } from '../../types';
import { DEMO_PILOT, DEMO_CONTRACT } from '../../lib/demoGoalPilot';

/**
 * The pipeline card's two answers that depend on "was this already run on this exact code":
 *
 *   1. a stage held on a RED SUITE offers the suite's own answers (run on base, run anyway, back to
 *      the work) under the stage — any other hold, or a step that cannot be read, keeps the generic one;
 *   2. a stage whose check could not run offers "Run anyway" beside "Check again": the same check,
 *      with nothing answered from an earlier pass.
 */

const { calls, state, record, step } = vi.hoisted(() => {
  const calls: Record<string, unknown[][]> = {};
  const state: { current: unknown[] } = { current: [] };
  const step: { config: Record<string, unknown> | 'throws' | 'rejects' } = { config: {} };
  const record = (name: string, result: unknown = {}) => (...args: unknown[]) => {
    (calls[name] ??= []).push(args);
    return Promise.resolve(result);
  };
  return { calls, state, record, step };
});

vi.mock('../../lib/api', async () => {
  const demo = await import('../../lib/demoGoalPilot');
  return { api: {
    getGoalPilotMeta: () => Promise.resolve(demo.DEMO_PILOT_META),
    getGoalPilots: () => Promise.resolve(state.current),
    getFeatureFiles: () => Promise.resolve([]),
    getGoalPilotCandidates: () => Promise.resolve(demo.DEMO_CANDIDATES),
    getWorkflowV2: (id: string) => {
      (calls.getWorkflowV2 ??= []).push([id]);
      if (step.config === 'throws') throw new Error('no such call');
      if (step.config === 'rejects') return Promise.reject(new Error('gone'));
      return Promise.resolve({ steps: [{ id: 'step-gate', executorConfig: step.config }] });
    },
    resolveBlockedStep: record('resolveBlockedStep'),
    verifyGoalPilotStageAgain: record('verifyGoalPilotStageAgain'),
  } };
});
vi.mock('../../lib/ledgerApi', async (actual) => {
  const real = await actual<typeof import('../../lib/ledgerApi')>();
  return { ...real, ledgerApi: { ...real.ledgerApi, verifyStage: record('verifyStage') } };
});
vi.mock('../../lib/suiteApi', async (actual) => ({ ...(await actual<typeof import('../../lib/suiteApi')>()), suiteAction: record('suiteAction', { ok: true }) }));
vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ connected: true }) }));
vi.mock('../WorkflowCanvasEditor', () => ({ WorkflowCanvasEditor: () => <div /> }));

import { GoalPilotPanel } from '../GoalPilotPanel';

const goal = {
  id: 'demo-g1', name: 'Ship metered billing by Q3', description: 'why', successMetric: 'first customer', status: 'active',
  noGos: '', invariants: '', targetDate: '', budgetUsd: null, autonomy: '', acceptanceCriteria: '', rabbitHoles: '', keyResults: [],
} as unknown as Goal;
const agents = [{ id: 'a1', agentType: 'claude', status: 'idle', repoName: 'ledger-svc', name: 'demo/ledger-svc', lastSeen: '' }] as never[];
const ASK = 'the full suite is red: 2 tests fail';

function held(): GoalPilot {
  const p: GoalPilot = { ...DEMO_PILOT, phase: 'running', stages: [...DEMO_PILOT.stages] };
  p.stages[2] = { ...p.stages[2], attention: { reason: 'blocked-on-person', stepId: 'step-gate', stepName: 'Full Suite', detail: `Blocked — ${ASK}` } };
  return p;
}
async function mount(p: GoalPilot) {
  state.current = [p];
  const view = render(<GoalPilotPanel goal={goal} agents={agents} onGoalChanged={() => {}} />);
  await view.findByText(/Feature pipeline/);
  return view;
}

beforeEach(() => { for (const k of Object.keys(calls)) delete calls[k]; step.config = {}; });

describe('GoalPilotPanel — a stage held on a suite', () => {
  it('a red server-run suite: the suite answers, under the stage, said once', async () => {
    step.config = { _serverSuite: true, _blockedHold: true };
    const view = await mount(held());
    const choice = await waitFor(() => {
      const el = view.container.querySelector('[data-stage-choice] [data-suite-choice]');
      expect(el, 'the suite choice is not under the stage').toBeTruthy();
      return el!;
    });
    expect(choice.textContent).toContain(`Needs you: ${ASK}`);
    expect(view.queryAllByText((t) => t.includes(ASK)).length).toBe(1);
    expect(calls.getWorkflowV2[0]).toEqual([held().stages[2].runId]);
    fireEvent.click(view.getByText('Run on base'));
    await waitFor(() => expect(calls.suiteAction).toEqual([[held().stages[2].runId, 'step-gate', 'run-on-base']]));
  });

  // Every way the step is NOT a red server suite keeps the answer every blocked step has.
  it.each([
    ['another kind of step', {}],
    ['a suite the agent ran', { _blockedHold: true }],
    ['a server suite that is not holding', { _serverSuite: true }],
    ['a step that cannot be read (rejects)', 'rejects' as const],
    ['a lookup that throws outright', 'throws' as const],
  ])('%s: the generic choice stays', async (_name, config) => {
    step.config = config;
    const view = await mount(held());
    await view.findByText(`Needs you: ${ASK}`);
    await waitFor(() => expect(calls.getWorkflowV2?.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    expect(view.container.querySelector('[data-suite-choice]')).toBeNull();
    expect(view.container.querySelector('[data-stage-choice]')!.textContent).toContain(ASK);
    expect(view.queryByText('Run on base')).toBeNull();
  });
});

describe('GoalPilotPanel — check a stage again', () => {
  const erroring = (): GoalPilot => ({
    ...DEMO_PILOT, phase: 'paused', acceptance: { ...DEMO_CONTRACT },
    stages: DEMO_PILOT.stages.map((s) => (s.id === 'demo-ps2' ? { ...s, status: 'verifying' as const, verifyState: 'error' as const, waitReason: 'the runner did not answer' } : s)),
  });

  it('"Run anyway" sends the forced check; "Check again" still sends the plain one', async () => {
    const view = await mount(erroring());
    await view.findByText('Check again');
    fireEvent.click(view.container.querySelector('[data-verify-force]')!);
    await waitFor(() => expect(calls.verifyStage).toEqual([['demo-pilot-1', 'demo-ps2', { force: true }]]));
    expect(calls.verifyGoalPilotStageAgain).toBeUndefined();
    fireEvent.click(view.getByText('Check again'));
    await waitFor(() => expect(calls.verifyGoalPilotStageAgain).toEqual([['demo-pilot-1', 'demo-ps2']]));
    expect(calls.verifyStage).toHaveLength(1);
  });

  it('no stage is waiting on a failed check: no forced check is offered', async () => {
    const view = await mount({ ...DEMO_PILOT, phase: 'running', acceptance: { ...DEMO_CONTRACT } });
    expect(view.container.querySelector('[data-verify-force]')).toBeNull();
  });
});
