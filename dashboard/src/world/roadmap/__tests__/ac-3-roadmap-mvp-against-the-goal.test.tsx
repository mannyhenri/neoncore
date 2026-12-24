/**
 * AC-3 (dashboard half): the roadmap reads the MVP cut line against the goal. 3 of 4 → the line
 * "MVP: 3 of 4 features serve the goal" in amber; 4 of 4 → the line in green; no MVP features → no
 * line; a project with no goal → no line and no "No goal" on any epic.
 *
 *   cd dashboard && npx vitest run src/world/roadmap/__tests__/ac-3-roadmap-mvp-against-the-goal.test.tsx
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';
import { NO_GOAL, chartOf, colourOf, epic, lineReading, reads } from './roadmapSaysWhichGoal.fixtures';

const state = vi.hoisted(() => ({ chart: null as unknown }));
// The roadmap reads the goal from ONE answer, the chart. Every other question it asks the server
// (agents, rewards, QA runs) stays unanswered here: nothing about the goal may depend on one.
vi.mock('../../../lib/api', () => ({
  api: new Proxy({}, { get: (_t, name) => (name === 'getRoadmap' ? async () => state.chart : () => new Promise(() => {})) }),
}));
import { RoadmapChart } from '../RoadmapChart';

const project = { id: 'p1', name: 'Neoncore' } as never;
async function roadmap(chart: unknown): Promise<HTMLElement> {
  cleanup();
  state.chart = chart;
  const view = render(<RoadmapChart project={project} version={0} onOpenFeature={() => {}} onChanged={() => {}} />);
  await waitFor(() => expect(view.container.querySelector('[data-epic-card]')).not.toBeNull());
  return view.container;
}
beforeEach(() => { window.localStorage.clear(); });
afterEach(cleanup);

const CORE: [string, string][] = [['c1', 'Sign in'], ['c2', 'Checkout'], ['c3', 'Receipts']];
const SIDE: [string, string][] = [['x1', 'Confetti']];
const plan = (sideServes: boolean) => [epic('core', 'Core', 0, true, CORE, true), epic('side', 'Side quest', 1, sideServes, SIDE, true)];
const ANY_READING = /features? serves? the goal/i;

describe('AC-3: the MVP cut line is read against the goal on the roadmap', () => {
  it('4 MVP features, 1 in an epic marked no goal: "MVP: 3 of 4 features serve the goal", in amber', async () => {
    const root = await roadmap(chartOf(plan(false), { mvp: { total: 4, serving: 3 } }));
    const line = lineReading(root, 'MVP: 3 of 4 features serve the goal');
    expect(line, 'the roadmap shows the MVP reading').not.toBeNull();
    expect(colourOf(line!)).toBe('amber');
  });

  it('all 4 MVP features serve the goal: "MVP: 4 of 4 features serve the goal", in green', async () => {
    const root = await roadmap(chartOf(plan(true), { mvp: { total: 4, serving: 4 } }));
    const line = lineReading(root, 'MVP: 4 of 4 features serve the goal');
    expect(line, 'the roadmap shows the MVP reading').not.toBeNull();
    expect(colourOf(line!)).toBe('green');
  });

  it('a project with no goal, or with no MVP features, shows no MVP reading; with no goal, no epic says "No goal"', async () => {
    // First prove the reading exists at all, so the absences below mean something.
    const shown = await roadmap(chartOf(plan(false), { mvp: { total: 4, serving: 3 } }));
    expect(reads(shown)).toMatch(ANY_READING);

    const noMvp = await roadmap(chartOf(plan(true), { mvp: { total: 0, serving: 0 } }));
    expect(reads(noMvp)).not.toMatch(ANY_READING);

    // No goal: the server answers serves false everywhere and counts 0 of the MVP as serving.
    const noGoal = await roadmap(chartOf(plan(false).map((e) => ({ ...e, serves: false, features: e.features.map((f) => ({ ...f, serves: false })) })), { goal: null, mvp: { total: 4, serving: 0 } }));
    expect(reads(noGoal)).not.toMatch(ANY_READING);
    expect(reads(noGoal)).not.toMatch(NO_GOAL);
  });
});
