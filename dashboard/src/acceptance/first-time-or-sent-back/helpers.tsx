/**
 * Shared by the acceptance tests of "First time or sent back: every feature's QA and tester result"
 * (first-time-or-sent-back).
 *
 * THE CONTRACT these tests pin on the epic card (dashboard/src/world/roadmap/EpicCards.tsx): the roadmap
 * data (server lib/roadmap.ts chartOf, pinned by server/test/first-time-ac-*.test.ts) carries
 *   on every feature   firstTime: 'first-time' | 'sent-back' | 'no-tester-yet' | 'no-qa-run'
 *   on every epic      firstTimeShare: { firstTime, total, percent }
 * and the card says both: on each feature's row "First time", "Sent back" or "No tester yet", and for the
 * epic its share as a whole percent with the count behind it ("50%" with "2 of 4").
 *
 *   cd dashboard && npx vitest run src/acceptance/first-time-or-sent-back/
 */
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import type { RoadmapChart, RoadmapEpic, RoadmapFeature } from '../../types';
import { EpicCards } from '../../world/roadmap/EpicCards';
import { epicStage } from '../../world/roadmap/routeLayout';

export type FirstTime = 'first-time' | 'sent-back' | 'no-tester-yet' | 'no-qa-run';
export interface FirstTimeShare { firstTime: number; total: number; percent: number | null }
/** The words of the card, one per answer. */
export const WORDS = ['First time', 'Sent back', 'No tester yet'] as const;

/** A delivered feature as the roadmap data gives it, with its answer. */
export const feature = (id: string, epicId: string, firstTime: FirstTime): RoadmapFeature => ({
  id, name: `Feature ${id}`, slug: id, state: 'delivered', epicId, startDate: '', targetDate: '', completedAt: '2026-12-02T00:00:00.000Z', dependsOn: [], blockedBy: [], summary: '', firstTime,
} as unknown as RoadmapFeature);

/** The share the server gives for these features: first-time ones over ALL of them, a whole percent. */
export const shareOf = (features: RoadmapFeature[]): FirstTimeShare => {
  const firstTime = features.filter((f) => (f as unknown as { firstTime: FirstTime }).firstTime === 'first-time').length;
  return { firstTime, total: features.length, percent: features.length ? Math.round((firstTime / features.length) * 100) : null };
};

/** An epic as the roadmap data gives it, with its share. */
export const epic = (id: string, name: string, features: RoadmapFeature[], firstTimeShare: FirstTimeShare): RoadmapEpic => ({
  id, name, outcome: `${name} works`, icon: '', position: 0, features, nextUp: null,
  progress: { done: features.length, total: features.length },
  targetDate: '', dependsOn: [], blockedBy: [], deliveredAt: null, onTime: false, late: false,
  qa: features.length ? 'waiting' : 'none',
  clock: { outcomeAt: '2026-12-01T00:00:00.000Z', outcomeEstimated: false, acceptedAt: null, days: null, reason: 'Waiting for a tester sign-off' },
  firstTimeShare,
} as unknown as RoadmapEpic);

/** The cards of these epics, as the roadmap shows them: the text of a card, and of one feature's row on it. */
export function cards(epics: RoadmapEpic[]): { card: (epicId: string) => string; row: (featureId: string) => string } {
  const chart = { project: { id: 'p', name: 'Neoncore' }, vision: '', epics, unassigned: [], range: { from: '', to: '' }, today: '2026-12-23', totals: { planned: 0, 'under-way': 0, delivered: 0, late: 0 } } as RoadmapChart;
  render(
    <EpicCards
      chart={chart} stages={epics.map(epicStage)} selected={null} onSelect={vi.fn()} selectedFeature={null} onPickFeature={vi.fn()}
      iconOf={() => ({ src: '/world/roadmap/icon-planet.png' })} editor={(e: RoadmapEpic) => <div data-editor-for={e.id} />} busy={false}
      onStart={vi.fn()} onAddEpic={vi.fn()} onAddFeature={vi.fn()} onReorder={vi.fn()} onDelete={vi.fn()} onMoveFeature={vi.fn()}
    />,
  );
  const text = (selector: string, what: string) => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`no ${what}`);
    return el.textContent ?? '';
  };
  return {
    card: (id) => text(`[data-epic-card="${id}"]`, `card for epic ${id}`),
    row: (id) => text(`[data-epic-feature="${id}"]`, `row for feature ${id}`),
  };
}
/** Which of the card's words a text carries. */
export const wordsIn = (text: string): string[] => WORDS.filter((w) => text.includes(w));
