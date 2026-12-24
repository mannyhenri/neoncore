/**
 * Shared by the acceptance tests of "Project area in the steps of the map" (project-stages-count-by-epic).
 *
 * THE CONTRACT these tests pin on `stageReadings` (dashboard/src/lib/projectStages.ts):
 *   input.epicTests — the epics of the project that were delivered to testers, as the tester view
 *   gives them (server lib/tester/epic-gate.ts epicTests), each with the ids of the features it
 *   covers in `featureIds`. `null` (or absent) = the project sends nothing to testers.
 *
 *   cd dashboard && npx vitest run src/acceptance/project-stages-count-by-epic/
 */
import { render } from '@testing-library/react';
import type { Goal, NeedsYouItem, NeedsYouKind, ObjectiveServing } from '../../types';
import { stageReadings, type ProjectStage, type StageReading } from '../../lib/projectStages';
import { StageRail } from '../../components/ProjectStages';

export const PROJECT = 'p1';

/** A feature of the project. `finished` = its run completed and its report waits to be checked; `done` = marked done. */
export const feature = (id: string, state: 'finished' | 'done'): Goal => ({
  id, name: id, projectId: PROJECT, health: null,
  status: state === 'done' ? 'achieved' : 'active',
  pilot: state === 'finished' ? { phase: 'completed', stagesDone: 4, stagesTotal: 4, plannerFailed: false, awaitingReview: false } : null,
} as unknown as Goal);

export interface EpicOut { id: string; name: string; features: number; signed: number; tester: string; tested: boolean; featureIds: string[] }
/** An epic the testers have. */
export const epicOut = (name: string, featureIds: string[], tested: boolean): EpicOut =>
  ({ id: `epic-${name.toLowerCase()}`, name, features: featureIds.length, signed: tested ? featureIds.length : 0, tester: tested ? 'Ana' : '', tested, featureIds });

export const need = (kind: NeedsYouKind, over: Partial<NeedsYouItem> = {}): NeedsYouItem =>
  ({ key: `${kind}-${over.objectiveId ?? ''}`, kind, title: kind, what: '', since: '', projectId: '', goalId: '', pilotId: '', workflowId: '', ...over });

export const servingGoal = (id: string): ObjectiveServing => ({
  objective: { id, name: 'Onboard in a day', measure: 'Days to onboard', unit: 'days', startValue: 4, targetValue: 1, currentValue: 2.5, targetDate: '2027-02-28', status: 'active' },
  scope: 'all', epics: {}, features: {}, mvp: { total: 0, serving: 0 },
});

export function read(input: { features: Goal[]; epicTests?: EpicOut[] | null; needs?: NeedsYouItem[]; serving?: ObjectiveServing | null }): Record<ProjectStage, StageReading> {
  const { features, needs = [], serving = null, ...rest } = input;
  const list = stageReadings({ projectId: PROJECT, features, needs, serving, ...rest } as Parameters<typeof stageReadings>[0]);
  return Object.fromEntries(list.map((r) => [r.stage, r])) as Record<ProjectStage, StageReading>;
}

/** The rail as the project page shows it; returns what one step's button says. */
export function railText(readings: Record<ProjectStage, StageReading>, stage: ProjectStage): string {
  const { container, unmount } = render(<StageRail page="build" onPage={() => {}} readings={Object.values(readings)} setup={null} />);
  const text = (container.querySelector(`[data-stage="${stage}"]`)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  unmount();
  return text;
}
