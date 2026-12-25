/**
 * MOUNT THE REAL APP IN DEMO MODE.
 *
 * Demo mode shipped and showed a blank screen — `Cannot read properties of undefined (reading
 * 'serverId')` — while every test I had written passed. They exercised the transport (nothing
 * escapes to the network) and the response shapes (arrays are arrays), and NONE of them
 * rendered a single component. Both of those checks were right and neither could see a
 * component reading a field off an object that came back the wrong shape.
 *
 * This is the one that would have caught it: the real App, the real api module, the real demo
 * transport, mounted. No mock of lib/api — mocking the thing under test is how the first three
 * test files all passed against a broken build.
 *
 * TWO THINGS MAKE IT WORK:
 *  · localStorage is set BEFORE the dynamic import. `IS_DEMO` is read once at module load in
 *    lib/api.ts, so a static import would capture demo-mode-off and test nothing.
 *  · React logs render errors through console.error rather than throwing them at the test, so
 *    console.error is captured and asserted on. Without that a component can die inside an
 *    error boundary and the test still "passes" against a blank screen — which is precisely
 *    the failure being prevented.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react';

/** jsdom has neither, and React components that measure or query media need both. */
function installJsdomGaps() {
  if (!window.matchMedia) {
    window.matchMedia = ((q: string) => ({
      matches: false, media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {} unobserve() {} disconnect() {}
    };
  }
  if (!globalThis.scrollTo) globalThis.scrollTo = (() => {}) as typeof globalThis.scrollTo;
}

describe('App mounts in demo mode', () => {
  let errors: string[] = [];
  let networkHits: string[] = [];
  let realFetch: typeof fetch;

  beforeEach(() => {
    installJsdomGaps();
    errors = [];
    networkHits = [];
    vi.resetModules();                 // force lib/api to re-read IS_DEMO
    localStorage.setItem('neoncore.demoMode', '1');

    /**
     * A tripwire in place of the real network. Demo mode must never reach it — and if it does,
     * the test says which URL rather than hanging on a request jsdom cannot make.
     *
     * IT RECORDS AND FAILS THE RESPONSE; IT DOES NOT THROW. Throwing here produced a 1-in-5
     * flake in the FULL suite that never reproduced in isolation: the last test deliberately
     * runs with demo mode off, so the app really does fetch, and a request still in flight when
     * `cleanup()` unmounts its component has nobody left to catch the rejection. Vitest counts
     * that as an unhandled error and fails the whole FILE, attributing it to whichever test
     * happened to be running — which is why the name in the failure kept moving.
     *
     * A resolved not-ok response is also the more faithful stand-in: a real unreachable server
     * is an error the client handles, not an exception thrown out of `fetch` itself. The
     * assertions are on `networkHits`, so nothing is lost by not throwing.
     */
    realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      networkHits.push(String(url));
      return {
        ok: false, status: 503, statusText: 'demo tripwire: the network is not available in this test',
        headers: new Headers(), redirected: false, type: 'basic' as ResponseType, url: String(url),
        json: async () => ({}), text: async () => '', clone() { return this; },
      } as unknown as Response;
    }) as typeof fetch;

    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
    });
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = realFetch;
    localStorage.clear();
    vi.restoreAllMocks();
  });

  // Transforming the whole app is a one-off cost that grows with every screen added, and the
  // first test used to pay it inside its own 5s budget — so this suite failed intermittently for
  // reasons that had nothing to do with a crash. Paid once, here, with room to spare.
  beforeAll(async () => { await import('../App'); }, 60_000);

  it('renders without the crash that produced a blank screen', async () => {
    const { default: App } = await import('../App');
    render(<App />);

    // Everything the app boots with is async, so let the effects settle before judging.
    await waitFor(() => {
      expect(document.body.textContent?.length ?? 0).toBeGreaterThan(0);
    }, { timeout: 4000 });

    const fatal = errors.filter((e) =>
      /Cannot read propert|is not a function|is not iterable|undefined is not|Minified React error/i.test(e));
    expect(fatal, `the app threw while rendering in demo mode:\n  ${fatal.join('\n  ')}`).toEqual([]);
  });

  it('shows the demo banner, so nobody mistakes it for live', async () => {
    const { default: App } = await import('../App');
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/Demo mode/i)).toBeTruthy();
    }, { timeout: 4000 });
  });

  it('renders DEMO data, not an empty shell', async () => {
    // A blank screen and a screen that rendered nothing-yet look identical to a crash test.
    // This asserts the fake fleet actually reached the DOM.
    const { default: App } = await import('../App');
    render(<App />);
    await waitFor(() => {
      expect(document.body.textContent).toMatch(/atlas-api|ledger-svc|pulse-mobile/);
    }, { timeout: 4000 });
  });

  it('every screen of the view bar opens without crashing — Goals went blank, and so did the roadmap', async () => {
    const { default: App } = await import('../App');
    render(<App />);
    const names = () => [...document.querySelectorAll<HTMLElement>('nav button')].filter((b) => /^(Goals|Projects|Agents|Flows|Tasks|Tokens|Logs|QA|Triage)/.test(b.textContent ?? ''));
    await waitFor(() => expect(names().length).toBeGreaterThanOrEqual(8), { timeout: 4000 });
    const all = names().map((b) => b.textContent!);
    for (const name of all) {
      const button = names().find((b) => b.textContent === name) ?? names().find((b) => name.startsWith((b.textContent ?? '').replace(/\d+$/, '')));
      expect(button, `the view bar is gone after opening the screens before ${name}`).toBeDefined();
      fireEvent.click(button!);
      await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
      const fatal = errors.filter((e) => /Cannot read propert|is not a function|is not iterable|undefined is not|Minified React error/i.test(e));
      expect(fatal, `${name}:\n  ${fatal.join('\n  ')}`).toEqual([]);
      expect(document.body.textContent, name).not.toMatch(/is not iterable|Cannot read propert/);
    }
  }, 20_000);

  it('every window opens without crashing — Settings on each of its tabs, New Repo, the Guide', async () => {
    const { default: App } = await import('../App');
    render(<App />);
    const press = async (find: () => HTMLElement | undefined, what: string) => {
      await waitFor(() => expect(find(), what).toBeTruthy(), { timeout: 4000 });
      fireEvent.click(find()!);
      await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
      const fatal = errors.filter((e) => /Cannot read propert|is not a function|is not iterable|undefined is not|Minified React error/i.test(e));
      expect(fatal, `${what}:\n  ${fatal.join('\n  ')}`).toEqual([]);
      expect(document.querySelector('nav'), `${what}: the app is gone`).toBeTruthy();
    };
    const button = (name: string) => () => [...document.querySelectorAll<HTMLElement>('button')].filter((b) => b.textContent!.trim() === name || b.getAttribute('aria-label') === name || b.title === name).pop();
    await press(button('Settings'), 'Settings');
    for (const tab of ['Projects', 'Tools', 'Notifications', 'GitHub', 'Theme', 'Sound', 'Demo']) await press(button(tab), `Settings · ${tab}`);
    await press(button('Close'), 'close Settings');
    await press(button('+ New Repo'), 'New Repo');
    await press(button('Cancel'), 'close New Repo');
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} });   // jsdom has none
    await press(button('Guide'), 'Guide');
    vi.unstubAllGlobals();
  }, 20_000);

  it('every stage of a project opens without crashing — Plan holds the roadmap', async () => {
    const { default: App } = await import('../App');
    render(<App />);
    const nav = () => [...document.querySelectorAll<HTMLElement>('nav button')].find((b) => (b.textContent ?? '').startsWith('Projects'));
    await waitFor(() => expect(nav()).toBeDefined(), { timeout: 4000 });
    fireEvent.click(nav()!);
    const stage = (n: number) => [...document.querySelectorAll<HTMLElement>('button')].find((b) => (b.textContent ?? '').trim().startsWith(`0${n}`));
    await waitFor(() => expect(stage(8)).toBeDefined(), { timeout: 4000 });
    const broken: string[] = [];
    for (let n = 1; n <= 8; n++) {
      if (!stage(n)) { broken.push(`${n}: the page is gone`); break; }
      const name = stage(n)!.textContent;
      fireEvent.click(stage(n)!);
      await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
      const fatal = errors.splice(0).filter((e) => /Cannot read propert|is not a function|is not iterable|undefined is not|Minified React error/i.test(e));
      if (fatal.length > 0) broken.push(`${name}: ${fatal[0].slice(0, 400)}`);
    }
    expect(broken).toEqual([]);
  }, 20_000);

  it('a project\'s roadmap is a whole chart: every feature in an epic, and the totals add up', async () => {
    const { api } = await import('../lib/api');
    const projects = await api.getGoalProjects();
    expect(projects.length).toBeGreaterThan(0);
    for (const p of projects) {
      const chart = await api.getRoadmap(p.id);
      const features = chart.epics.flatMap((e) => e.features);
      expect(chart.project.name).toBe(p.name);
      expect(features.length).toBeGreaterThan(0);
      for (const e of chart.epics) for (const f of e.features) expect(f.epicId).toBe(e.id);
      expect(Object.values(chart.totals).reduce((a, b) => a + b, 0)).toBe(features.length + chart.unassigned.length);
    }
  });

  it('reaches the network ZERO times while rendering', async () => {
    const { default: App } = await import('../App');
    render(<App />);
    await waitFor(() => {
      expect(document.body.textContent?.length ?? 0).toBeGreaterThan(0);
    }, { timeout: 4000 });
    // Belt and braces at the render level: the unit tests prove the transport absorbs
    // requests, this proves the assembled app never opens one.
    expect(networkHits, `demo mode hit the network:\n  ${networkHits.join('\n  ')}`).toEqual([]);
  });

  it('with demo mode OFF the app does NOT silently show fake data', async () => {
    // The inverse property, and the one that matters after a demo ends: turning it off must
    // actually turn it off. With the real fetch tripwired, a live app tries to reach the
    // server — which is the correct behaviour here, not a failure.
    localStorage.removeItem('neoncore.demoMode');
    vi.resetModules();
    const { default: App } = await import('../App');
    render(<App />);
    await waitFor(() => {
      expect(networkHits.length).toBeGreaterThan(0);
    }, { timeout: 4000 });
    expect(document.body.textContent).not.toMatch(/atlas-api|ledger-svc/);
  });
});
