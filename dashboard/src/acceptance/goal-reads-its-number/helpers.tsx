/**
 * Shared by the acceptance tests of "The goal reads its own number" (goal-reads-its-number).
 *
 * THE CONTRACT these tests pin on the goal page (dashboard/src/components/goals/GoalPage.tsx). The data
 * is the server's (lib/objectives.ts objectivePage, pinned by server/test/goal-reads-its-number-ac-*.test.ts):
 *   objective.measureSource          'typed' | 'command' | 'delivery-score'
 *   measure.reading                  null | { baselineEpics: string[]; why: string }
 *   measure.verdict                  '' | 'not reached, 82 against 70' | 'reached, 68 against 70'
 *   a check-in                       source 'delivery-score', epics: the names it was computed from
 *
 * 1. A goal that reads the delivery score shows, in an element marked data-goal-reading:
 *      "start 100" and the names of the baseline epics once its start is set,
 *      or the reading's `why` ('no baseline yet (2 of 3)') while there is none.
 * 2. A check-in read from the delivery score names its epics in its row (data-checkin-row), and does
 *    not call itself "typed".
 * 3. A goal whose verdict is not '' shows it, word for word, in an element marked data-goal-verdict.
 *
 *   cd dashboard && npx vitest run src/acceptance/goal-reads-its-number/
 */
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import type { ObjectivePage } from '../../types';

vi.mock('../../lib/api', () => ({ api: new Proxy({}, { get: () => () => Promise.resolve([]) }) }));
vi.mock('../../hooks/useSocket', () => ({ useSocket: () => {} }));

import { GoalPage } from '../../components/goals/GoalPage';

export const DELIVERY_SCORE = 'delivery-score';

export interface CheckInData { value: number; source: string; epics?: string[]; note?: string; at: string }
export interface GoalData {
  measureSource?: string;
  start: number | null; now: number | null; target?: number | null; targetDate?: string;
  checkins?: CheckInData[];
  reading?: { baselineEpics: string[]; why: string } | null;
  verdict?: string;
  daysLeft?: number | null; late?: boolean;
}

/** The goal page of "Cut our own delivery score by 30%", as the server gives it. */
export function pageOf(d: GoalData): ObjectivePage {
  const target = d.target === undefined ? 70 : d.target;
  const targetDate = d.targetDate ?? '2027-01-30';
  const objective = {
    id: 'g1', name: 'Cut our own delivery score by 30%', why: 'Ship faster', promise: '',
    measure: 'Median delivery score as a percent of its baseline', unit: '% of baseline',
    startValue: d.start, targetValue: target, currentValue: d.now, targetDate, owner: 'Manny', status: 'active', doc: '',
    recommendations: [], measureCommand: '', measureSource: d.measureSource ?? DELIVERY_SCORE, createdAt: '2026-11-01', updatedAt: '2026-11-01',
  };
  const checkins = (d.checkins ?? []).map((c, i) => ({ id: `c${i + 1}`, objectiveId: 'g1', release: '', note: c.note ?? '', ...c }));
  return {
    objective,
    projects: [{ id: 'p1', name: 'Neoncore', color: '#5AAEFF', scope: 'all', epics: [], features: { total: 0, planned: 0, underWay: 0, delivered: 0, late: 0 }, costUsd: 0 }],
    totals: { features: 0, planned: 0, underWay: 0, delivered: 0, late: 0, costUsd: 0 },
    date: { targetDate, daysLeft: d.daysLeft === undefined ? 30 : d.daysLeft, late: d.late ?? false },
    measure: {
      name: objective.measure, unit: objective.unit, start: d.start, target, now: d.now, progressPct: null, moving: 'unknown',
      checkins, reading: d.reading === undefined ? null : d.reading, verdict: d.verdict ?? '',
    },
    reports: [], briefing: null, needs: [],
  } as unknown as ObjectivePage;
}

/** The goal page, as the Goals screen shows it for this data. */
export function goalPage(d: GoalData): {
  text: () => string;
  reading: () => string | null;
  verdict: () => string | null;
  checkinRows: () => string[];
} {
  render(<GoalPage page={pageOf(d)} goals={[]} unattached={[]} agents={[]} reload={() => {}} />);
  const textOf = (sel: string) => document.querySelector<HTMLElement>(sel)?.textContent ?? null;
  return {
    text: () => document.body.textContent ?? '',
    reading: () => textOf('[data-goal-reading]'),
    verdict: () => textOf('[data-goal-verdict]'),
    checkinRows: () => [...document.querySelectorAll<HTMLElement>('[data-checkin-row]')].map((e) => e.textContent ?? ''),
  };
}
