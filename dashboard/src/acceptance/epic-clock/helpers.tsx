/**
 * Shared by the acceptance tests of "The clock on an epic: outcome written to accepted" (epic-clock).
 *
 * THE CONTRACT these tests pin on the epic card (dashboard/src/world/roadmap/EpicCards.tsx): each epic
 * of the roadmap data carries `clock` (server lib/roadmap.ts chartOf, pinned by
 * server/test/epic-clock-ac-*.test.ts):
 *   { outcomeAt, outcomeEstimated, acceptedAt, days, reason }
 * and its card says it: the days to one decimal ("5.0 days", with "est." when the outcome time is an
 * estimate), or the reason it is not counted. A card with no count shows no number of days.
 *
 *   cd dashboard && npx vitest run src/acceptance/epic-clock/
 */
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import type { RoadmapChart, RoadmapEpic, RoadmapFeature } from '../../types';
import { EpicCards } from '../../world/roadmap/EpicCards';
import { epicStage } from '../../world/roadmap/routeLayout';

export interface EpicClock { outcomeAt: string | null; outcomeEstimated: boolean; acceptedAt: string | null; days: number | null; reason: string }
export const WAITING = 'Waiting for a tester sign-off';
export const NO_FEATURE = 'Not counted: no feature';
/** A number of days as the card writes it: "5.0 days". */
export const DAYS = /\d+\.\d days/;

export const feature = (id: string, epicId: string): RoadmapFeature => ({
  id, name: `Feature ${id}`, slug: id, state: 'delivered', epicId, startDate: '', targetDate: '', completedAt: '2026-12-02T00:00:00.000Z', dependsOn: [], blockedBy: [], summary: '',
} as RoadmapFeature);

/** An epic as the roadmap data gives it, with its clock. */
export const epic = (id: string, name: string, features: RoadmapFeature[], clock: EpicClock, over: Record<string, unknown> = {}): RoadmapEpic => ({
  id, name, outcome: `${name} works`, icon: '', position: 0, features, nextUp: null,
  progress: { done: features.length, total: features.length },
  targetDate: '', dependsOn: [], blockedBy: [], deliveredAt: null, onTime: false, late: false,
  qa: features.length ? 'passed' : 'none', clock, ...over,
} as unknown as RoadmapEpic);

/** The cards of these epics, as the roadmap shows them. Returns the text of each card, by epic id. */
export function cards(epics: RoadmapEpic[]): (id: string) => string {
  const chart = { project: { id: 'p', name: 'Neoncore' }, vision: '', epics, unassigned: [], range: { from: '', to: '' }, today: '2026-12-23', totals: { planned: 0, 'under-way': 0, delivered: 0, late: 0 } } as RoadmapChart;
  render(
    <EpicCards
      chart={chart} stages={epics.map(epicStage)} selected={null} onSelect={vi.fn()} selectedFeature={null} onPickFeature={vi.fn()}
      iconOf={() => ({ src: '/world/roadmap/icon-planet.png' })} editor={(e: RoadmapEpic) => <div data-editor-for={e.id} />} busy={false}
      onStart={vi.fn()} onAddEpic={vi.fn()} onAddFeature={vi.fn()} onReorder={vi.fn()} onDelete={vi.fn()} onMoveFeature={vi.fn()}
    />,
  );
  return (id) => {
    const card = document.querySelector<HTMLElement>(`[data-epic-card="${id}"]`);
    if (!card) throw new Error(`no card for epic ${id}`);
    return card.textContent ?? '';
  };
}
