/**
 * AC-2 (dashboard half): an epic that serves no goal shows "No goal" on its card on the roadmap, and
 * so does each of its 3 features; the epic beside it still names the goal. Once it is marked as
 * serving again, "No goal" is gone from the roadmap.
 *
 *   cd dashboard && npx vitest run src/world/roadmap/__tests__/ac-2-roadmap-marks-no-goal.test.tsx
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';
import { GOAL, NO_GOAL, cardHead, chartOf, epic, featureRow, reads } from './roadmapSaysWhichGoal.fixtures';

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

const REPORTING: [string, string][] = [['r1', 'The reporting page'], ['r2', 'Cost by goal'], ['r3', 'Export a report']];
const SCORE: [string, string][] = [['s1', 'The score of one feature'], ['s2', 'The score of a release']];
const plan = (reportingServes: boolean) => chartOf([
  epic('score', 'The delivery score', 0, true, SCORE),
  epic('reporting', 'Reporting', 1, reportingServes, REPORTING),
]);

describe('AC-2: work that serves no goal is marked "No goal" on the roadmap', () => {
  it('"Reporting" marked no goal: its card and its 3 features say "No goal"; "The delivery score" still names the goal', async () => {
    const root = await roadmap(plan(false));
    expect(cardHead(root, 'reporting')).toMatch(NO_GOAL);
    expect(cardHead(root, 'reporting')).not.toContain(GOAL.name);
    expect(REPORTING.map(([id]) => NO_GOAL.test(reads(featureRow(root, id))))).toEqual([true, true, true]);

    expect(cardHead(root, 'score')).toContain(GOAL.name);
    expect(cardHead(root, 'score')).not.toMatch(NO_GOAL);
    expect(SCORE.map(([id]) => NO_GOAL.test(reads(featureRow(root, id))))).toEqual([false, false]);
  });

  it('"Reporting" marked as serving again: "No goal" is gone from the roadmap and its card names the goal', async () => {
    const before = await roadmap(plan(false));
    expect(reads(before)).toMatch(NO_GOAL);
    const root = await roadmap(plan(true));
    expect(reads(root)).not.toMatch(NO_GOAL);
    expect(cardHead(root, 'reporting')).toContain(GOAL.name);
  });
});
