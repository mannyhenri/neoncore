/**
 * The Atlas's map list follows the server while it is open (todos/codeatlas-starmap/p2.md), through
 * the same atlas_map_updated push the Maps screen uses: a map that finishes mapping opens without a
 * reload, a new map joins the picker, and a removed map leaves it — every branch of the handler.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, screen, cleanup, act } from '@testing-library/react';

type Handler = (d: { id: string; removed?: boolean } & Record<string, unknown>) => void;
const socket: { onAtlasMapUpdated?: Handler } = {};
vi.mock('../../hooks/useSocket', () => ({
  useSocket: (h: { onAtlasMapUpdated?: Handler }) => { socket.onAtlasMapUpdated = h.onAtlasMapUpdated; return { on: () => {}, off: () => {}, emit: () => {} }; },
}));

const map = (id: string, status: string) => ({
  id, status, source: { kind: 'path', path: `/repos/${id}` }, atlasFile: `/atlas/${id}.db`, builtFrom: { commit: 'abc1234' },
  summary: { files: 1, symbols: 0, connections: 0 }, cycles: [], hotspots: [], hiddenCoupling: [], singleAuthor: [],
});
const payload = (id: string) => ({
  mapId: id, builtFrom: { commit: 'abc1234' }, files: [], systems: [], symbols: [], edges: [],
  unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
});
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
let calls: string[] = [];

beforeEach(() => {
  cleanup();
  calls = [];
  socket.onAtlasMapUpdated = undefined;
  window.location.hash = '';
  localStorage.clear();
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const p = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost').pathname;
    calls.push(p);
    if (p.endsWith('/api/atlas')) return json([map('r1', 'ready'), map('r2', 'ready'), map('busy', 'mapping')]);
    const sm = p.match(/\/api\/atlas\/([^/]+)\/starmap$/);
    if (sm) return json(payload(sm[1]));
    return json([]);
  }));
});

describe('the Atlas map list stays live', () => {
  it('a map that finishes mapping opens without a reload', async () => {
    window.location.hash = '#atlas/busy';
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    await waitFor(() => expect(screen.queryAllByText(/not ready \(mapping\)/i).length).toBeGreaterThan(0), { timeout: 5000 });
    expect(socket.onAtlasMapUpdated, 'the Atlas listens for atlas_map_updated').toBeTypeOf('function');
    act(() => socket.onAtlasMapUpdated!(map('busy', 'ready')));
    await waitFor(() => expect(calls).toContain('/api/atlas/busy/starmap'));
    expect(screen.queryAllByText(/not ready/i)).toHaveLength(0);
  });

  it('a new map pushed by the server joins the picker', async () => {
    window.location.hash = '#atlas/r1';
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    await waitFor(() => expect(screen.getByRole('option', { name: '/repos/r2' })).toBeTruthy(), { timeout: 5000 });
    expect(screen.queryByRole('option', { name: '/repos/fresh' })).toBeNull();
    act(() => socket.onAtlasMapUpdated!(map('fresh', 'ready')));
    await waitFor(() => expect(screen.getByRole('option', { name: '/repos/fresh' })).toBeTruthy());
  });

  it('a removed map leaves the picker', async () => {
    window.location.hash = '#atlas/r1';
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    await waitFor(() => expect(screen.getByRole('option', { name: '/repos/r2' })).toBeTruthy(), { timeout: 5000 });
    expect(socket.onAtlasMapUpdated, 'the Atlas listens for atlas_map_updated').toBeTypeOf('function');
    act(() => socket.onAtlasMapUpdated!({ id: 'r2', removed: true }));
    await waitFor(() => expect(screen.queryByRole('option', { name: '/repos/r2' })).toBeNull());
  });
});
