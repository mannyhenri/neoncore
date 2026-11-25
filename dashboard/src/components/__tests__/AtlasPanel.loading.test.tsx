/**
 * While a ready map's starmap is on its way the Atlas says so, instead of showing an empty canvas
 * (todos/codeatlas-starmap/p3 — the first open after a large re-map can take about a second).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, screen, cleanup } from '@testing-library/react';

vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ on: () => {}, off: () => {}, emit: () => {} }) }));

const map = {
  id: 'r1', status: 'ready', source: { kind: 'path', path: '/repos/r1' }, atlasFile: '/atlas/r1.db', builtFrom: { commit: 'abc1234' },
  summary: { files: 1, symbols: 0, connections: 0 }, cycles: [], hotspots: [], hiddenCoupling: [], singleAuthor: [],
};
const payload = {
  mapId: 'r1', builtFrom: { commit: 'abc1234' }, files: [], systems: [], symbols: [], edges: [],
  unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
};
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

let release: () => void = () => {};

beforeEach(() => {
  cleanup();
  window.location.hash = '';
  localStorage.clear();
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const p = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost').pathname;
    if (p.endsWith('/api/atlas')) return json([map]);
    if (p.endsWith('/starmap')) return new Promise<Response>((resolve) => { release = () => resolve(json(payload)); });
    return json([]);
  }));
});

describe('the Atlas while a starmap loads', () => {
  it('says it is loading, and stops saying so once the starmap arrives', async () => {
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    expect(await screen.findByText(/loading the starmap/i, {}, { timeout: 5000 })).toBeTruthy();
    release();
    await waitFor(() => expect(screen.queryByText(/loading the starmap/i)).toBeNull());
  });
});
