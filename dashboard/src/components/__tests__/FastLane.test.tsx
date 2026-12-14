import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import type { Goal, GoalPilot, GoalPilotMeta } from '../../types';
import { DEMO_PILOT, DEMO_CONTRACT, DEMO_PILOT_META } from '../../lib/demoGoalPilot';

/**
 * The fast lane (server lib/templates/fast-lane.ts, lib/goal-pilot.ts) on the page. Its 4 sites:
 *
 *   1. intake      — which lane this feature takes is SAID up front (the server's default for the
 *                    kind of work), and changed with one click; only an explicit choice is sent
 *   2. stage card  — the build stage says "attempt N of 3"
 *   3. contract    — who checked the tests before they locked, and whether it was the same engine
 *   4. templates   — the fast-lane template has a tab in the workflow list
 */

const { calls, state, record } = vi.hoisted(() => {
  const calls: Record<string, unknown[][]> = {};
  const state: { pilots: unknown[]; meta: unknown } = { pilots: [], meta: null };
  const record = (name: string, result: unknown = {}) => (...args: unknown[]) => {
    (calls[name] ??= []).push(args);
    return Promise.resolve(result);
  };
  return { calls, state, record };
});

vi.mock('../../lib/api', () => ({ api: {
  getGoalPilotMeta: () => Promise.resolve(state.meta),
  getGoalPilots: () => Promise.resolve(state.pilots),
  getFeatureFiles: () => Promise.resolve([]),
  getGoalPilotCandidates: () => Promise.resolve([]),
  createGoalPilot: record('createGoalPilot', { goalId: 'g-new', pilot: null, queued: false, error: null }),
} }));
vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ connected: true }) }));
vi.mock('../WorkflowCanvasEditor', () => ({ WorkflowCanvasEditor: () => <div /> }));

import { GoalPilotPanel, GoalPilotIntake } from '../GoalPilotPanel';

const LANES = [
  { value: 'fast', label: 'Fast lane', hint: 'Criteria → locked tests → build until they pass → full suite.' },
  { value: 'pipeline', label: 'Full pipeline', hint: 'The planner proposes a pipeline of workflows.' },
];
const META: GoalPilotMeta = {
  ...DEMO_PILOT_META,
  lanes: LANES,
  defaultLane: { feature: 'fast', research: 'pipeline' },
  limits: { ...DEMO_PILOT_META.limits, fastLaneScopeRounds: 1, fastLaneMaxAttempts: 3 },
  intakeQuestions: [
    ...DEMO_PILOT_META.intakeQuestions.filter((q) => q.key !== 'workType'),
    { key: 'workType', label: 'What kind of work?', kind: 'choice', required: true, help: '', options: [{ value: 'feature', label: 'A feature', hint: '' }, { value: 'research', label: 'A study', hint: '' }] },
    { key: 'lane', label: 'Which lane?', kind: 'choice', required: false, help: 'Leave it empty for the default.', options: LANES },
  ],
} as GoalPilotMeta;
const agents = [{ id: 'a1', agentType: 'claude', status: 'idle', repoName: 'ledger-svc', name: 'demo/ledger-svc', lastSeen: '' }] as never[];
const goal = {
  id: 'demo-g1', name: 'Ship metered billing by Q3', description: 'why', successMetric: 'first customer', status: 'active',
  noGos: '', invariants: '', targetDate: '', budgetUsd: null, autonomy: '', acceptanceCriteria: '', rabbitHoles: '', keyResults: [],
} as unknown as Goal;

beforeEach(() => { for (const k of Object.keys(calls)) delete calls[k]; state.meta = META; state.pilots = []; });

const lane = (view: ReturnType<typeof render>, v: string) => view.container.querySelector(`[data-lane-choice] [data-lane="${v}"]`) as HTMLElement;

describe('fast lane — intake', () => {
  it('the lane is said up front, outside "More detail": the default for the kind of work, and it follows the kind', async () => {
    const view = render(<GoalPilotIntake agents={agents} goal={goal} onCreated={() => {}} onCancel={() => {}} />);
    await waitFor(() => expect(view.container.querySelector('[data-lane-choice]')).toBeTruthy());
    const box = view.container.querySelector('[data-lane-choice]')!;
    expect(box.closest('details'), 'the lane is hidden behind "More detail"').toBeNull();
    expect(lane(view, 'fast').getAttribute('aria-pressed')).toBe('true');
    expect(box.getAttribute('data-lane-source')).toBe('default');
    expect(box.textContent).toContain('build until they pass');
    // Asked once: not again among the optional questions.
    expect(view.queryAllByText('Which lane?').length).toBe(0);
    fireEvent.click(view.getByText('A study'));
    await waitFor(() => expect(lane(view, 'pipeline').getAttribute('aria-pressed')).toBe('true'));
  });

  it('untouched, no lane is sent (the server decides); chosen, exactly that lane is sent', async () => {
    const view = render(<GoalPilotIntake agents={agents} goal={goal} onCreated={() => {}} onCancel={() => {}} />);
    await waitFor(() => expect(view.container.querySelector('[data-lane-choice]')).toBeTruthy());
    fireEvent.click(view.getByRole('button', { name: /start scoping/i }));
    await waitFor(() => expect(calls.createGoalPilot).toHaveLength(1));
    expect((calls.createGoalPilot[0][0] as { intake: Record<string, string> }).intake.lane).toBeUndefined();

    fireEvent.click(lane(view, 'pipeline'));
    expect(view.container.querySelector('[data-lane-choice]')!.getAttribute('data-lane-source')).toBe('chosen');
    fireEvent.click(view.getByRole('button', { name: /start scoping/i }));
    await waitFor(() => expect(calls.createGoalPilot).toHaveLength(2));
    expect((calls.createGoalPilot[1][0] as { intake: Record<string, string> }).intake.lane).toBe('pipeline');
  });

  it('a server that reports no lanes: no lane choice, the intake as it was', async () => {
    // The panel keeps the registries for the page's life: a fresh module is a fresh page.
    state.meta = DEMO_PILOT_META;
    vi.resetModules();
    const { GoalPilotIntake: Fresh } = await import('../GoalPilotPanel');
    const view = render(<Fresh agents={agents} goal={goal} onCreated={() => {}} onCancel={() => {}} />);
    await view.findByRole('button', { name: /start scoping/i });
    expect(view.container.querySelector('[data-lane-choice]')).toBeNull();
  });
});

describe('fast lane — the pipeline card', () => {
  const pilot = (stage: Partial<GoalPilot['stages'][number]>, c: Partial<typeof DEMO_CONTRACT> = {}): GoalPilot => ({
    ...DEMO_PILOT, phase: 'running', acceptance: { ...DEMO_CONTRACT, ...c },
    stages: DEMO_PILOT.stages.map((s, i) => (i === 1 ? { ...s, ...stage } : s)),
  });
  async function mount(p: GoalPilot) {
    state.pilots = [p];
    const view = render(<GoalPilotPanel goal={goal} agents={agents} onGoalChanged={() => {}} />);
    await view.findByText(/Feature pipeline/);
    return view;
  }

  it.each([
    [{ attempts: 1, maxAttempts: 3 }, 'attempt 1 of 3'],
    [{ attempts: 3, maxAttempts: 3 }, 'attempt 3 of 3'],
    [{ attempts: 2, maxAttempts: null }, 'attempt 2'],
    [{ attempts: 2 }, 'attempt 2'],
    [{ attempts: 1, maxAttempts: null }, null],
    [{ attempts: 0, maxAttempts: 3 }, null],
  ])('a stage with %j says %j', async (stage, text) => {
    const view = await mount(pilot(stage as never));
    const el = view.container.querySelector('[data-stage-attempts]');
    if (text === null) expect(el).toBeNull();
    else expect(el?.textContent).toBe(text);
  });

  const REVIEW = { reviewerAgentId: 'a2', reviewerName: 'atlas-api', engine: 'codex', sameEngine: false, verdict: 'pass', note: 'each test fails for the right reason', at: '2026-12-09T14:05:00Z' };
  it('the contract says who checked the tests before the lock; a same-engine check is marked', async () => {
    let view = await mount(pilot({}, { testReview: REVIEW } as never));
    let line = await waitFor(() => { const el = view.container.querySelector('[data-contract-test-review]'); expect(el).toBeTruthy(); return el!; });
    expect(line.textContent).toContain('atlas-api');
    expect(line.textContent).toContain('pass');
    expect(line.textContent).toContain('14:05');
    expect(line.querySelector('[data-same-engine]')).toBeNull();
    view.unmount();

    view = await mount(pilot({}, { testReview: { ...REVIEW, sameEngine: true } } as never));
    line = await waitFor(() => { const el = view.container.querySelector('[data-contract-test-review]'); expect(el).toBeTruthy(); return el!; });
    expect(line.querySelector('[data-same-engine]')).toBeTruthy();
    view.unmount();

    view = await mount(pilot({}));
    await view.findByTestId('acceptance-contract');
    expect(view.container.querySelector('[data-contract-test-review]')).toBeNull();
  });
});

describe('fast lane — the workflow list', () => {
  it('the fast-lane template has a tab', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../WorkflowPanel.tsx'), 'utf8');
    expect(src).toMatch(/'Fast Lane: Build to Green':\s*'development'/);
  });
});
