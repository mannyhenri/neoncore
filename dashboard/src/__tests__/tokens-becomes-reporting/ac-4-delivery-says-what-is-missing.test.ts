/**
 * AC-4 · Tokens becomes Reporting.
 * When there is no accepted epic, Delivery shall say what is missing and not show an empty chart.
 * Expected: a project with 2 epics that passed QA and none signed off by a tester → open
 * Reporting → Delivery reads 'no accepted epic yet: 2 passed QA, 0 signed off by a tester' and no
 * score chart is drawn.
 *
 * The fleet holds ONE project, so "2 passed QA" is the same whether Delivery reads that project or
 * adds every project up. Its roadmap has three epics, two whose QA passed (qa 'passed', a
 * qaPassedAt) and one still open; none accepted (clock.acceptedAt null, no score); its delivery
 * score has no accepted epic (no median, no baseline). Every place a tester sign-off is read says
 * none: its rank's closest epic (tested false, signed 0, on /rewards and /rewards/:id) and the
 * testers' epics (epicTests on the tester view: both passed epics, tested false, signed 0).
 */
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, waitFor } from '@testing-library/react';
import { EMPTY_READING, mountApp, navButton, region, words } from './harness';

afterEach(() => cleanup());

const notAccepted = { outcomeAt: '2026-11-01T00:00:00.000Z', outcomeEstimated: false, acceptedAt: null, days: null, reason: 'no tester has signed off every feature yet' };

/** The rank: the closest epic passed QA, and no tester has signed off any of its features. */
const NO_SIGN_OFF = {
  index: 0, id: 'ensign', title: 'Ensign', epics: 0, commendations: 0, next: { title: 'Lieutenant', at: 1 },
  closest: { id: 'demo-e1', name: 'Foundations', delivered: true, onTime: true, qaPassed: true, tested: false, tester: '', signed: 0, features: 2, earned: false, missing: ['a tester signing off every feature'] },
};

async function noneAccepted(path: string, real: () => Promise<Response>): Promise<unknown | undefined> {
  const seg = path.split('/');
  // The fleet: the first demo project only.
  if (path === 'projects') return (await (await real()).json() as unknown[]).slice(0, 1);
  if (seg[0] === 'roadmap' && seg.length === 3 && seg[2] === 'delivery-score') return EMPTY_READING;
  if (seg[0] === 'roadmap' && seg.length === 2) {
    const chart = await (await real()).json();
    const epics = (chart.epics as Record<string, unknown>[]).slice(0, 3).map((e, i) => ({
      ...e,
      qa: i < 2 ? 'passed' : 'open',
      ...(i < 2 ? { qaPassedAt: `2026-12-1${i}T12:00:00.000Z` } : {}),
      deliveredAt: i < 2 ? `2026-12-1${i}T10:00:00.000Z` : null,
      clock: notAccepted, score: null, spend: null,
    }));
    return { ...chart, epics, deliveryScore: EMPTY_READING };
  }
  if (seg[0] === 'rewards' && seg.length === 2 && seg[1] !== 'world') return { ...(await (await real()).json()), rank: NO_SIGN_OFF };
  if (path === 'rewards') {
    const all = await (await real()).json();
    return { ...all, projects: (all.projects as Record<string, unknown>[]).slice(0, 1).map((p) => ({ ...p, rank: NO_SIGN_OFF })) };
  }
  // The testers' view of the project: both passed epics are with them, neither signed off.
  if (seg[0] === 'tester' && seg[1] === 'projects' && seg.length === 3) {
    const view = await (await real()).json();
    return {
      ...(view && typeof view === 'object' && !Array.isArray(view) ? view : {}),
      enabled: true,
      epicTests: [
        { id: 'demo-e1', name: 'Foundations', features: 2, signed: 0, tester: '', tested: false, featureIds: ['demo-f1', 'demo-f2'] },
        { id: 'demo-e2', name: 'Speed and limits', features: 2, signed: 0, tester: '', tested: false },
      ],
    };
  }
  return undefined;
}

it('AC-4: with no accepted epic, Delivery says what is missing and draws no chart', async () => {
  await mountApp('', noneAccepted);
  await waitFor(() => expect(navButton('Reporting'), "the left bar has a 'Reporting' entry").toBeDefined(), { timeout: 8000 });
  fireEvent.click(navButton('Reporting')!);
  const delivery = await region('Delivery');

  await waitFor(() => expect(words(delivery).toLowerCase()).toContain('no accepted epic yet: 2 passed qa, 0 signed off by a tester'), { timeout: 8000 });

  // No score chart: nothing drawn in the section but decorative icons.
  expect(delivery.querySelectorAll('canvas').length, 'a canvas in Delivery').toBe(0);
  expect(delivery.querySelectorAll('[role="img"]').length, 'an image in Delivery').toBe(0);
  expect(delivery.querySelectorAll('svg:not([aria-hidden="true"])').length, 'a drawn chart in Delivery').toBe(0);
}, 30_000);
