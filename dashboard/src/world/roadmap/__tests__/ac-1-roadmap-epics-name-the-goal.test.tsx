/**
 * AC-1 (dashboard half): on the roadmap of a project that serves a goal, every epic that serves it
 * names the goal and its measure on its own card.
 *
 *   cd dashboard && npx vitest run src/world/roadmap/__tests__/ac-1-roadmap-epics-name-the-goal.test.tsx
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';
import { GOAL, NO_GOAL, cardHead, chartOf, epic, reads } from './roadmapSaysWhichGoal.fixtures';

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

describe('AC-1: the roadmap names the goal on every epic that serves it', () => {
  it('"Goals above projects" and "The delivery score" each show the goal and its measure on their card', async () => {
    const root = await roadmap(chartOf([
      epic('e1', 'Goals above projects', 0, true, [['f1', 'Every epic and feature says which goal it serves']]),
      epic('e2', 'The delivery score', 1, true, [['f2', 'The score of one feature']]),
    ]));
    for (const id of ['e1', 'e2']) {
      const head = cardHead(root, id);
      expect(head, `epic ${id} names the goal`).toContain(GOAL.name);
      expect(head, `epic ${id} names the measure`).toContain(GOAL.measure);
      expect(head, `epic ${id} serves the goal`).not.toMatch(NO_GOAL);
    }
    expect(reads(root)).not.toMatch(NO_GOAL);
  });
});
