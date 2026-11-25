/**
 * Which map the Atlas opens (docs/codeatlas-starmap §T11), past what the locked AC-8 checks: a
 * remembered map that has since gone falls back quietly, a listed map that is not ready is never
 * loaded, and "Go to Maps" hands over to the Maps screen.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('../../hooks/useSocket', () => ({ useSocket: () => ({ on: () => {}, off: () => {}, emit: () => {} }) }));

const map = (id: string, status: string) => ({
  id, status, source: { kind: 'path', path: `/repos/${id}` }, atlasFile: `/atlas/${id}.db`, builtFrom: { commit: 'abc1234' },
  summary: { files: 1, symbols: 0, connections: 0 }, cycles: [], hotspots: [], hiddenCoupling: [], singleAuthor: [],
});
const payload = (id: string) => ({
  mapId: id, builtFrom: { commit: 'abc1234' }, files: [], systems: [], symbols: [], edges: [],
  unresolvedEdges: 0, cycles: [], hotspots: [], coupling: [],
});

let maps: unknown[] = [];
let calls: string[] = [];
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  cleanup();
  calls = [];
  window.location.hash = '';
  localStorage.clear();
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const p = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost').pathname;
    calls.push(p);
    if (p.endsWith('/api/atlas')) return json(maps);
    const sm = p.match(/\/api\/atlas\/([^/]+)\/starmap$/);
    if (sm) return json(payload(sm[1]));
    return json([]);
  }));
});

const starmapCalls = () => calls.filter((c) => c.endsWith('/starmap'));

describe('the Atlas chooses its map', () => {
  it('a remembered map that is gone falls back to the first ready one, without "Map not found"', async () => {
    maps = [map('r1', 'ready'), map('r2', 'ready')];
    localStorage.setItem('neoncore:atlas:lastMap', 'removed');
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    await waitFor(() => expect(starmapCalls()).toEqual(['/api/atlas/r1/starmap']));
    expect(screen.queryAllByText(/map not found/i)).toHaveLength(0);
    await waitFor(() => expect(localStorage.getItem('neoncore:atlas:lastMap')).toBe('r1'));
  });

  it('a listed map that is not ready says so and is never loaded', async () => {
    maps = [map('r1', 'ready'), map('busy', 'mapping')];
    window.location.hash = '#atlas/busy';
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel />);
    await waitFor(() => expect(screen.queryAllByText(/not ready \(mapping\)/i).length).toBeGreaterThan(0));
    expect(starmapCalls()).toEqual([]);
    expect(screen.queryAllByText(/map not found/i)).toHaveLength(0);
  });

  it('"Go to Maps" hands over to the Maps screen', async () => {
    maps = [map('f1', 'failed')];
    const onOpenMaps = vi.fn();
    const { AtlasPanel } = await import('../AtlasPanel');
    render(<AtlasPanel onOpenMaps={onOpenMaps} />);
    fireEvent.click(await screen.findByRole('button', { name: /go to maps/i }));
    expect(onOpenMaps).toHaveBeenCalledTimes(1);
  });
});
