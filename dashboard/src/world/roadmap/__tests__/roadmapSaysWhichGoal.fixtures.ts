/**
 * ROADMAP SAYS WHICH GOAL: what the three dashboard acceptance tests share (AC-1, AC-2, AC-3 of the
 * feature "Every epic and feature says which goal it serves").
 *
 * The roadmap is drawn from ONE answer of the server, the chart (api.getRoadmap). These tests hand
 * the roadmap a chart and read what a person would see. THE CONTRACT of the chart (added fields):
 *   chart.epics[i].serves              boolean: does this epic serve the project's goal
 *   chart.epics[i].features[j].serves  boolean: a feature serves when its epic does
 *   chart.mvp                          { total, serving }: the MVP features, and how many serve the goal
 * Each test file mocks ../../../lib/api so that EVERY call answers with the chart set here: the
 * roadmap must not need a second answer to say which goal an epic serves.
 */
import type { RoadmapChart as Chart, RoadmapEpic, RoadmapFeature } from '../../../types';

export const GOAL = {
  id: 'o1',
  name: 'Cut our own delivery score by 30%, measured from outcome to accepted release',
  measure: 'Delivery score: from 100 to 70 points by 2027-06-30',
};

export type Serving<T> = T & { serves?: boolean };
export type GoalChart = Omit<Chart, 'epics' | 'unassigned'> & {
  epics: Serving<Omit<RoadmapEpic, 'features'> & { features: Serving<RoadmapFeature>[] }>[];
  unassigned: Serving<RoadmapFeature>[];
  mvp?: { total: number; serving: number };
};

export const feature = (id: string, name: string, epicId: string, serves: boolean, over: Partial<RoadmapFeature> = {}): Serving<RoadmapFeature> => ({
  id, name, slug: id, state: 'planned', epicId, startDate: '', targetDate: '', completedAt: null, dependsOn: [], blockedBy: [], summary: '', serves, ...over,
});
export const epic = (id: string, name: string, position: number, serves: boolean, features: [string, string][], mvp = false): GoalChart['epics'][number] => ({
  id, name, outcome: `${name}: what it delivers`, icon: '', position, nextUp: null, serves,
  progress: { done: 0, total: features.length },
  features: features.map(([fid, fname]) => feature(fid, fname, id, serves, mvp ? { mvp: true } : {})),
});
export const chartOf = (epics: GoalChart['epics'], over: Partial<GoalChart> = {}): GoalChart => {
  const count = epics.reduce((s, e) => s + e.features.length, 0);
  return {
    project: { id: 'p1', name: 'Neoncore' }, vision: 'Know what the work was for.', goal: GOAL, epics, unassigned: [],
    range: { from: '2026-12-01', to: '2027-01-31' }, today: '2026-12-22',
    totals: { planned: count, 'under-way': 0, delivered: 0, late: 0 },
    ...over,
  };
};

const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
/** Everything a person can read on an element: its text, and what it says on hover. */
export function reads(el: Element): string {
  const hover = [el, ...el.querySelectorAll('[title], [aria-label]')].flatMap((n) => [n.getAttribute('title'), n.getAttribute('aria-label')]);
  return squash([el.textContent, ...hover].join(' '));
}
export const card = (root: HTMLElement, epicId: string): HTMLElement => {
  const el = root.querySelector<HTMLElement>(`[data-epic-card="${epicId}"]`);
  if (!el) throw new Error(`the roadmap shows no card for epic ${epicId}`);
  return el;
};
/** The row of one feature under its epic (the feature's button and whatever sits beside it). */
export const featureRow = (root: HTMLElement, featureId: string): Element => {
  const el = root.querySelector(`[data-epic-feature="${featureId}"]`);
  if (!el) throw new Error(`the roadmap lists no feature ${featureId}`);
  return el.closest('li') ?? el;
};
/** What the epic's card says about the epic itself: the card without its list of features. */
export function cardHead(root: HTMLElement, epicId: string): string {
  const copy = card(root, epicId).cloneNode(true) as HTMLElement;
  for (const f of [...copy.querySelectorAll('[data-epic-feature]')]) (f.closest('li') ?? f).remove();
  return reads(copy);
}
export const NO_GOAL = /no goal/i;
/** The element that reads exactly this line (the innermost one), or null. */
export function lineReading(root: HTMLElement, line: string): HTMLElement | null {
  const all = [...root.querySelectorAll<HTMLElement>('*')].filter((n) => squash(n.textContent) === line);
  return all.length ? all[all.length - 1] : null;
}
/** The colour an element is drawn in, as far as its classes and inline style say. */
export function colourOf(el: HTMLElement): 'amber' | 'green' | 'other' {
  const paint = `${el.getAttribute('class') ?? ''} ${el.getAttribute('style') ?? ''}`.toLowerCase();
  const amber = /ffc14d|f5a524|amber|rgb\(255, 193, 77\)/.test(paint);
  const green = /emerald|green|34d399|6ee7b7/.test(paint);
  return amber && !green ? 'amber' : green && !amber ? 'green' : 'other';
}
