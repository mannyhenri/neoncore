/**
 * TOKENS BECOMES REPORTING — the shared harness of its acceptance tests (AC-1..AC-4).
 *
 * The real App, mounted in demo mode, so nothing reaches the network. Demo mode answers the
 * token routes with zeros and draws no budget, so the demo transport is wrapped: a few routes
 * answer with fixed figures (below), every other request goes on to the real demo transport.
 * The figures are set at the transport, not on a client method, so the page can read them
 * through whichever call it likes.
 *
 * Sections are found the accessible way: a region named by its heading ("Delivery", "Quality",
 * "Cost"), e.g. <section aria-labelledby=…><h2 id=…>Cost</h2>…</section>.
 */
import { expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/** The usage series every server answers: what the Token Report reads its totals, chart and by-project from. */
export const USAGE_SERIES = {
  bucket: 'day',
  days: 30,
  since: '2026-11-26T00:00:00.000Z',
  series: [
    { t: '2026-12-20T00:00:00.000Z', tokens: 1_400_000, costUsd: 101.25, samples: 700 },
    { t: '2026-12-21T00:00:00.000Z', tokens: 1_000_000, costUsd: 86.15, samples: 534 },
  ],
  total: { tokens: 2_400_000, costUsd: 187.4, samples: 1234 },
  byCartridge: [],
  byProject: [
    { project: 'neoncore', tokens: 1_800_000, samples: 900, cartridges: 1 },
    { project: 'gridlight', tokens: 600_000, samples: 334, cartridges: 1 },
  ],
};

/** The burn rate: samples above 0 so the header readout is drawn, and a $700 weekly budget so the budget block is. */
export const BURN_RATE = {
  windowHours: 168, days: 7, tokens: 2_400_000, tokensPerHour: 14_285, tokensPerDay: 342_857,
  costUsd: 187.4, costPerDay: 100, samples: 1234, activeCartridges: 2,
  subscriptionUsage: [], usageAnchor: [],
  budget: { usd: 700, basis: 'budget' },
  projection: { daysRemaining: 4.2, pctConsumed: 0.4, basis: 'budget', confidence: null },
  windowStart: Date.parse('2026-12-21T00:00:00.000Z'),
};

/** No epic accepted in the period: no median, no baseline. */
export const EMPTY_READING = {
  from: '2026-11-26', to: '2026-12-26', epics: [], median: null,
  baseline: { value: null, accepted: 0, resets: [] }, percent: null, untiedTokens: 0,
};

export interface Harness { scrolled: Element[] }

type Over = (path: string, real: () => Promise<Response>) => Promise<unknown | undefined>;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** The path after /api, without its query: "roadmap/p1/delivery-score". */
function pathOf(input: RequestInfo | URL): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(url, 'http://localhost').pathname.replace(/^\/api\//, '').replace(/^\//, '').replace(/\/$/, '');
}

function installJsdomGaps(h: Harness): void {
  if (!window.matchMedia) {
    window.matchMedia = ((q: string) => ({
      matches: false, media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  if (!(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver) {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  }
  globalThis.scrollTo = (() => {}) as typeof globalThis.scrollTo;
  Element.prototype.scrollTo = function () {} as typeof Element.prototype.scrollTo;
  // jsdom has no scrollIntoView: every call is recorded, so a test can ask what was brought into view.
  Element.prototype.scrollIntoView = function (this: Element) { h.scrolled.push(this); };
}

/**
 * Mount the App at a hash ('' for none), with the fixed token figures, plus any route the test
 * answers itself (`over` returns undefined to let a request through).
 */
export async function mountApp(hash = '', over?: Over): Promise<Harness> {
  const h: Harness = { scrolled: [] };
  installJsdomGaps(h);
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem('neoncore.demoMode', '1');
  window.history.replaceState(null, '', `/${hash}`);

  vi.doMock('../../lib/demoMode', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../lib/demoMode')>();
    return {
      ...real,
      createDemoFetch: (realFetch?: typeof fetch) => {
        const demo = real.createDemoFetch(realFetch);
        return (async (input: RequestInfo | URL, init?: RequestInit) => {
          const method = (init?.method ?? 'GET').toUpperCase();
          const path = pathOf(input);
          const passOn = () => demo(input, init);
          if (method === 'GET') {
            if (over) {
              const mine = await over(path, passOn);
              if (mine !== undefined) return json(mine);
            }
            if (path === 'activity/usage-series') return json(USAGE_SERIES);
            if (path === 'activity/burn-rate') return json(BURN_RATE);
            if (path === 'activity/usage-checkpoints') return json({ checkpoints: [], anchors: [] });
          }
          return passOn();
        }) as typeof fetch;
      },
    };
  });

  const { default: App } = await import('../../App');
  render(createElement(App));
  await waitFor(() => expect(document.querySelector('nav')).toBeTruthy(), { timeout: 8000 });
  return h;
}

/** The left bar's button whose label starts with `label`. */
export function navButton(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('nav button')].find((b) => (b.textContent ?? '').trim().startsWith(label));
}

/** A section of the page: the region named by its heading. */
export const region = (name: string) => screen.findByRole('region', { name }, { timeout: 8000 });

/** a comes before b in the document. */
export const before = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** The words of an element, with runs of white space as one space. */
export const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

/**
 * Was `target` brought into view: it, something inside it, or a wrapper of it that does not also
 * hold `other` (so scrolling the whole page to its top does not count as showing Cost).
 */
export const inView = (h: Harness, target: Element, other: Element) =>
  h.scrolled.some((el) => el === target || target.contains(el) || (el.contains(target) && !el.contains(other)));
