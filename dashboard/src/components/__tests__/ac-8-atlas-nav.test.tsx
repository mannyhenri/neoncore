/**
 * AC-8 (CodeAtlas 2, docs/codeatlas-starmap) — getting to the Atlas.
 *
 * CONTRACT (locked; the full contract is acceptance/codeatlas-starmap/contract.ts):
 *   dashboard/src/components/AtlasPanel.tsx  exports AtlasPanel (no required props). It lists maps from
 *     GET /api/atlas and loads the chosen one from GET /api/atlas/<id>/starmap. A <select aria-label="Map">
 *     offers the READY maps only (option value = map id; an empty placeholder is allowed). '#atlas/<id>'
 *     opens that map; with no such hash it opens the map last opened in this browser. No ready map →
 *     "No maps yet" and a link or button to the Maps screen; an id that does not exist → "Map not found"
 *     with the picker. It must render without WebGL (jsdom has none).
 *   dashboard/src/lib/mapLink.ts             exports atlasIdFromHash(hash): '#atlas/<id>' → id, else null.
 *   'atlas' is a view (lib/views.ts) with a title; its switch in the view bar sits next to Maps';
 *   App.tsx renders <AtlasPanel in <main> and routes '#atlas/<id>' with atlasIdFromHash.
 *   Each Maps card has a link "Open in Atlas" whose href ends with '#atlas/<id>'.
 * The Maps screen's own tests (ac-10-maps-panel, MapsPanel) run in the same command, unchanged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, screen, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ on: () => {}, off: () => {}, emit: () => {} }) }));

const base = (id: string, status: string, p: string) => ({
  id, status, source: { kind: 'path', path: p }, atlasFile: `/atlas/${id}.db`, builtFrom: { commit: 'abc1234' },
  summary: { files: 2, symbols: 1, connections: 1 }, cycles: [], hotspots: [], hiddenCoupling: [], singleAuthor: [],
});
const READY_A = base('a1', 'ready', '/repos/alpha-repo');
const READY_B = base('a2', 'ready', '/repos/beta-repo');
const FAILED = { ...base('f1', 'failed', '/repos/broken-repo'), error: 'boom' };
const MAPPING = base('m1', 'mapping', '/repos/busy-repo');

const payloadFor = (id: string) => ({
  mapId: id, builtFrom: { commit: 'abc1234' },
  files: [
    { path: 'src/one.ts', language: 'typescript', loc: 10, complexity: 2, commits: 3, authors: 1, mainAuthor: 'a@t', mainAuthorShare: 1, firstSeen: 1767225600, lastChanged: 1767312000, fanIn: 0, fanOut: 1, x: -5, y: 0, r: 2 },
    { path: 'src/two.ts', language: 'typescript', loc: 20, complexity: 4, commits: 1, authors: 1, mainAuthor: 'b@t', mainAuthorShare: 1, firstSeen: 1767225600, lastChanged: 1767225600, fanIn: 1, fanOut: 0, x: 5, y: 0, r: 3 },
  ],
  systems: [{ path: 'src', parent: null, x: 0, y: 0, r: 12 }],
  symbols: [{ id: 'src/two.ts#two', file: 'src/two.ts', name: 'two', kind: 'function', line: 1, loc: 3, complexity: 1 }],
  edges: [{ from: 'src/one.ts', to: 'src/two.ts', kind: 'import', certainty: 'resolved' }],
  unresolvedEdges: 0, cycles: [], hotspots: [{ file: 'src/two.ts', score: 4 }], coupling: [],
});

let maps: unknown[] = [];
let calls: string[] = [];
function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
  const method = (init?.method ?? 'GET').toUpperCase();
  calls.push(`${method} ${url.pathname}`);
  const p = url.pathname;
  if (p.endsWith('/api/machines')) return json([]);
  if (p.endsWith('/api/atlas')) return json(maps);
  const sm = p.match(/\/api\/atlas\/([^/]+)\/starmap$/);
  if (sm) return (maps as { id: string; status: string }[]).some((m) => m.id === sm[1] && m.status === 'ready') ? json(payloadFor(sm[1])) : json({ error: 'not found' }, 404);
  const one = p.match(/\/api\/atlas\/([^/]+)$/);
  if (one) { const m = (maps as { id: string }[]).find((x) => x.id === one[1]); return m ? json(m) : json({ error: 'not found' }, 404); }
  return json([]);
}

beforeEach(() => {
  cleanup();
  calls = [];
  maps = [READY_A, READY_B, FAILED, MAPPING];
  window.location.hash = '';
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});

const picker = () => screen.getByLabelText(/^map$/i) as HTMLSelectElement;
const optionIds = () => [...picker().options].map((o) => o.value).filter(Boolean).sort();
const loaded = (id: string) => calls.includes(`GET /api/atlas/${id}/starmap`);

describe('AC-8: the Atlas view', () => {
  it('is a view next to Maps, rendered in <main>, routed from #atlas/<id>', async () => {
    const { VIEWS, VIEW_TITLE } = await import('../../lib/views');
    expect([...VIEWS]).toContain('atlas');
    expect((VIEW_TITLE as Record<string, string>).atlas).toBeTruthy();
    const src = fs.readFileSync(path.resolve(__dirname, '..', '..', 'App.tsx'), 'utf8');
    const nav = src.slice(src.indexOf('<nav'), src.indexOf('</nav>'));
    const order = [...nav.matchAll(/setActiveView\('([a-z]+)'\)/g)].map((m) => m[1]).filter((v, i, a) => a.indexOf(v) === i);
    expect(order).toContain('atlas');
    expect(Math.abs(order.indexOf('atlas') - order.indexOf('maps')), `view bar order: ${order.join(', ')}`).toBe(1);
    const main = src.slice(src.indexOf('<main'), src.lastIndexOf('</main>'));
    expect(main).toMatch(/<AtlasPanel/);
    expect(src).toMatch(/atlasIdFromHash\(/);
    const { atlasIdFromHash } = await import('../../lib/mapLink');
    expect(atlasIdFromHash('#atlas/a1')).toBe('a1');
    expect(atlasIdFromHash('#map/a1')).toBeNull();
    expect(atlasIdFromHash('')).toBeNull();
  });

  it('the picker lists only ready maps; #atlas/<id> opens that map; reopening shows the map last opened', async () => {
    window.location.hash = '#atlas/a2';
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    await waitFor(() => expect(loaded('a2')).toBe(true));
    await waitFor(() => expect(picker().value).toBe('a2'));
    expect(optionIds()).toEqual(['a1', 'a2']);
    expect(loaded('f1') || loaded('m1')).toBe(false);

    cleanup();
    calls = [];
    window.location.hash = '';
    render(<AtlasPanel />);
    await waitFor(() => expect(loaded('a2')).toBe(true));
    await waitFor(() => expect(picker().value).toBe('a2'));
    expect(loaded('a1')).toBe(false);
  });

  it('with no ready map it says so and leads to the Maps screen', async () => {
    maps = [FAILED, MAPPING];
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    await waitFor(() => expect(screen.queryAllByText(/no maps yet/i).length).toBeGreaterThan(0));
    const toMaps = [...screen.queryAllByRole('link'), ...screen.queryAllByRole('button')].filter((e) => /maps/i.test(e.textContent ?? '') || /maps/i.test(e.getAttribute('aria-label') ?? ''));
    expect(toMaps.length, 'no way to the Maps screen').toBeGreaterThan(0);
    expect(calls.some((c) => c.endsWith('/starmap'))).toBe(false);
  });

  it('an id that does not exist says "Map not found" and offers the picker', async () => {
    window.location.hash = '#atlas/nope';
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    await waitFor(() => expect(screen.queryAllByText(/map not found/i).length).toBeGreaterThan(0));
    expect(optionIds()).toEqual(['a1', 'a2']);
  });

  it('each Maps card links to its map in the Atlas', async () => {
    maps = [READY_A];
    const { MapsPanel } = await import('../MapsPanel');
    render(<MapsPanel />);
    const link = await screen.findByRole('link', { name: /open in atlas/i });
    expect(link.getAttribute('href') ?? '').toMatch(/#atlas\/a1$/);
  });
});
