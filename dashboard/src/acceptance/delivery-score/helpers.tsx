/**
 * Shared by the acceptance tests of "The delivery score: days per accepted epic" (delivery-score).
 *
 * THE CONTRACT these tests pin on the roadmap screen. The data is the server's (lib/roadmap.ts chartOf and
 * lib/delivery-score.ts, pinned by server/test/delivery-score-ac-*.test.ts):
 *   on every epic   score: null | { value: number | null, allSentBack: boolean, estimated: boolean }
 *   on the chart    deliveryScore: the reading of the period shown
 *
 * 1. THE CARD (dashboard/src/world/roadmap/EpicCards.tsx). An epic with a score shows it in an element
 *    marked data-epic-score on its card, beside the clock: the number, or the words "all sent back", and
 *    "est." when its outcome time is an estimate. An epic with no score has no such element.
 *
 * 2. THE LINE above the cards: dashboard/src/world/roadmap/DeliveryScoreLine.tsx exports
 *      DeliveryScoreLine({ reading, onReset, onDownload })
 *    Inside one element marked data-delivery-score:
 *      data-delivery-period     the period read, its two days
 *      data-delivery-median     the median score, "all sent back", or "no accepted epic in this period"
 *      data-delivery-baseline   the baseline, or "no baseline yet (n of 3)"
 *      data-delivery-percent    the median as a percent of the baseline, "75%"; ABSENT when there is none
 *      data-delivery-reset      the button "Reset baseline": it asks first, and the reset happens (onReset)
 *                               only on the button marked data-delivery-reset-confirm that it shows
 *      data-delivery-csv        the button "Download CSV" (onDownload)
 *
 *   cd dashboard && npx vitest run src/acceptance/delivery-score/
 */
import { createElement, type ComponentType } from 'react';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import type { RoadmapChart, RoadmapEpic, RoadmapFeature } from '../../types';
import { EpicCards } from '../../world/roadmap/EpicCards';
import { epicStage } from '../../world/roadmap/routeLayout';

export interface Score { value: number | null; allSentBack: boolean }
export interface EpicScore extends Score { estimated: boolean }
export interface Reading {
  from: string;
  to: string;
  epics: { id: string; name: string; outcomeAt: string; acceptedAt: string; days: number; firstTime: number; total: number; score: EpicScore }[];
  median: Score | null;
  baseline: { value: number | null; accepted: number; resets: { previous: number; at: string }[] };
  percent: number | null;
}
export const ALL_SENT_BACK = 'all sent back';
export const NO_ACCEPTED_EPIC = 'no accepted epic in this period';

const DAY = 86_400_000;
const OUTCOME = '2026-12-01T00:00:00.000Z';
const feature = (id: string, epicId: string, firstTime: boolean): RoadmapFeature => ({
  id, name: `Feature ${id}`, slug: id, state: 'delivered', epicId, startDate: '', targetDate: '', completedAt: '2026-12-01T12:00:00.000Z', dependsOn: [], blockedBy: [], summary: '',
  firstTime: firstTime ? 'first-time' : 'sent-back',
} as unknown as RoadmapFeature);

/**
 * An epic as the roadmap data gives it: outcome written 2026-12-01, `total` features of which `firstTime`
 * were first-time. `days` = accepted that many days later (null = not accepted). `score` as the server gives it.
 */
export function epic(id: string, name: string, days: number | null, firstTime: number, total: number, score: EpicScore | null, outcomeEstimated = false): RoadmapEpic {
  const features = Array.from({ length: total }, (_, i) => feature(`${id}-f${i + 1}`, id, i < firstTime));
  return {
    id, name, outcome: `${name} works`, icon: '', position: 0, features, nextUp: null,
    progress: { done: total, total }, targetDate: '', dependsOn: [], blockedBy: [], deliveredAt: null, onTime: false, late: false,
    qa: days != null ? 'passed' : 'waiting',
    clock: days != null
      ? { outcomeAt: OUTCOME, outcomeEstimated, acceptedAt: new Date(Date.parse(OUTCOME) + days * DAY).toISOString(), days, reason: '' }
      : { outcomeAt: OUTCOME, outcomeEstimated, acceptedAt: null, days: null, reason: 'QA not passed' },
    firstTimeShare: { firstTime, total, percent: total ? Math.round((firstTime / total) * 100) : null },
    score,
  } as unknown as RoadmapEpic;
}
export const finite = (value: number, estimated = false): EpicScore => ({ value, allSentBack: false, estimated });
export const SENT_BACK: EpicScore = { value: null, allSentBack: true, estimated: false };

/** Every number written in a text, in order. */
export const numbersIn = (text: string): number[] => (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** The cards of these epics, as the roadmap shows them. */
export function cards(epics: RoadmapEpic[]): { card: (epicId: string) => string; score: (epicId: string) => string | null; clock: (epicId: string) => string | null } {
  const chart = { project: { id: 'p', name: 'Neoncore' }, vision: '', epics, unassigned: [], range: { from: '', to: '' }, today: '2026-12-23', totals: { planned: 0, 'under-way': 0, delivered: 0, late: 0 } } as RoadmapChart;
  render(
    <EpicCards
      chart={chart} stages={epics.map(epicStage)} selected={null} onSelect={vi.fn()} selectedFeature={null} onPickFeature={vi.fn()}
      iconOf={() => ({ src: '/world/roadmap/icon-planet.png' })} editor={(e: RoadmapEpic) => <div data-editor-for={e.id} />} busy={false}
      onStart={vi.fn()} onAddEpic={vi.fn()} onAddFeature={vi.fn()} onReorder={vi.fn()} onDelete={vi.fn()} onMoveFeature={vi.fn()}
    />,
  );
  const cardEl = (id: string): HTMLElement => {
    const el = document.querySelector<HTMLElement>(`[data-epic-card="${id}"]`);
    if (!el) throw new Error(`no card for epic ${id}`);
    return el;
  };
  return {
    card: (id) => cardEl(id).textContent ?? '',
    /** The text of the score on the card; null when the card shows none. */
    score: (id) => cardEl(id).querySelector<HTMLElement>('[data-epic-score]')?.textContent ?? null,
    clock: (id) => cardEl(id).querySelector<HTMLElement>('[data-epic-clock]')?.textContent ?? null,
  };
}

/** A reading as the server gives it. */
export function reading(over: Partial<Reading> = {}): Reading {
  return { from: '2026-12-01', to: '2026-12-31', epics: [], median: null, baseline: { value: null, accepted: 0, resets: [] }, percent: null, ...over };
}
/** One accepted epic of a reading, scoring `value` (null = all sent back). */
export const scored = (id: string, value: number | null): Reading['epics'][number] => ({
  id, name: `Epic ${id}`, outcomeAt: OUTCOME, acceptedAt: '2026-12-08T00:00:00.000Z', days: 7, firstTime: value == null ? 0 : 1, total: 1,
  score: value == null ? SENT_BACK : finite(value),
});

interface LineProps { reading: Reading; onReset: () => void; onDownload: () => void }
// Named by a variable: the file does not exist until the feature is built, and the build must not break on it.
const LINE = '../../world/roadmap/DeliveryScoreLine';
/** The line above the cards, as the roadmap shows it for a reading. */
export async function line(r: Reading): Promise<{
  text: () => string; part: (name: 'period' | 'median' | 'baseline' | 'percent') => string | null;
  button: (name: 'reset' | 'reset-confirm' | 'csv') => HTMLButtonElement | null; onReset: ReturnType<typeof vi.fn>; onDownload: ReturnType<typeof vi.fn>;
}> {
  let mod: { DeliveryScoreLine?: ComponentType<LineProps> };
  try { mod = await import(/* @vite-ignore */ LINE) as typeof mod; } catch (err) { throw new Error(`dashboard/src/world/roadmap/DeliveryScoreLine.tsx does not load: ${(err as Error).message}`); }
  if (typeof mod.DeliveryScoreLine !== 'function') throw new Error('DeliveryScoreLine.tsx exports DeliveryScoreLine');
  const onReset = vi.fn();
  const onDownload = vi.fn();
  render(createElement(mod.DeliveryScoreLine, { reading: r, onReset, onDownload }));
  const root = (): HTMLElement => {
    const el = document.querySelector<HTMLElement>('[data-delivery-score]');
    if (!el) throw new Error('no element marked data-delivery-score');
    return el;
  };
  return {
    text: () => root().textContent ?? '',
    part: (name) => root().querySelector<HTMLElement>(`[data-delivery-${name}]`)?.textContent ?? null,
    button: (name) => root().querySelector<HTMLButtonElement>(`button[data-delivery-${name}]`),
    onReset, onDownload,
  };
}
